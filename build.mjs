/**
 * 构建脚本：把 CSS 与所有 JS 依赖内联进单个 index.html，产出 dist/index.html
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const appDir = path.join(root, 'app');
const distDir = path.join(root, 'dist');

const read = (p) => fs.readFileSync(path.join(appDir, p), 'utf8');

let html = read('index.html');

html = html.replace(
  '<link rel="stylesheet" href="./styles.css">',
  '<style>\n' + read('styles.css') + '</style>'
);

html = html.replace(/<script src="([^"]+)"><\/script>/g, (match, src) => {
  const code = read(src.replace(/^\.\//, ''));
  if (code.includes('</script')) {
    throw new Error('依赖包含 </script 字面量，需转义：' + src);
  }
  return '<script>\n' + code + '\n</script>';
});

if (html.includes('href="./styles.css"') || /<script src=/.test(html)) {
  throw new Error('仍有未内联的外部资源');
}

fs.mkdirSync(distDir, { recursive: true });
const outFile = path.join(distDir, 'index.html');
fs.writeFileSync(outFile, html, 'utf8');

console.log('built: ' + outFile);
console.log('size : ' + (Buffer.byteLength(html) / 1024).toFixed(1) + ' KB');
console.log('// 检查未使用的占位：', /__[A-Z_]+__/.test(html) ? '发现占位符' : '无');
