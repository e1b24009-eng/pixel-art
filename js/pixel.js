/*
 * ドット絵変換の処理部分（画面には触らない純粋な計算）。
 * ブラウザでは window.PixelArt として、Node では require() で使える。
 * 画像データは { width, height, data: Uint8ClampedArray(RGBA) } の形（ImageData と同じ形）で受け渡す。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PixelArt = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- 固定パレット（色の値はこのページ用に定義した汎用的なもの） ----
  var PALETTES = {
    gameboy: {
      name: 'ゲームボーイ風（4色）',
      colors: ['#1b3a1b', '#3d6b2e', '#8fae3a', '#c4d88a']
    },
    mono: {
      name: '白黒（2色）',
      colors: ['#000000', '#ffffff']
    },
    gray4: {
      name: 'グレー（4色）',
      colors: ['#000000', '#555555', '#aaaaaa', '#ffffff']
    },
    retro8: {
      name: 'レトロPC風（8色）',
      colors: ['#000000', '#0000ff', '#ff0000', '#ff00ff', '#00ff00', '#00ffff', '#ffff00', '#ffffff']
    },
    pico16: {
      name: 'PICO-8風（16色）',
      colors: [
        '#000000', '#22305a', '#7a2a55', '#1f8a55',
        '#a85a3a', '#5a5450', '#bfc0c6', '#fbf0e6',
        '#f2304f', '#f7a02a', '#f5e23a', '#3cd65a',
        '#3aa8f0', '#7f7499', '#f07aa8', '#f6c9a8'
      ]
    }
  };

  // "#rrggbb" → [r, g, b]
  function hexToRgb(hex) {
    var n = parseInt(hex.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // [r, g, b] → "#rrggbb"
  function rgbToHex(c) {
    return '#' + c.map(function (v) {
      var s = Math.round(v).toString(16);
      return s.length < 2 ? '0' + s : s;
    }).join('');
  }

  // 固定パレットを [[r,g,b], ...] の形で返す
  function getPalette(id) {
    var p = PALETTES[id];
    if (!p) throw new Error('不明なパレット: ' + id);
    return p.colors.map(hexToRgb);
  }

  // 再現性のある乱数（同じ入力なら毎回同じ k-means の結果になるようにする）
  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * 縮小: 横 targetW ドットになるよう、面積平均（ボックスフィルタ）で縮める。
   * 透明部分は白背景に合成してから平均する（ドット絵は不透明で出力する）。
   */
  function downscale(src, targetW) {
    var sw = src.width, sh = src.height, sd = src.data;
    var w = Math.max(1, Math.min(Math.round(targetW), sw));
    var h = Math.max(1, Math.round(sh * w / sw));
    var out = new Uint8ClampedArray(w * h * 4);
    var sx = sw / w, sy = sh / h;
    for (var y = 0; y < h; y++) {
      var y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
      for (var x = 0; x < w; x++) {
        var x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
        var r = 0, g = 0, b = 0, n = 0;
        for (var yy = y0; yy < y1 && yy < sh; yy++) {
          var row = yy * sw;
          for (var xx = x0; xx < x1 && xx < sw; xx++) {
            var i = (row + xx) * 4;
            var a = sd[i + 3] / 255;
            // 白背景に合成
            r += sd[i] * a + 255 * (1 - a);
            g += sd[i + 1] * a + 255 * (1 - a);
            b += sd[i + 2] * a + 255 * (1 - a);
            n++;
          }
        }
        var o = (y * w + x) * 4;
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
      }
    }
    return { width: w, height: h, data: out };
  }

  /**
   * k-means で k 色のパレットを作る。
   * 重くならないよう、最大 maxSamples 個の画素を間引いて使う。初期値は k-means++。
   */
  function kmeans(img, k, opts) {
    opts = opts || {};
    var maxSamples = opts.maxSamples || 4000;
    var iterations = opts.iterations || 12;
    var rand = mulberry32(opts.seed || 12345);
    var d = img.data, total = img.width * img.height;

    // サンプリング（等間隔に間引く）
    var step = Math.max(1, total / maxSamples);
    var n = Math.min(total, Math.floor(total / step));
    var pts = new Float32Array(n * 3);
    for (var s = 0; s < n; s++) {
      var i = Math.floor(s * step) * 4;
      pts[s * 3] = d[i]; pts[s * 3 + 1] = d[i + 1]; pts[s * 3 + 2] = d[i + 2];
    }
    k = Math.max(1, Math.min(k, n));

    // k-means++ で初期の中心を選ぶ
    var cents = new Float32Array(k * 3);
    var first = Math.floor(rand() * n);
    cents[0] = pts[first * 3]; cents[1] = pts[first * 3 + 1]; cents[2] = pts[first * 3 + 2];
    var dist = new Float32Array(n);
    for (var p = 0; p < n; p++) dist[p] = Infinity;
    for (var c = 1; c < k; c++) {
      var sum = 0;
      for (p = 0; p < n; p++) {
        var dr = pts[p * 3] - cents[(c - 1) * 3];
        var dg = pts[p * 3 + 1] - cents[(c - 1) * 3 + 1];
        var db = pts[p * 3 + 2] - cents[(c - 1) * 3 + 2];
        var dd = dr * dr + dg * dg + db * db;
        if (dd < dist[p]) dist[p] = dd;
        sum += dist[p];
      }
      var pick = 0;
      if (sum > 0) {
        var target = rand() * sum;
        for (p = 0; p < n; p++) { target -= dist[p]; if (target <= 0) { pick = p; break; } }
      } else {
        pick = Math.floor(rand() * n); // 全部同じ色のとき
      }
      cents[c * 3] = pts[pick * 3]; cents[c * 3 + 1] = pts[pick * 3 + 1]; cents[c * 3 + 2] = pts[pick * 3 + 2];
    }

    // ロイドの反復
    var assign = new Int32Array(n);
    var acc = new Float64Array(k * 4);
    for (var it = 0; it < iterations; it++) {
      var changed = 0;
      acc.fill(0);
      for (p = 0; p < n; p++) {
        var best = 0, bestD = Infinity;
        for (c = 0; c < k; c++) {
          var er = pts[p * 3] - cents[c * 3];
          var eg = pts[p * 3 + 1] - cents[c * 3 + 1];
          var eb = pts[p * 3 + 2] - cents[c * 3 + 2];
          var ed = er * er + eg * eg + eb * eb;
          if (ed < bestD) { bestD = ed; best = c; }
        }
        if (assign[p] !== best || it === 0) changed++;
        assign[p] = best;
        acc[best * 4] += pts[p * 3]; acc[best * 4 + 1] += pts[p * 3 + 1];
        acc[best * 4 + 2] += pts[p * 3 + 2]; acc[best * 4 + 3]++;
      }
      for (c = 0; c < k; c++) {
        var cnt = acc[c * 4 + 3];
        if (cnt > 0) {
          cents[c * 3] = acc[c * 4] / cnt; cents[c * 3 + 1] = acc[c * 4 + 1] / cnt; cents[c * 3 + 2] = acc[c * 4 + 2] / cnt;
        }
      }
      if (changed === 0) break;
    }

    // 丸めて、重複した色を取り除く
    var seen = {}, palette = [];
    for (c = 0; c < k; c++) {
      var col = [Math.round(cents[c * 3]), Math.round(cents[c * 3 + 1]), Math.round(cents[c * 3 + 2])];
      var key = col.join(',');
      if (!seen[key]) { seen[key] = true; palette.push(col); }
    }
    // 明るさ順に並べる（パレット表示が見やすいように）
    palette.sort(function (a, b) {
      return (a[0] * 299 + a[1] * 587 + a[2] * 114) - (b[0] * 299 + b[1] * 587 + b[2] * 114);
    });
    return palette;
  }

  // パレットの中で一番近い色の番号を返す（RGB のユークリッド距離）
  function nearest(palette, r, g, b) {
    var best = 0, bestD = Infinity;
    for (var c = 0; c < palette.length; c++) {
      var p = palette[c];
      var dr = r - p[0], dg = g - p[1], db = b - p[2];
      var d = dr * dr + dg * dg + db * db;
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  // 8x8 の Bayer 行列（0〜63）
  var BAYER8 = (function () {
    var m = [[0]];
    while (m.length < 8) {
      var n = m.length, next = [];
      for (var y = 0; y < n * 2; y++) {
        next.push([]);
        for (var x = 0; x < n * 2; x++) {
          var base = 4 * m[y % n][x % n];
          var add = [[0, 2], [3, 1]][Math.floor(y / n)][Math.floor(x / n)];
          next[y].push(base + add);
        }
      }
      m = next;
    }
    return m;
  })();

  /**
   * パレットの色に置き換える。dither: 'none' | 'floyd' | 'bayer'
   * strength はディザの強さ（0〜1 程度。既定 1）。
   */
  function quantize(img, palette, dither, strength) {
    var w = img.width, h = img.height, src = img.data;
    var out = new Uint8ClampedArray(w * h * 4);
    if (strength === undefined) strength = 1;
    var x, y, i, c, p;

    if (dither === 'floyd') {
      // 誤差拡散（Floyd–Steinberg）。誤差を浮動小数で持つ
      var buf = new Float32Array(w * h * 3);
      for (i = 0; i < w * h; i++) {
        buf[i * 3] = src[i * 4]; buf[i * 3 + 1] = src[i * 4 + 1]; buf[i * 3 + 2] = src[i * 4 + 2];
      }
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          i = y * w + x;
          var r = buf[i * 3], g = buf[i * 3 + 1], b = buf[i * 3 + 2];
          c = nearest(palette, r, g, b);
          p = palette[c];
          out[i * 4] = p[0]; out[i * 4 + 1] = p[1]; out[i * 4 + 2] = p[2]; out[i * 4 + 3] = 255;
          var er = (r - p[0]) * strength, eg = (g - p[1]) * strength, eb = (b - p[2]) * strength;
          spread(buf, w, h, x + 1, y, er, eg, eb, 7 / 16);
          spread(buf, w, h, x - 1, y + 1, er, eg, eb, 3 / 16);
          spread(buf, w, h, x, y + 1, er, eg, eb, 5 / 16);
          spread(buf, w, h, x + 1, y + 1, er, eg, eb, 1 / 16);
        }
      }
      return { width: w, height: h, data: out };
    }

    if (dither === 'bayer') {
      // 順序ディザ。しきい値のずらし幅はパレットの色の間隔から決める
      var amp = bayerAmplitude(palette) * strength;
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          i = y * w + x;
          var t = (BAYER8[y & 7][x & 7] + 0.5) / 64 - 0.5; // -0.5〜0.5
          c = nearest(palette, src[i * 4] + t * amp, src[i * 4 + 1] + t * amp, src[i * 4 + 2] + t * amp);
          p = palette[c];
          out[i * 4] = p[0]; out[i * 4 + 1] = p[1]; out[i * 4 + 2] = p[2]; out[i * 4 + 3] = 255;
        }
      }
      return { width: w, height: h, data: out };
    }

    // ディザなし
    for (i = 0; i < w * h; i++) {
      c = nearest(palette, src[i * 4], src[i * 4 + 1], src[i * 4 + 2]);
      p = palette[c];
      out[i * 4] = p[0]; out[i * 4 + 1] = p[1]; out[i * 4 + 2] = p[2]; out[i * 4 + 3] = 255;
    }
    return { width: w, height: h, data: out };
  }

  function spread(buf, w, h, x, y, er, eg, eb, f) {
    if (x < 0 || x >= w || y >= h) return;
    var j = (y * w + x) * 3;
    buf[j] += er * f; buf[j + 1] += eg * f; buf[j + 2] += eb * f;
  }

  // 各色から一番近い別の色までの距離の平均（色が少ないほど大きい）。Bayer の幅に使う
  function bayerAmplitude(palette) {
    if (palette.length < 2) return 0;
    var total = 0;
    for (var a = 0; a < palette.length; a++) {
      var best = Infinity;
      for (var b = 0; b < palette.length; b++) {
        if (a === b) continue;
        var dr = palette[a][0] - palette[b][0], dg = palette[a][1] - palette[b][1], db = palette[a][2] - palette[b][2];
        var d = Math.sqrt(dr * dr + dg * dg + db * db);
        if (d < best) best = d;
      }
      total += best;
    }
    // RGB 3 軸に分かれるので √3 で割って 1 軸あたりの幅にする
    return Math.min(255, total / palette.length / Math.sqrt(3));
  }

  /**
   * 明るさ・コントラスト・彩度を調整する（縮小した後・減色の前にかける想定）。
   * adj: { brightness, contrast, saturation } いずれも -100〜100。0 なら変化なし。
   *   brightness: 全体に足す量（100 で +255）
   *   contrast:   128 を中心に広げる・狭める（-100 で灰色一色）
   *   saturation: 明るさ（輝度）からの離れ具合を (1 + s/100) 倍する（-100 で白黒）
   * すべて 0 のときは入力をそのまま返す（コピーしない）。それ以外は新しい画像を返す。
   */
  function adjust(img, adj) {
    adj = adj || {};
    var br = clampNum(adj.brightness, -100, 100);
    var ct = clampNum(adj.contrast, -100, 100);
    var st = clampNum(adj.saturation, -100, 100);
    if (br === 0 && ct === 0 && st === 0) return img;
    var add = br * 2.55;
    var c255 = ct * 2.55;
    var f = (259 * (c255 + 255)) / (255 * (259 - c255)); // よく使われるコントラストの式
    var m = 1 + st / 100;
    var src = img.data, n = img.width * img.height;
    var out = new Uint8ClampedArray(src.length);
    for (var i = 0; i < n; i++) {
      var o = i * 4;
      var r = f * (src[o] + add - 128) + 128;
      var g = f * (src[o + 1] + add - 128) + 128;
      var b = f * (src[o + 2] + add - 128) + 128;
      if (m !== 1) {
        var l = 0.299 * r + 0.587 * g + 0.114 * b;
        r = l + (r - l) * m; g = l + (g - l) * m; b = l + (b - l) * m;
      }
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = src[o + 3];
    }
    return { width: img.width, height: img.height, data: out };
  }

  // 数値でなければ 0、範囲外なら端に寄せる
  function clampNum(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) return 0;
    return Math.max(lo, Math.min(hi, v));
  }

  /**
   * 切り抜く範囲を画像の中に収める（整数にし、幅・高さは 1 以上）。
   * rect: { x, y, w, h }。画像からはみ出す分は縮めずに位置をずらし、それでも入らなければ縮める。
   */
  function clampRect(rect, imgW, imgH) {
    var w = Math.max(1, Math.min(Math.round(Number(rect.w) || 0), imgW));
    var h = Math.max(1, Math.min(Math.round(Number(rect.h) || 0), imgH));
    var x = Math.max(0, Math.min(Math.round(Number(rect.x) || 0), imgW - w));
    var y = Math.max(0, Math.min(Math.round(Number(rect.y) || 0), imgH - h));
    return { x: x, y: y, w: w, h: h };
  }

  /**
   * ドラッグの始点 (ax, ay) と終点 (bx, by) から切り抜く範囲を作る。
   * ratio（幅 / 高さ）を指定すると、その比率に合わせる（大きく動かした方向を優先）。
   * 画像の外に出た分は、始点を固定したまま比率を保って縮める。
   */
  function rectFromDrag(ax, ay, bx, by, imgW, imgH, ratio) {
    ax = Math.max(0, Math.min(ax, imgW)); ay = Math.max(0, Math.min(ay, imgH));
    bx = Math.max(0, Math.min(bx, imgW)); by = Math.max(0, Math.min(by, imgH));
    var sx = bx >= ax ? 1 : -1, sy = by >= ay ? 1 : -1;
    var w = Math.abs(bx - ax), h = Math.abs(by - ay);
    if (ratio > 0) {
      if (w / ratio >= h) h = w / ratio; else w = h * ratio;
      // 始点から画像の端までの余裕に収める
      var roomW = sx > 0 ? imgW - ax : ax, roomH = sy > 0 ? imgH - ay : ay;
      var k = Math.min(1, roomW / (w || 1), roomH / (h || 1));
      w *= k; h *= k;
    }
    var x = sx > 0 ? ax : ax - w, y = sy > 0 ? ay : ay - h;
    return clampRect({ x: x, y: y, w: w, h: h }, imgW, imgH);
  }

  /**
   * 範囲 rect の中に収まる、比率 ratio（幅 / 高さ）の一番大きい範囲を、中心をそろえて返す。
   * rect を省略すると画像全体を使う。
   */
  function fitRatio(rect, ratio, imgW, imgH) {
    rect = rect || { x: 0, y: 0, w: imgW, h: imgH };
    var w = rect.w, h = rect.h;
    if (w / h > ratio) w = h * ratio; else h = w / ratio;
    var cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
    return clampRect({ x: cx - w / 2, y: cy - h / 2, w: w, h: h }, imgW, imgH);
  }

  /** 画像の一部を切り抜いて新しい画像を返す。rect は clampRect で画像の中に収めてから使う。 */
  function crop(img, rect) {
    var r = clampRect(rect, img.width, img.height);
    var out = new Uint8ClampedArray(r.w * r.h * 4);
    for (var y = 0; y < r.h; y++) {
      var from = ((r.y + y) * img.width + r.x) * 4;
      out.set(img.data.subarray(from, from + r.w * 4), y * r.w * 4);
    }
    return { width: r.w, height: r.h, data: out };
  }

  /**
   * まとめて変換する。
   * options: { dots, paletteId ('auto' か PALETTES のキー), colors, dither,
   *            crop（省略可。{ x, y, w, h }）, adjust（省略可。{ brightness, contrast, saturation }） }
   * 戻り値: { image, palette, small }（small は調整をかけた後の縮小画像）
   */
  function convert(src, options) {
    if (options.crop) src = crop(src, options.crop);
    var small = adjust(downscale(src, options.dots), options.adjust);
    var palette = options.paletteId === 'auto'
      ? kmeans(small, options.colors)
      : getPalette(options.paletteId);
    var image = quantize(small, palette, options.dither);
    return { image: image, palette: palette, small: small };
  }

  return {
    PALETTES: PALETTES,
    hexToRgb: hexToRgb,
    rgbToHex: rgbToHex,
    getPalette: getPalette,
    downscale: downscale,
    kmeans: kmeans,
    quantize: quantize,
    adjust: adjust,
    clampRect: clampRect,
    rectFromDrag: rectFromDrag,
    fitRatio: fitRatio,
    crop: crop,
    convert: convert
  };
});
