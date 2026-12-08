#!/usr/bin/env node
// 将 Guanwei Node.js 后端（含 shared/core 与依赖）打包为独立单文件 server/dist-bundle/server.mjs
// 供桌面端 Electron 直接以内置 Node 22+（含 node:sqlite）启动，不依赖 tsx 或外部 node_modules。
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'server', 'dist-bundle');
const outFile = path.join(outDir, 'server.mjs');

fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.join(root, 'server', 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: outFile,
  external: ['node:sqlite'],
  // 为打包进 ESM 的 CJS 依赖（express/cors/lunar-typescript 等）提供原生 require() 垫片
  banner: {
    js: [
      "import { createRequire as __gwCreateRequire } from 'node:module';",
      "const require = __gwCreateRequire(import.meta.url);",
    ].join('\n'),
  },
  logLevel: 'info',
});

const stat = fs.statSync(outFile);
console.log(`[build-server-bundle] OK: ${outFile} (${(stat.size / 1024).toFixed(1)} kB)`);
