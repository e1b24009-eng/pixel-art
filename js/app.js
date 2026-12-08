/*
 * 画面の操作（画像の読み込み・スライダー・表示・保存）。
 * 計算は js/pixel.js（window.PixelArt）に任せる。
 */
(function () {
  'use strict';

  var PA = window.PixelArt;
  var MAX_SOURCE = 1600;   // 読み込んだ画像の長い辺をここまで縮めて持つ（処理を軽くするため）
  var MAX_SAVE = 8192;     // 保存する PNG の長い辺の上限

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    file: $('file'), pick: $('pick'), dropzone: $('dropzone'), sample: $('sample'),
    dots: $('dots'), dotsOut: $('dotsOut'),
    palette: $('palette'), colors: $('colors'), colorsOut: $('colorsOut'), colorsField: $('colorsField'),
    swatches: $('swatches'), scale: $('scale'), download: $('download'), saveInfo: $('saveInfo'),
    original: $('original'), result: $('result'), info: $('info'), message: $('message'), panes: $('panes'),
    viewToggle: $('viewToggle'),
    brightness: $('brightness'), contrast: $('contrast'), saturation: $('saturation'),
    brightnessOut: $('brightnessOut'), contrastOut: $('contrastOut'), saturationOut: $('saturationOut'),
    adjustReset: $('adjustReset'),
    cropField: $('cropField'), cropRatio: $('cropRatio'), cropReset: $('cropReset'),
    cropX: $('cropX'), cropY: $('cropY'), cropW: $('cropW'), cropH: $('cropH')
  };

  // 状態とキャッシュ（ディザだけ変えたときに k-means をやり直さないため）
  var source = null;       // 読み込んだ画像の ImageData（長辺 MAX_SOURCE まで縮めたもの）
  var sourceScale = 1;     // source の px ÷ 元の画像の px（数値入力を元の画像の px で見せるため）
  var cropRect = null;     // 切り抜く範囲（source の px）。null なら全体
  var cache = emptyCache();
  var lastResult = null;   // 最後に変換した結果 { width, height, data }
  var timer = null;

  function emptyCache() {
    return { cropKey: null, cropped: null, smallKey: null, small: null, adjKey: null, adjusted: null, paletteKey: null, palette: null };
  }

  // ---- パレットの選択肢を作る ----
  Object.keys(PA.PALETTES).forEach(function (id) {
    var opt = document.createElement('option');
    opt.value = id;
    opt.textContent = PA.PALETTES[id].name;
    els.palette.appendChild(opt);
  });

  // ---- 画像の読み込み ----
  function loadFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      showMessage('画像ファイルを選んでください（' + (file.name || '不明なファイル') + '）。', true);
      return;
    }
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      setSource(img, img.naturalWidth, img.naturalHeight);
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      showMessage('この画像は読み込めませんでした。別の形式（PNG・JPEG など）で試してください。', true);
    };
    img.src = url;
  }

  // 描画できるもの（画像・canvas）を元画像として取り込む
  function setSource(drawable, w, h) {
    var s = Math.min(1, MAX_SOURCE / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
    els.original.width = cw;
    els.original.height = ch;
    var ctx = els.original.getContext('2d');
    ctx.clearRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(drawable, 0, 0, cw, ch);
    source = ctx.getImageData(0, 0, cw, ch);
    sourceScale = cw / w;
    cache = emptyCache();
    // 新しい画像では切り抜きを解除する（比率が選ばれていれば中央をその比率で切り抜く）
    var ratio = parseFloat(els.cropRatio.value);
    cropRect = ratio > 0 ? PA.fitRatio(null, ratio, cw, ch) : null;
    // 画像を読み込むまではプレビュー欄を出さない（空の枠を見せないため）
    els.panes.hidden = false;
    els.viewToggle.hidden = false;
    els.cropField.hidden = false;
    showMessage('');
    drawOriginal();
    updateCropInputs();
    render();
  }

  // ---- 切り抜き ----
  // 元の画像を描き、切り抜く範囲の外を暗くして枠を描く
  function drawOriginal() {
    if (!source) return;
    var ctx = els.original.getContext('2d');
    ctx.putImageData(source, 0, 0);
    if (!cropRect) return;
    var r = cropRect, W = source.width, H = source.height;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(0, 0, W, r.y);
    ctx.fillRect(0, r.y + r.h, W, H - r.y - r.h);
    ctx.fillRect(0, r.y, r.x, r.h);
    ctx.fillRect(r.x + r.w, r.y, W - r.x - r.w, r.h);
    // 枠は表示の大きさにかかわらず同じくらいの太さに見えるよう、表示倍率から線の太さを決める
    var shown = els.original.getBoundingClientRect().width || W;
    var lw = Math.max(1, W / shown * 2);
    ctx.lineWidth = lw;
    ctx.strokeStyle = '#ffffff';
    ctx.strokeRect(r.x + lw / 2, r.y + lw / 2, r.w - lw, r.h - lw);
    ctx.setLineDash([lw * 3, lw * 3]);
    ctx.strokeStyle = '#000000';
    ctx.strokeRect(r.x + lw / 2, r.y + lw / 2, r.w - lw, r.h - lw);
    ctx.setLineDash([]);
  }

  // 画面上の座標 → source の px（canvas は object-fit: contain なので余白を考える）
  function toImagePoint(e) {
    var b = els.original.getBoundingClientRect();
    var W = source.width, H = source.height;
    var s = Math.min(b.width / W, b.height / H);
    var ox = (b.width - W * s) / 2, oy = (b.height - H * s) / 2;
    return { x: (e.clientX - b.left - ox) / s, y: (e.clientY - b.top - oy) / s, scale: s };
  }

  var drag = null; // { mode: 'new' | 'move', ax, ay, start, moved }

  function onPointerDown(e) {
    if (!source || (e.pointerType === 'mouse' && e.button !== 0)) return;
    var p = toImagePoint(e);
    var r = cropRect;
    var inside = r && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    drag = { mode: inside ? 'move' : 'new', ax: p.x, ay: p.y, start: r, moved: false, scale: p.scale };
    // 画像の外まで動かしても追えるようにする（取れない環境でも動作は続ける）
    try { els.original.setPointerCapture(e.pointerId); } catch (err) { /* 何もしない */ }
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!source) return;
    var p = toImagePoint(e);
    if (!drag) {
      // 範囲の中では「移動」のカーソルにする
      var r = cropRect;
      var inside = r && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
      els.original.style.cursor = inside ? 'move' : '';
      return;
    }
    // 少し動かしただけ（タップ・クリック）では切り抜かない
    if (!drag.moved && Math.hypot(p.x - drag.ax, p.y - drag.ay) * drag.scale < 4) return;
    drag.moved = true;
    var W = source.width, H = source.height;
    if (drag.mode === 'move') {
      var s = drag.start;
      cropRect = PA.clampRect({ x: s.x + p.x - drag.ax, y: s.y + p.y - drag.ay, w: s.w, h: s.h }, W, H);
    } else {
      cropRect = PA.rectFromDrag(drag.ax, drag.ay, p.x, p.y, W, H, parseFloat(els.cropRatio.value));
    }
    drawOriginal();
    updateCropInputs();
    schedule();
  }

  function onPointerUp() {
    if (!drag) return;
    // 小さすぎる範囲（2 px 未満）は切り抜きにしない
    if (drag.mode === 'new' && drag.moved && cropRect && (cropRect.w < 2 || cropRect.h < 2)) {
      cropRect = drag.start;
      drawOriginal(); updateCropInputs(); schedule();
    }
    drag = null;
  }

  function setCrop(rect) {
    cropRect = rect;
    drawOriginal();
    updateCropInputs();
    schedule();
  }

  // 数値の欄を、いまの範囲（元の画像の px）に合わせる
  function updateCropInputs() {
    var r = cropRect || (source ? { x: 0, y: 0, w: source.width, h: source.height } : null);
    var fields = [els.cropX, els.cropY, els.cropW, els.cropH];
    if (!r) { fields.forEach(function (f) { f.value = ''; }); return; }
    var ow = Math.round(source.width / sourceScale), oh = Math.round(source.height / sourceScale);
    els.cropX.value = Math.round(r.x / sourceScale);
    els.cropY.value = Math.round(r.y / sourceScale);
    els.cropW.value = Math.round(r.w / sourceScale);
    els.cropH.value = Math.round(r.h / sourceScale);
    els.cropX.max = ow - 1; els.cropW.max = ow;
    els.cropY.max = oh - 1; els.cropH.max = oh;
    els.cropReset.disabled = !cropRect;
    els.original.setAttribute('aria-label', cropRect
      ? '読み込んだ元の画像（左 ' + els.cropX.value + '・上 ' + els.cropY.value + ' から 幅 ' + els.cropW.value + '×高さ ' + els.cropH.value + ' px を切り抜き中）'
      : '読み込んだ元の画像');
  }

  // 数値の欄が変わったとき（changed: どの欄か。比率が決まっていれば、もう一方の辺を合わせる）
  function onCropInput(changed) {
    if (!source) return;
    var v = function (el) { var n = parseFloat(el.value); return isFinite(n) ? n * sourceScale : 0; };
    var r = { x: v(els.cropX), y: v(els.cropY), w: v(els.cropW), h: v(els.cropH) };
    var ratio = parseFloat(els.cropRatio.value);
    if (ratio > 0) {
      if (changed === els.cropH) r.w = r.h * ratio; else r.h = r.w / ratio;
      // 画像に入りきらなければ比率を保って縮める
      var k = Math.min(1, source.width / r.w, source.height / r.h);
      r.w *= k; r.h *= k;
    }
    var c = PA.clampRect(r, source.width, source.height);
    setCrop(c.w === source.width && c.h === source.height ? null : c);
  }

  function onRatioChange() {
    if (!source) return;
    var ratio = parseFloat(els.cropRatio.value);
    if (ratio > 0) setCrop(PA.fitRatio(cropRect, ratio, source.width, source.height));
  }

  // サンプル画像（夕焼けと山）をその場で描く
  function makeSample() {
    var c = document.createElement('canvas');
    c.width = 640; c.height = 427;
    var g = c.getContext('2d');
    var sky = g.createLinearGradient(0, 0, 0, 300);
    sky.addColorStop(0, '#2a3b7a'); sky.addColorStop(0.55, '#e27a5a'); sky.addColorStop(1, '#f7d28a');
    g.fillStyle = sky; g.fillRect(0, 0, 640, 427);
    g.fillStyle = '#fff3c4';
    g.beginPath(); g.arc(430, 230, 55, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#5b3f6b';
    g.beginPath(); g.moveTo(0, 300); g.lineTo(140, 170); g.lineTo(260, 280); g.lineTo(380, 190); g.lineTo(520, 290); g.lineTo(640, 220); g.lineTo(640, 427); g.lineTo(0, 427); g.fill();
    var ground = g.createLinearGradient(0, 300, 0, 427);
    ground.addColorStop(0, '#2f5d3a'); ground.addColorStop(1, '#14301d');
    g.fillStyle = ground;
    g.beginPath(); g.moveTo(0, 340); g.quadraticCurveTo(320, 290, 640, 345); g.lineTo(640, 427); g.lineTo(0, 427); g.fill();
    g.fillStyle = '#0d1f14';
    for (var i = 0; i < 6; i++) {
      var x = 40 + i * 105, y = 360 + (i % 2) * 18;
      g.beginPath(); g.moveTo(x, y - 70); g.lineTo(x - 22, y); g.lineTo(x + 22, y); g.fill();
    }
    setSource(c, c.width, c.height);
  }

  // ---- 変換して表示 ----
  function currentOptions() {
    var checked = document.querySelector('input[name="dither"]:checked');
    return {
      dots: parseInt(els.dots.value, 10),
      colors: parseInt(els.colors.value, 10),
      paletteId: els.palette.value,
      dither: checked ? checked.value : 'none',
      adjust: {
        brightness: parseInt(els.brightness.value, 10),
        contrast: parseInt(els.contrast.value, 10),
        saturation: parseInt(els.saturation.value, 10)
      }
    };
  }

  function render() {
    updateLabels();
    if (!source) return;
    var t0 = performance.now();
    var o = currentOptions();

    // 0. 切り抜き（範囲が変わったときだけ）
    var cropKey = cropRect ? [cropRect.x, cropRect.y, cropRect.w, cropRect.h].join(',') : 'all';
    if (cache.cropKey !== cropKey) {
      cache.cropped = cropRect ? PA.crop(source, cropRect) : source;
      cache.cropKey = cropKey;
    }
    // 1. 縮小（切り抜き・ドット数が変わったときだけ）
    var smallKey = cropKey + '|' + o.dots;
    if (cache.smallKey !== smallKey) {
      cache.small = PA.downscale(cache.cropped, o.dots);
      cache.smallKey = smallKey;
    }
    // 2. 明るさ・コントラスト・彩度（縮小した小さい画像にかけるので軽い）
    var a = o.adjust;
    var adjKey = smallKey + '|' + a.brightness + ',' + a.contrast + ',' + a.saturation;
    if (cache.adjKey !== adjKey) {
      cache.adjusted = PA.adjust(cache.small, a);
      cache.adjKey = adjKey;
    }
    // 3. パレット（自動なら k-means。画像・色数・パレットが変わったときだけ）
    var paletteKey = o.paletteId === 'auto' ? adjKey + '|auto:' + o.colors : o.paletteId;
    if (cache.paletteKey !== paletteKey) {
      cache.palette = o.paletteId === 'auto' ? PA.kmeans(cache.adjusted, o.colors) : PA.getPalette(o.paletteId);
      cache.paletteKey = paletteKey;
    }
    // 4. 色を置き換える（ディザ）
    var out = PA.quantize(cache.adjusted, cache.palette, o.dither);
    lastResult = out;

    els.result.width = out.width;
    els.result.height = out.height;
    els.result.getContext('2d').putImageData(new ImageData(out.data, out.width, out.height), 0, 0);

    drawSwatches(cache.palette);
    var ms = Math.round(performance.now() - t0);
    els.info.textContent = out.width + '×' + out.height + ' ドット・' + cache.palette.length + ' 色（' + ms + ' ms）';
    els.download.disabled = false;
    updateSaveInfo();
  }

  // スライダーを動かしている間は、短い間隔でまとめて描き直す（k-means が重いときに固まらないように）
  function schedule() {
    updateLabels();
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () { timer = null; render(); }, 40);
  }

  function updateLabels() {
    els.dotsOut.textContent = els.dots.value;
    els.colorsOut.textContent = els.colors.value;
    var adjNonZero = false;
    [['brightness', 'brightnessOut'], ['contrast', 'contrastOut'], ['saturation', 'saturationOut']].forEach(function (p) {
      var n = parseInt(els[p[0]].value, 10);
      els[p[1]].textContent = n > 0 ? '+' + n : String(n);
      if (n !== 0) adjNonZero = true;
    });
    els.adjustReset.disabled = !adjNonZero;
    var auto = els.palette.value === 'auto';
    els.colors.disabled = !auto;
    els.colorsField.classList.toggle('disabled', !auto);
  }

  function drawSwatches(palette) {
    els.swatches.textContent = '';
    palette.forEach(function (c) {
      var d = document.createElement('span');
      var hex = PA.rgbToHex(c);
      d.className = 'swatch';
      d.style.background = hex;
      d.title = hex;
      d.setAttribute('role', 'listitem');
      d.setAttribute('aria-label', hex);
      els.swatches.appendChild(d);
    });
  }

  function saveScale() {
    if (!lastResult) return 1;
    var s = parseInt(els.scale.value, 10);
    var limit = Math.max(1, Math.floor(MAX_SAVE / Math.max(lastResult.width, lastResult.height)));
    return Math.min(s, limit);
  }

  function updateSaveInfo() {
    if (!lastResult) { els.saveInfo.textContent = ''; return; }
    var s = saveScale();
    var text = '保存サイズ: ' + lastResult.width * s + '×' + lastResult.height * s + ' px';
    if (s < parseInt(els.scale.value, 10)) text += '（大きすぎるため ×' + s + ' にします）';
    els.saveInfo.textContent = text;
  }

  // ---- PNG で保存（最近傍で拡大） ----
  function download() {
    if (!lastResult) return;
    var s = saveScale();
    var c = document.createElement('canvas');
    c.width = lastResult.width * s;
    c.height = lastResult.height * s;
    var g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(els.result, 0, 0, c.width, c.height);
    c.toBlob(function (blob) {
      if (!blob) { showMessage('PNG を作れませんでした。倍率を下げて試してください。', true); return; }
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'pixel-art-' + lastResult.width + 'x' + lastResult.height + '-x' + s + '.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }, 'image/png');
  }

  function showMessage(text, isError) {
    els.message.textContent = text;
    els.message.classList.toggle('error', !!isError);
  }

  // ---- イベント ----
  els.pick.addEventListener('click', function () { els.file.click(); });
  els.file.addEventListener('change', function () { loadFile(els.file.files[0]); els.file.value = ''; });
  els.sample.addEventListener('click', makeSample);
  els.dots.addEventListener('input', schedule);
  els.colors.addEventListener('input', schedule);
  els.palette.addEventListener('change', schedule);
  Array.prototype.forEach.call(document.querySelectorAll('input[name="dither"]'), function (r) {
    r.addEventListener('change', schedule);
  });
  [els.brightness, els.contrast, els.saturation].forEach(function (s) { s.addEventListener('input', schedule); });
  els.adjustReset.addEventListener('click', function () {
    els.brightness.value = 0; els.contrast.value = 0; els.saturation.value = 0;
    schedule();
  });
  // 切り抜き（マウス・タッチ・ペンは Pointer Events でまとめて扱う）
  els.original.addEventListener('pointerdown', onPointerDown);
  els.original.addEventListener('pointermove', onPointerMove);
  els.original.addEventListener('pointerup', onPointerUp);
  els.original.addEventListener('pointercancel', onPointerUp);
  [els.cropX, els.cropY, els.cropW, els.cropH].forEach(function (f) {
    f.addEventListener('change', function () { onCropInput(f); });
  });
  els.cropRatio.addEventListener('change', onRatioChange);
  els.cropReset.addEventListener('click', function () {
    els.cropRatio.value = '0';
    setCrop(null);
  });
  // 表示の大きさが変わったら枠の太さを描き直す
  window.addEventListener('resize', function () { if (cropRect) drawOriginal(); });
  els.scale.addEventListener('change', updateSaveInfo);
  els.download.addEventListener('click', download);

  // ドラッグ＆ドロップ（ページのどこに落としても受け付け、ブラウザが画像を開いてしまうのを防ぐ）
  ['dragenter', 'dragover'].forEach(function (type) {
    window.addEventListener(type, function (e) {
      e.preventDefault();
      els.dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'dragend'].forEach(function (type) {
    window.addEventListener(type, function (e) {
      if (type === 'dragend' || e.relatedTarget === null) els.dropzone.classList.remove('dragover');
    });
  });
  window.addEventListener('drop', function (e) {
    e.preventDefault();
    els.dropzone.classList.remove('dragover');
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    loadFile(f);
  });

  // 表示の切り替え（並べて比較 / 結果だけ）
  Array.prototype.forEach.call(document.querySelectorAll('.view-toggle button'), function (b) {
    b.addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.view-toggle button'), function (x) {
        x.classList.toggle('active', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      });
      els.panes.className = 'panes ' + b.getAttribute('data-view');
      if (cropRect) drawOriginal();
    });
  });

  updateLabels();
})();
