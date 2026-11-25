/**
 * 二维码解码管线：原始 → 灰度拉伸 → Otsu 二值 → 反色 → 自适应阈值（多窗口）。
 * 纯计算，不依赖 DOM，便于在 Node 中做自动化测试。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QRDecode = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function toGray(rgba, n) {
    var gray = new Uint8ClampedArray(n);
    for (var i = 0, p = 0; i < n; i++, p += 4) {
      gray[i] = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000;
    }
    return gray;
  }

  function grayToRGBA(gray, n) {
    var out = new Uint8ClampedArray(n * 4);
    for (var i = 0, p = 0; i < n; i++, p += 4) {
      var v = gray[i];
      out[p] = v;
      out[p + 1] = v;
      out[p + 2] = v;
      out[p + 3] = 255;
    }
    return out;
  }

  function invert(gray, n) {
    var out = new Uint8ClampedArray(n);
    for (var i = 0; i < n; i++) out[i] = 255 - gray[i];
    return out;
  }

  /** 按 2% / 98% 分位做线性拉伸，提升低对比度照片的可读性 */
  function stretch(gray, n) {
    var hist = new Uint32Array(256);
    for (var i = 0; i < n; i++) hist[gray[i]]++;

    var cutoff = Math.max(1, n * 0.02);
    var lo = 0, hi = 255, acc = 0, v;
    for (v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc > cutoff) { lo = v; break; }
    }
    acc = 0;
    for (v = 255; v >= 0; v--) {
      acc += hist[v];
      if (acc > cutoff) { hi = v; break; }
    }
    if (hi - lo < 24) { lo = 0; hi = 255; }

    var out = new Uint8ClampedArray(n);
    var k = 255 / (hi - lo);
    for (i = 0; i < n; i++) out[i] = (gray[i] - lo) * k;
    return out;
  }

  function otsu(gray, n) {
    var hist = new Uint32Array(256), i;
    for (i = 0; i < n; i++) hist[gray[i]]++;

    var sum = 0;
    for (i = 0; i < 256; i++) sum += i * hist[i];

    var sumB = 0, wB = 0, best = 0, threshold = 127;
    for (i = 0; i < 256; i++) {
      wB += hist[i];
      if (!wB) continue;
      var wF = n - wB;
      if (!wF) break;
      sumB += i * hist[i];
      var mB = sumB / wB;
      var mF = (sum - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; threshold = i; }
    }
    return threshold;
  }

  function binarize(gray, n, threshold) {
    var out = new Uint8ClampedArray(n);
    for (var i = 0; i < n; i++) out[i] = gray[i] > threshold ? 255 : 0;
    return out;
  }

  /** 局部均值阈值（积分图实现），对光照不均、投影翻拍更稳 */
  function adaptiveBinarize(gray, w, h, radius, k) {
    var stride = w + 1;
    var integral = new Uint32Array(stride * (h + 1));
    var x, y, rowSum;

    for (y = 0; y < h; y++) {
      rowSum = 0;
      var row = y * w;
      var prev = y * stride;
      var cur = prev + stride;
      for (x = 0; x < w; x++) {
        rowSum += gray[row + x];
        integral[cur + x + 1] = integral[prev + x + 1] + rowSum;
      }
    }

    var out = new Uint8ClampedArray(w * h);
    var r = Math.max(4, radius | 0);
    for (y = 0; y < h; y++) {
      var y1 = y - r < 0 ? 0 : y - r;
      var y2 = y + r >= h ? h - 1 : y + r;
      var sTop = y1 * stride, sBot = (y2 + 1) * stride;
      var cols = (y2 - y1 + 1);
      for (x = 0; x < w; x++) {
        var x1 = x - r < 0 ? 0 : x - r;
        var x2 = x + r >= w ? w - 1 : x + r;
        var sum = integral[sBot + x2 + 1] - integral[sTop + x2 + 1] -
                  integral[sBot + x1] + integral[sTop + x1];
        var mean = sum / (cols * (x2 - x1 + 1));
        out[y * w + x] = gray[y * w + x] > mean * (1 - k) ? 255 : 0;
      }
    }
    return out;
  }

  function run(jsQR, rgba, w, h, inversion) {
    try {
      var result = jsQR(rgba, w, h, { inversionAttempts: inversion || 'dontInvert' });
      return result && result.data ? result.data : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * @param {Function} jsQR jsQR 解码函数
   * @param {Uint8ClampedArray} rgba 像素数据
   * @param {number} width
   * @param {number} height
   * @returns {string|null} 解码文本
   */
  function decodePixels(jsQR, rgba, width, height) {
    var n = width * height;

    // 1) 原图直解（含反色尝试），覆盖绝大多数截图
    var hit = run(jsQR, rgba, width, height, 'attemptBoth');
    if (hit) return hit;

    var gray = toGray(rgba, n);
    var enhanced = stretch(gray, n);

    // 2) 对比度拉伸后的灰度
    hit = run(jsQR, grayToRGBA(enhanced, n), width, height, 'attemptBoth');
    if (hit) return hit;

    // 3) 全局 Otsu 二值 + 反色
    var bin = binarize(enhanced, n, otsu(enhanced, n));
    hit = run(jsQR, grayToRGBA(bin, n), width, height, 'dontInvert');
    if (hit) return hit;
    hit = run(jsQR, grayToRGBA(invert(bin, n), n), width, height, 'dontInvert');
    if (hit) return hit;

    // 4) 自适应阈值，两个窗口尺度 + 反色
    var base = Math.min(width, height);
    var radii = [Math.max(8, Math.round(base / 12)), Math.max(6, Math.round(base / 26))];
    for (var i = 0; i < radii.length; i++) {
      var local = adaptiveBinarize(enhanced, width, height, radii[i], 0.12);
      hit = run(jsQR, grayToRGBA(local, n), width, height, 'dontInvert');
      if (hit) return hit;
      hit = run(jsQR, grayToRGBA(invert(local, n), n), width, height, 'dontInvert');
      if (hit) return hit;
    }

    return null;
  }

  return { decodePixels: decodePixels, _internals: { toGray: toGray, stretch: stretch, otsu: otsu } };
});
