/**
 * 端到端测试：改写规则 + 解码管线 + 生成结果回环校验 + 退化图像鲁棒性
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const jsQRmod = require(path.join(root, 'app/vendor/jsQR.js'));
const jsQR = typeof jsQRmod === 'function' ? jsQRmod : jsQRmod.default;
const qrcode = require(path.join(root, 'app/vendor/qrcode.js'));
const QRDecode = require(path.join(root, 'app/lib/qr-decode.js'));
const QRTransform = require(path.join(root, 'app/lib/transform.js'));
// pngjs 仅用于导出样例图，缺失时跳过，保证零依赖可跑
let PNG = null;
try {
  ({ PNG } = require('pngjs'));
} catch (e) {
  PNG = null;
}

// 合成样例：结构与真实签到链接一致，但学校与班课 ID 均为虚构值
const ORIGINAL = 'https://demo.example.edu:4430/signInUseFx?scheduleID=10000001&signInID=200002&rand=1760925013862&stamp=1760925060901&schoolID=1&classroomID=1001&schoolName=%E7%A4%BA%E4%BE%8B%E5%A4%A7%E5%AD%A6';
const EXPECTED = 'https://demo.example.edu:4430/signInUseFx?scheduleID=10000001&signInID=200002&rand=1760925013862&stamp=2760925060901&schoolID=1&classroomID=1001&schoolName=%E7%A4%BA%E4%BE%8B%E5%A4%A7%E5%AD%A6';

let pass = 0;
let fail = 0;

function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) {
    pass++;
    console.log('  PASS  ' + name);
  } else {
    fail++;
    console.log('  FAIL  ' + name);
    console.log('        期望: ' + String(expected).slice(0, 90));
    console.log('        实际: ' + String(actual).slice(0, 90));
  }
}

/* ---------------- 图像工具 ---------------- */

function renderQR(text, scale = 7, margin = 4) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const size = (count + margin * 2) * scale;
  const data = Buffer.alloc(size * size * 4, 255);

  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (!qr.isDark(y, x)) continue;
      for (let dy = 0; dy < scale; dy++) {
        const py = (y + margin) * scale + dy;
        let p = (py * size + (x + margin) * scale) * 4;
        for (let dx = 0; dx < scale; dx++) {
          data[p] = 0; data[p + 1] = 0; data[p + 2] = 0; data[p + 3] = 255;
          p += 4;
        }
      }
    }
  }
  return { width: size, height: size, data };
}

function decode(img) {
  return QRDecode.decodePixels(jsQR, new Uint8ClampedArray(img.data), img.width, img.height);
}

function rotate(img, deg) {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const w = img.width, h = img.height;
  const outW = Math.ceil(Math.abs(w * cos) + Math.abs(h * sin));
  const outH = Math.ceil(Math.abs(w * sin) + Math.abs(h * cos));
  const out = Buffer.alloc(outW * outH * 4, 255);
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const ox = (outW - 1) / 2, oy = (outH - 1) / 2;

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const dx = x - ox, dy = y - oy;
      const sx = cos * dx + sin * dy + cx;
      const sy = -sin * dx + cos * dy + cy;
      const i = (y * outW + x) * 4;
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) continue;

      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
      const fx = sx - x0, fy = sy - y0;
      const p00 = (y0 * w + x0) * 4, p10 = (y0 * w + x1) * 4;
      const p01 = (y1 * w + x0) * 4, p11 = (y1 * w + x1) * 4;
      for (let c = 0; c < 3; c++) {
        const top = img.data[p00 + c] * (1 - fx) + img.data[p10 + c] * fx;
        const bot = img.data[p01 + c] * (1 - fx) + img.data[p11 + c] * fx;
        out[i + c] = top * (1 - fy) + bot * fy;
      }
      out[i + 3] = 255;
    }
  }
  return { width: outW, height: outH, data: out };
}

function blur(img, radius, passes = 2) {
  const w = img.width, h = img.height;
  let src = Buffer.from(img.data);
  let dst = Buffer.alloc(src.length);

  for (let p = 0; p < passes; p++) {
    // 横向
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0, cnt = 0;
        for (let k = -radius; k <= radius; k++) {
          const nx = Math.min(w - 1, Math.max(0, x + k));
          sum += src[(y * w + nx) * 4];
          cnt++;
        }
        const i = (y * w + x) * 4;
        dst[i] = dst[i + 1] = dst[i + 2] = sum / cnt;
        dst[i + 3] = 255;
      }
    }
    // 纵向
    const tmp = Buffer.from(dst);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0, cnt = 0;
        for (let k = -radius; k <= radius; k++) {
          const ny = Math.min(h - 1, Math.max(0, y + k));
          sum += tmp[(ny * w + x) * 4];
          cnt++;
        }
        const i = (y * w + x) * 4;
        dst[i] = dst[i + 1] = dst[i + 2] = sum / cnt;
      }
    }
    src = Buffer.from(dst);
  }
  return { width: w, height: h, data: src };
}

