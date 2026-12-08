// Phase D-01 Backend Desktop Readiness 回归测试
// 验证：GUANWEI_STATIC_DIR、API 优先于 SPA fallback、Path Traversal 防护、
// SIGTERM 优雅关闭 + SQLite WAL 完整落盤、独立 esbuild server.mjs 冒烟。
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const BUNDLE_FILE = path.join(ROOT, 'server', 'dist-bundle', 'server.mjs');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'guanwei-d01-'));
const STATIC_DIR = path.join(TMP_ROOT, 'static');
const DATA_DIR = path.join(TMP_ROOT, 'data');
const SECRET_OUTSIDE = path.join(TMP_ROOT, 'outside-secret.txt');

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function waitHealth(baseUrl: string, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return await r.json();
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error('Standalone server.mjs health check timed out');
}

describe('Phase D-01: Standalone server.mjs + static serving + graceful shutdown', () => {
  let proc: ChildProcess | null = null;
  let port = 0;
  let baseUrl = '';

  beforeAll(async () => {
    fs.mkdirSync(path.join(STATIC_DIR, 'assets'), { recursive: true });
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(STATIC_DIR, 'index.html'), '<!doctype html><html><body>GUANWEI_D01_SPA</body></html>');
    fs.writeFileSync(path.join(STATIC_DIR, 'assets', 'app.js'), 'console.log("d01");');
    fs.writeFileSync(SECRET_OUTSIDE, 'TOP_SECRET_DO_NOT_LEAK');

    // 先打包独立 server.mjs
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-server-bundle.mjs')], {
      cwd: ROOT,
      stdio: 'pipe',
    });
    expect(fs.existsSync(BUNDLE_FILE)).toBe(true);

    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    proc = spawn(process.execPath, [BUNDLE_FILE], {
      cwd: TMP_ROOT, // 故意从无关目录启动，验证 server.mjs 完全自包含
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        GUANWEI_DATA_DIR: DATA_DIR,
        GUANWEI_STATIC_DIR: STATIC_DIR,
        TZ: 'Asia/Shanghai',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const health = await waitHealth(baseUrl);
    expect(health.status).toBe('ok');
    expect(health.store).toBe('sqlite');
  }, 25000);

  afterAll(() => {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGKILL');
    }
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  });

  it('serves static dist files and SPA fallback while keeping /api/* priority', async () => {
    const home = await fetch(`${baseUrl}/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('GUANWEI_D01_SPA');
    expect(home.headers.get('cache-control')).toContain('no-store');

    const asset = await fetch(`${baseUrl}/assets/app.js`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('console.log("d01")');

    // SPA route fallback
    const spa = await fetch(`${baseUrl}/oracle/history`);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('GUANWEI_D01_SPA');

    // Unknown /api/* MUST return JSON 404, never index.html
    const unknownApi = await fetch(`${baseUrl}/api/nonexistent-endpoint`);
    expect(unknownApi.status).toBe(404);
    const body = await unknownApi.json();
    expect(body.error).toBe('API_NOT_FOUND');
  });

  it('blocks Path Traversal attempts outside GUANWEI_STATIC_DIR', async () => {
    for (const p of ['/%2e%2e/outside-secret.txt', '/assets/%2e%2e/%2e%2e/outside-secret.txt', '/..%5coutside-secret.txt']) {
      const res = await fetch(`${baseUrl}${p}`);
      expect([400, 403, 404]).toContain(res.status);
      const text = await res.text();
      expect(text).not.toContain('TOP_SECRET_DO_NOT_LEAK');
    }
  });

  it('persists SQLite data, flushes WAL on SIGTERM, and exits cleanly with code 0', async () => {
    // 注册并写入一条占卜记录
    const reg = await fetch(`${baseUrl}/api/users/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'd01_tester', password: 'Password123!' }),
    });
    expect(reg.status).toBe(200);
    const regData = await reg.json();
    expect(regData.token).toMatch(/^[a-f0-9]{64}$/);

    const div = await fetch(`${baseUrl}/api/divine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Guanwei-Token': regData.token },
      body: JSON.stringify({ username: 'd01_tester', artId: 'tarot', inputs: { question: 'D01 WAL test' }, question: 'D01 WAL test' }),
    });
    expect(div.status).toBe(200);
    const divData = await div.json();

    // 发送 SIGTERM，验证优雅关闭退出码 0
    const exitPromise = new Promise<{ code: number | null; signal: string | null }>(resolve => {
      proc!.once('exit', (code, signal) => resolve({ code, signal }));
    });
    proc!.kill('SIGTERM');
    const exitInfo = await Promise.race([
      exitPromise,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Graceful shutdown timeout')), 5000)),
    ]);
    expect(exitInfo.code).toBe(0);

    // 直接只读打开主 guanwei.db，确认 WAL 已落盘且记录完整存在
    const dbFile = path.join(DATA_DIR, 'guanwei.db');
    expect(fs.existsSync(dbFile)).toBe(true);
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const userRow = db.prepare('SELECT username FROM users WHERE username = ?').get('d01_tester') as { username?: string };
      const divRow = db.prepare('SELECT id, question FROM divinations WHERE id = ?').get(divData.divineId) as { id?: string; question?: string };
      expect(userRow?.username).toBe('d01_tester');
      expect(divRow?.question).toBe('D01 WAL test');
    } finally {
      db.close();
    }
  }, 15000);
});
