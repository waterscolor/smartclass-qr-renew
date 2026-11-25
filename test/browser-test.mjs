/**
 * 无头浏览器集成测试（DevTools 协议驱动，实时等待结果，避免虚拟时间竞态）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test/out');
const distPath = path.join(root, 'dist/index.html');
if (!fs.existsSync(distPath)) {
  console.log('浏览器测试：跳过 — 未找到 dist/index.html，请先运行 node build.mjs');
  process.exit(0);
}

const dist = fs.readFileSync(distPath, 'utf8');
if (!dist.includes('</body>')) throw new Error('dist 缺少 </body>');
const harness = fs.readFileSync(path.join(root, 'test/harness.js'), 'utf8');

fs.mkdirSync(outDir, { recursive: true });
const pagePath = path.join(outDir, 'page-test.html');
fs.writeFileSync(pagePath, dist.replace('</body>', '<script>\n' + harness + '\n</script>\n</body>'), 'utf8');

// 优先使用环境变量 CHROME_PATH，其次探测各平台常见安装位置
const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
].filter(Boolean);

const EDGE = BROWSER_CANDIDATES.find((p) => fs.existsSync(p));
if (!EDGE) {
  console.log('浏览器测试：跳过 — 未找到 Chrome/Edge，可用 CHROME_PATH 指定');
  process.exit(0);
}

const PORT = 9400 + (process.pid % 300);
const profile = path.join(os.tmpdir(), 'wb-qr-cdp-' + Date.now());

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(EDGE, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  '--window-size=480,900',
  pathToFileURL(pagePath).href
], { stdio: 'ignore' });

async function findTarget() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch('http://127.0.0.1:' + PORT + '/json/list');
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && /page-test\.html/.test(t.url || ''));
      if (page && page.webSocketDebuggerUrl) return page;
    } catch (e) {
      /* 浏览器尚未就绪 */
    }
    await delay(200);
  }
  throw new Error('未找到调试目标');
}

let ws;
let seq = 0;
const pending = new Map();

function rpc(method, params) {
  return new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}

async function evaluate(expression) {
  const msg = await rpc('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: false
  });
  if (msg && msg.result && msg.result.result) return msg.result.result.value;
  return undefined;
}

let exitCode = 1;

try {
  const target = await findTarget();
  ws = new WebSocket(target.webSocketDebuggerUrl);

  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('WebSocket 连接失败'));
  });

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };

  const deadline = Date.now() + 60000;
  let text = '';

  while (Date.now() < deadline) {
    text = String(await evaluate(
      "(document.getElementById('harness-result') || {}).textContent || ''"
    ) || '');
    if (/###(PASS|FAIL)###/.test(text)) break;
    await delay(250);
  }

  const verdict = /###(PASS|FAIL)###\s*([\s\S]*)$/.exec(text);
  if (verdict) {
    console.log('浏览器测试：' + verdict[1] + ' — ' + verdict[2].trim());
    exitCode = verdict[1] === 'PASS' ? 0 : 1;
  } else {
    const status = await evaluate(
      "(document.getElementById('status') || {}).textContent || '(无)'"
    );
    console.log('浏览器测试：超时未出结论 — ' + text + ' | 页面状态: ' + status);
    exitCode = 1;
  }

  await rpc('Browser.close');
} catch (error) {
  console.log('浏览器测试：执行失败 — ' + error.message);
  exitCode = 1;
} finally {
  try {
    if (ws) ws.close();
  } catch (e) { /* 忽略关闭异常 */ }
  await delay(300);
  try {
    child.kill();
  } catch (e) { /* 忽略重复结束 */ }
  await delay(200);
  process.exit(exitCode);
}
