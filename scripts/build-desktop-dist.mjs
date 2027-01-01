#!/usr/bin/env node
/**
 * 组装桌面打包（Pake）用的干净静态目录 dist-desktop/。
 * 只复制运行期需要的文件，排除 tests / server / docs / .git 等开发文件。
 * 用法：node scripts/build-desktop-dist.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist-desktop');

/* index.html 运行期引用的全部资源（相对路径） */
const COPY = [
  'index.html',
  'manifest.webmanifest',
  'manifest.en.webmanifest',
  'sw.js',
  'LICENSE',
  'css',
  'js',
  'icons',
  'vendor',
  'launchers',
];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const item of COPY) {
  const src = path.join(ROOT, item);
  if (!fs.existsSync(src)) {
    console.error(`[build-desktop-dist] missing: ${item}`);
    process.exit(1);
  }
  fs.cpSync(src, path.join(OUT, item), { recursive: true });
}
console.log(`[build-desktop-dist] dist-desktop ready: ${COPY.join(', ')}`);
