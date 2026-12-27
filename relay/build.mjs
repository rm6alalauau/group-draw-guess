// 把 public/ 的前端內嵌進 Worker，輸出單一檔案 relay/dist/worker.js，上傳這個檔案即可
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', png: 'image/png' };
const pub = new URL('../public/', import.meta.url);
const assets = {};
for (const name of readdirSync(pub)) {
  const type = TYPES[name.split('.').pop()];
  if (!type) continue;
  const raw = readFileSync(new URL(name, pub));
  assets[`/${name}`] = {
    type,
    etag: `"${createHash('sha256').update(raw).digest('hex').slice(0, 16)}"`,
    gzip: gzipSync(raw, { level: 9 }).toString('base64'),
  };
  console.log(`${name} ${raw.length} bytes`);
}
const importLine = "import { ASSETS } from './assets.js';";
const src = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
if (!src.includes(importLine)) throw new Error('worker.js 找不到要替換的 import');
const out = src.replace(importLine, () => `const ASSETS = ${JSON.stringify(assets)};`);
mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
writeFileSync(new URL('./dist/worker.js', import.meta.url), out);
console.log(`relay/dist/worker.js ${Buffer.byteLength(out)} bytes`);
