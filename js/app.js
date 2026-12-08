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
    viewToggle: $('viewToggle')
  };

  // 状態とキャッシュ（ディザだけ変えたときに k-means をやり直さないため）
  var source = null;       // 読み込んだ画像の ImageData
  var cache = { smallKey: null, small: null, paletteKey: null, palette: null };
  var lastResult = null;   // 最後に変換した結果 { width, height, data }
  var timer = null;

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
    cache = { smallKey: null, small: null, paletteKey: null, palette: null };
    // 画像を読み込むまではプレビュー欄を出さない（空の枠を見せないため）
    els.panes.hidden = false;
    els.viewToggle.hidden = false;
    showMessage('');
    render();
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
      dither: checked ? checked.value : 'none'
    };
  }

  function render() {
    updateLabels();
    if (!source) return;
    var t0 = performance.now();
    var o = currentOptions();

    // 1. 縮小（ドット数が変わったときだけ）
    var smallKey = String(o.dots);
    if (cache.smallKey !== smallKey) {
      cache.small = PA.downscale(source, o.dots);
      cache.smallKey = smallKey;
      cache.paletteKey = null;
    }
    // 2. パレット（自動なら k-means。ドット数・色数・パレットが変わったときだけ）
    var paletteKey = o.paletteId === 'auto' ? 'auto:' + o.colors : o.paletteId;
    if (cache.paletteKey !== paletteKey) {
      cache.palette = o.paletteId === 'auto' ? PA.kmeans(cache.small, o.colors) : PA.getPalette(o.paletteId);
      cache.paletteKey = paletteKey;
    }
    // 3. 色を置き換える（ディザ）
    var out = PA.quantize(cache.small, cache.palette, o.dither);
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
    });
  });

  updateLabels();
})();
