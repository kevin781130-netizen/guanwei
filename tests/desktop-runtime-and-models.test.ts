// Phases D-02 / D-03 / D-04 / D-05 桌面端核心模組整合與安全回歸測試
// 註：此測試驗證硬體分級、模型下載/SHA256/續傳、IPC 權限、Runtime 子行程管理與 Server 生產安全鎖；
// 不冒充真實 Qwen 模型推論驗收。
import { describe, it, expect, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  defaultModelsDir, detectComputeBackend, type HardwareProfile,
} from '../desktop/src/hardware';
import {
  MODEL_CATALOG, selectModelForHardware, ensureModelFile, sha256File,
} from '../desktop/src/models';
import { isAllowedIpcChannel, isTrustedIpcSender } from '../desktop/src/ipcContract';
import { LocalAiRuntimeManager } from '../desktop/src/runtimeManager';
import { DesktopServerManager } from '../desktop/src/serverManager';

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'guanwei-desktop-d234-'));

afterAll(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('Phase D-04: Hardware profiler & Apache-2.0 Qwen3 model catalog', () => {
  it('resolves standard macOS and Windows model storage paths', () => {
    expect(defaultModelsDir('darwin', '/Users/demo')).toBe('/Users/demo/Library/Application Support/Guanwei/models');
    expect(defaultModelsDir('win32', 'C:\\Users\\demo', 'C:\\Users\\demo\\AppData\\Local'))
      .toContain('Guanwei');
    expect(defaultModelsDir('win32', 'C:\\Users\\demo', 'C:\\Users\\demo\\AppData\\Local'))
      .toContain('models');
  });

  it('uses conservative compute backend (Metal on Apple Silicon, CPU fallback on Intel Mac & Windows)', () => {
    expect(detectComputeBackend('darwin', 'arm64', {})).toBe('metal');
    expect(detectComputeBackend('darwin', 'x64', {})).toBe('cpu');
    expect(detectComputeBackend('win32', 'x64', {})).toBe('cpu');
  });

  it('selects Apache-2.0 Qwen3 tiers based on RAM & GPU capability', () => {
    for (const m of MODEL_CATALOG) {
      expect(m.license).toBe('Apache-2.0');
      expect(m.attribution).toContain('Qwen');
      expect(m.downloadUrl).toMatch(/^https:\/\/huggingface\.co\/Qwen\//);
    }
    const base: HardwareProfile = {
      platform: 'darwin', arch: 'x64', totalRamBytes: 0, freeRamBytes: 0,
      totalRamGb: 8, cpuCores: 4, cpuModel: 'Intel', freeDiskBytes: 20e9,
      backend: 'cpu', hasUnifiedMetalGpu: false,
    };
    expect(selectModelForHardware({ ...base, totalRamGb: 8 }).id).toBe('qwen3-1.7b-q4_k_m');
    expect(selectModelForHardware({ ...base, totalRamGb: 16 }).id).toBe('qwen3-4b-q4_k_m');
    expect(selectModelForHardware({ ...base, totalRamGb: 24, backend: 'metal', hasUnifiedMetalGpu: true }).id).toBe('qwen3-8b-q4_k_m');
  });

  it('checks disk space, supports resumable download, verifies SHA-256, and protects existing valid models', async () => {
    const modelsDir = path.join(TMP, 'models');
    const payload = Buffer.from('GUANWEI_TEST_GGUF_PAYLOAD_BYTES_1234567890');
    const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');
    const spec = { ...MODEL_CATALOG[0], filename: 'test-model.gguf', approxSizeBytes: payload.byteLength };

    // 1. Insufficient disk space blocked before network
    await expect(ensureModelFile({
      modelsDir,
      spec,
      freeDiskBytes: 100 * 1024 * 1024, // < 512 MB safety margin
      expectedSha256: expectedSha,
    })).rejects.toThrow('INSUFFICIENT_DISK_SPACE');

    // 2. Resumable download from existing .part
    fs.mkdirSync(modelsDir, { recursive: true });
    const partPath = path.join(modelsDir, 'test-model.gguf.part');
    fs.writeFileSync(partPath, payload.subarray(0, 10));
    const progressEvents: number[] = [];

    const mockFetch = async (_url: string | URL | Request, init?: RequestInit) => {
      const range = (init?.headers as Record<string, string>)?.Range || '';
      expect(range).toBe('bytes=10-');
      const rest = payload.subarray(10);
      return new Response(rest, {
        status: 206,
        headers: { 'content-length': String(rest.byteLength) },
      });
    };

    const res1 = await ensureModelFile({
      modelsDir,
      spec,
      freeDiskBytes: 2 * 1024 * 1024 * 1024,
      expectedSha256: expectedSha,
      fetchImpl: mockFetch as typeof fetch,
      onProgress: p => progressEvents.push(p.percent),
    });
    expect(res1.reusedExisting).toBe(false);
    expect(res1.sha256).toBe(expectedSha);
    expect(progressEvents.at(-1)).toBe(100);
    expect(await sha256File(res1.modelPath)).toBe(expectedSha);

    // 3. Second call reuses existing model without calling fetch
    const res2 = await ensureModelFile({
      modelsDir,
      spec,
      freeDiskBytes: 2 * 1024 * 1024 * 1024,
      expectedSha256: expectedSha,
      fetchImpl: (() => { throw new Error('SHOULD_NOT_DOWNLOAD'); }) as unknown as typeof fetch,
    });
    expect(res2.reusedExisting).toBe(true);

    // 4. SHA-256 mismatch cleans .part and preserves existing valid file
    await expect(ensureModelFile({
      modelsDir,
      spec,
      freeDiskBytes: 2 * 1024 * 1024 * 1024,
      expectedSha256: '0'.repeat(64),
      fetchImpl: (async () => new Response(Buffer.from('CORRUPT'), { status: 200 })) as unknown as typeof fetch,
    })).rejects.toThrow('MODEL_SHA256_MISMATCH');
    expect(await sha256File(res1.modelPath)).toBe(expectedSha);
  });
});

describe('Phase D-02: IPC security contract', () => {
  it('allows only local splash or exact loopback server port and allowlisted channels', () => {
    expect(isAllowedIpcChannel('guanwei:get-status')).toBe(true);
    expect(isAllowedIpcChannel('guanwei:exec-shell')).toBe(false);

    expect(isTrustedIpcSender('file:///Applications/Guanwei.app/dist/splash.html', null)).toBe(true);
    expect(isTrustedIpcSender('http://127.0.0.1:45678/#/oracle', 45678)).toBe(true);
    expect(isTrustedIpcSender('http://127.0.0.1:9999/', 45678)).toBe(false);
    expect(isTrustedIpcSender('http://192.168.1.10:45678/', 45678)).toBe(false);
    expect(isTrustedIpcSender('https://evil.example.com/', 45678)).toBe(false);
  });
});

describe('Phase D-02/D-03: Managed Runtime + Desktop Server Manager + Production Auth Lock', () => {
  it('starts loopback runtime with random secret, wires DesktopServerManager in production mode (blocking DEV_AUTH_BYPASS), and cleanly stops both', async () => {
    const bundlePath = path.join(ROOT, 'server', 'dist-bundle', 'server.mjs');
    if (!fs.existsSync(bundlePath)) {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-server-bundle.mjs')], { cwd: ROOT });
    }

    // Create tiny executable fake llama-server script in TMP (validates lifecycle & bearer auth only)
    const fakeLlama = path.join(TMP, 'fake-llama-server.mjs');
    fs.writeFileSync(fakeLlama, `#!/usr/bin/env node
import http from 'node:http';
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
const apiKey = args[args.indexOf('--api-key') + 1];
const srv = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (req.headers.authorization !== 'Bearer ' + apiKey) { res.writeHead(401); res.end('no'); return; }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] }));
});
srv.listen(port, '127.0.0.1', () => console.log('fake-llama ready key=' + apiKey));
process.on('SIGTERM', () => srv.close(() => process.exit(0)));
`, { mode: 0o755 });

    const logs: string[] = [];
    const runtime = new LocalAiRuntimeManager({
      binaryPath: fakeLlama,
      modelPath: path.join(TMP, 'dummy.gguf'),
      backend: 'cpu',
      onLog: l => logs.push(l),
    });

    const staticDir = path.join(TMP, 'static');
    fs.mkdirSync(staticDir, { recursive: true });
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<html><body>GUANWEI_DESKTOP_OK</body></html>');

    const conn = await runtime.start();
    expect(conn.host).toBe('127.0.0.1');
    expect(conn.apiKey).toMatch(/^[a-f0-9]{64}$/);
    // Verify API key is redacted from logs
    expect(logs.join('\n')).not.toContain(conn.apiKey);

    const serverMgr = new DesktopServerManager({
      nodeExecPath: process.execPath,
      serverBundlePath: bundlePath,
      staticDir,
      dataDir: path.join(TMP, 'user-data'),
      logFile: path.join(TMP, 'logs', 'desktop.log'),
      localAi: conn,
      modelId: 'guanwei-ai',
    });

    try {
      const srv = await serverMgr.start();
      const home = await fetch(srv.url + '/');
      expect(home.status).toBe(200);
      expect(await home.text()).toContain('GUANWEI_DESKTOP_OK');

      // Production lock: packaged desktop server MUST reject DEV_AUTH_BYPASS
      const bypass = await fetch(srv.url + '/api/users/dev-guest', { method: 'POST' });
      expect(bypass.status).toBe(403);

      // AI provider is wired to local runtime
      const prov = await (await fetch(srv.url + '/api/ai/providers')).json();
      expect(prov.active).toBe('custom');
    } finally {
      const exit = await serverMgr.stop();
      expect(exit.code).toBe(0);
      await runtime.stop();
    }
  }, 20000);
});
