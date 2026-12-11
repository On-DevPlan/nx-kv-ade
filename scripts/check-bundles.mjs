#!/usr/bin/env node
// 构建后断言：server / client 产物不能残留对 nx-kv（宿主包）的裸引用。
//
// server 半侧必须把 SDK 内联（发布后只依赖 node: 内置模块）；
// client 半侧只允许宿主注入 react 三件套，不能 import 宿主包。
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = [
  ['server', join(ROOT, 'dist/server/index.js')],
  ['client', join(ROOT, 'dist/client/client.js')],
];
const FORBIDDEN = [
  /from\s+['"]nx-kv(?:\/[^'"]*)?['"]/,
  /from\s+['"]@nx-kv\/[^'"]*['"]/,
  /import\(\s*['"]nx-kv(?:\/[^'"]*)?['"]\s*\)/,
  /import\(\s*['"]@nx-kv\/[^'"]*['"]\s*\)/,
  /require\(\s*['"]nx-kv(?:\/[^'"]*)?['"]\s*\)/,
];

let failed = false;
for (const [label, file] of TARGETS) {
  if (!existsSync(file)) {
    console.error(`[check-bundles] 缺少 ${label} 产物：${file}`);
    failed = true;
    continue;
  }
  const code = readFileSync(file, 'utf8');
  for (const re of FORBIDDEN) {
    if (re.test(code)) {
      console.error(`[check-bundles] ${label} 产物仍引用宿主包（${re}）：${file}`);
      failed = true;
    }
  }
  console.log(`[check-bundles] ${label}: ${Math.round(statSync(file).size / 1024)} KB`);
}
if (failed) process.exit(1);