function resize(img, targetW) {
  const factor = targetW / img.width;
  const w = Math.round(img.width * factor);
  const h = Math.round(img.height * factor);
  const out = Buffer.alloc(w * h * 4);
  const sx = img.width / w, sy = img.height / h;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      const x0 = Math.floor(x * sx), x1 = Math.min(img.width, Math.ceil((x + 1) * sx));
      const y0 = Math.floor(y * sy), y1 = Math.min(img.height, Math.ceil((y + 1) * sy));
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const p = (yy * img.width + xx) * 4;
          r += img.data[p]; g += img.data[p + 1]; b += img.data[p + 2]; n++;
        }
      }
      const i = (y * w + x) * 4;
      out[i] = r / n; out[i + 1] = g / n; out[i + 2] = b / n; out[i + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

function mapPixels(img, fn) {
  const out = Buffer.from(img.data);
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let i = 0; i < out.length; i += 4) {
    const rgb = fn(out[i], out[i + 1], out[i + 2], i);
    out[i] = clamp(rgb[0]); out[i + 1] = clamp(rgb[1]); out[i + 2] = clamp(rgb[2]);
  }
  return { width: img.width, height: img.height, data: out };
}

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------- 1. 改写规则 ---------------- */

console.log('\n[1] stamp 改写规则');
const t1 = QRTransform.rewriteStamp(ORIGINAL);
check('1.1 结果为 ok', t1.ok, true);
check('1.2 仅首位 1 -> 2', t1.text, EXPECTED);
check('1.3 长度不变', t1.text.length, ORIGINAL.length);
check('1.4 其余参数未变', t1.text.replace('stamp=2760925060901', 'stamp=1760925060901'), ORIGINAL);
check('1.5 百分号编码未二次编码', /schoolName=%E7%A4%BA%E4%BE%8B/.test(t1.text), true);
check('1.6 stamp 首位非 1 时不改', QRTransform.rewriteStamp(ORIGINAL.replace('stamp=1', 'stamp=9')).ok, false);
check('1.7 无 stamp 时不处理', QRTransform.rewriteStamp('https://a.cn/x?y=1').ok, false);
check('1.8 非 URL 不处理', QRTransform.rewriteStamp('随便一段文字').ok, false);
check('1.9 幂等性：改后再改不应重复命中',
  QRTransform.rewriteStamp(t1.text).ok, false);

/* ---------------- 2. 生成 → 解码 回环 ---------------- */

console.log('\n[2] 生成 → 解码 回环');
const imgOriginal = renderQR(ORIGINAL);
check('2.1 原码可解码', decode(imgOriginal), ORIGINAL);

const imgNew = renderQR(t1.text);
check('2.2 新码解码结果 = 目标链接', decode(imgNew), EXPECTED);
check('2.3 新码内容与旧码不同', decode(imgNew) === ORIGINAL, false);

/* ---------------- 3. 退化图像鲁棒性 ---------------- */

console.log('\n[3] 退化/翻拍场景');
const cases = [];

cases.push(['3.1 旋转 7°', rotate(renderQR(ORIGINAL, 5), 7)]);
cases.push(['3.2 旋转 -11°', rotate(renderQR(ORIGINAL, 5), -11)]);
cases.push(['3.3 高斯模糊 r=2', blur(renderQR(ORIGINAL, 6), 2)]);
cases.push(['3.4 降采样到 420px', resize(renderQR(ORIGINAL, 8), 420)]);
cases.push(['3.5 低对比度 55%', blur(mapPixels(renderQR(ORIGINAL, 6), (r, g, b) => {
  const f = (v) => 128 + (v - 128) * 0.55;
  return [f(r), f(g), f(b)];
}), 1, 1)]);
cases.push(['3.6 叠加噪声', mapPixels(blur(renderQR(ORIGINAL, 6), 1, 1), (r, g, b, i) => {
  const rnd = mulberry32(i + 7);
  const n = (rnd() - 0.5) * 36;
  return [r + n, g + n, b + n];
})]);
cases.push(['3.7 反色（白码黑底）', mapPixels(renderQR(ORIGINAL, 6), (r, g, b) => [255 - r, 255 - g, 255 - b])]);
cases.push(['3.8 综合退化（旋转+模糊+降采样+噪声）', (() => {
  let im = rotate(renderQR(ORIGINAL, 8), 5);
  im = blur(im, 1, 2);
  im = resize(im, 700);
  return mapPixels(im, (r, g, b, i) => {
    const rnd = mulberry32(i + 3);
    const n = (rnd() - 0.5) * 20;
    return [r + n, g + n, b + n];
  });
})()]);

for (const [name, img] of cases) {
  check(name, decode(img), ORIGINAL);
}

/* ---------------- 4. 负样本 ---------------- */

console.log('\n[4] 负样本');
const blank = { width: 400, height: 400, data: Buffer.alloc(400 * 400 * 4, 255) };
check('4.1 纯白图不误报', decode(blank), null);
const noise = { width: 400, height: 400, data: Buffer.alloc(400 * 400 * 4) };
for (let i = 0; i < noise.data.length; i += 4) {
  const rnd = mulberry32(i + 11);
  noise.data[i] = noise.data[i + 1] = noise.data[i + 2] = rnd() * 255;
  noise.data[i + 3] = 255;
}
check('4.2 随机噪声不误报', decode(noise), null);

/* ---------------- 输出样本（可选） ---------------- */

if (PNG) {
  fs.mkdirSync(path.join(root, 'test/out'), { recursive: true });
  fs.writeFileSync(path.join(root, 'test/out/original.png'), PNG.sync.write({ width: imgOriginal.width, height: imgOriginal.height, data: imgOriginal.data }));
  fs.writeFileSync(path.join(root, 'test/out/new.png'), PNG.sync.write({ width: imgNew.width, height: imgNew.height, data: imgNew.data }));
  fs.writeFileSync(path.join(root, 'test/out/degraded.png'), PNG.sync.write({ width: cases[7][1].width, height: cases[7][1].height, data: cases[7][1].data }));
}

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
