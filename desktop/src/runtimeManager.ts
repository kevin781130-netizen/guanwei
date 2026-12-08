import crypto from 'node:crypto';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import type { ComputeBackend } from './hardware.js';

export interface RuntimeConfig {
  binaryPath: string;
  modelPath: string;
  ctxSize?: number;
  backend: ComputeBackend;
  healthTimeoutMs?: number;
  maxCrashRestarts?: number;
  onLog?: (line: string) => void;
  onCrash?: (info: { code: number | null; signal: string | null; restarting: boolean; backend: ComputeBackend }) => void;
}

export interface RuntimeConnection {
  host: '127.0.0.1';
  port: number;
  apiKey: string;
  endpoint: string;
  healthUrl: string;
  backend: ComputeBackend;
  pid: number;
}

export function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('FAILED_TO_ALLOCATE_PORT')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForRuntimeHealth(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('LOCAL_AI_RUNTIME_HEALTH_TIMEOUT');
}

/**
 * Managed llama.cpp (llama-server) subprocess controller:
 * - Strictly bound to 127.0.0.1 on an ephemeral port
 * - Per-session 256-bit random API key (never persisted)
 * - Automatic CPU fallback (-ngl 0) on GPU init crash
 * - Bounded crash recovery (max 3 restarts)
 * - Clean SIGTERM -> SIGKILL shutdown with zero orphan processes
 */
export class LocalAiRuntimeManager {
  private proc: ChildProcess | null = null;
  private conn: RuntimeConnection | null = null;
  private stopping = false;
  private restarts = 0;
  private activeBackend: ComputeBackend;

  constructor(private readonly config: RuntimeConfig) {
    this.activeBackend = config.backend;
  }

  get connection(): RuntimeConnection | null {
    return this.conn;
  }

  async start(): Promise<RuntimeConnection> {
    this.stopping = false;
    const port = await allocateLoopbackPort();
    const apiKey = crypto.randomBytes(32).toString('hex');
    const gpuLayers = this.activeBackend === 'cpu' ? '0' : '99';
    const ctxSize = String(this.config.ctxSize ?? 4096);

    const args = [
      '--host', '127.0.0.1',
      '--port', String(port),
      '--api-key', apiKey,
      '-m', this.config.modelPath,
      '--ctx-size', ctxSize,
      '-ngl', gpuLayers,
    ];

    const child = spawn(this.config.binaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    this.proc = child;

    const logLine = (chunk: Buffer) => {
      const safe = chunk.toString('utf8').replaceAll(apiKey, '[REDACTED]').trim();
      if (safe) this.config.onLog?.(`[llama-server] ${safe}`);
    };
    child.stdout?.on('data', logLine);
    child.stderr?.on('data', logLine);

    const conn: RuntimeConnection = {
      host: '127.0.0.1',
      port,
      apiKey,
      endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
      healthUrl: `http://127.0.0.1:${port}/health`,
      backend: this.activeBackend,
      pid: child.pid ?? 0,
    };

    child.once('exit', (code, signal) => {
      if (this.proc === child) this.proc = null;
      if (this.stopping) return;
      const maxRestarts = this.config.maxCrashRestarts ?? 3;
      const canRestart = this.restarts < maxRestarts;
      // Fallback to CPU if GPU backend crashed
      if (this.activeBackend !== 'cpu') {
        this.activeBackend = 'cpu';
      }
      this.config.onCrash?.({ code, signal, restarting: canRestart, backend: this.activeBackend });
      if (canRestart) {
        this.restarts++;
        setTimeout(() => {
          if (!this.stopping) void this.start().catch(() => {});
        }, 500 * this.restarts);
      }
    });

    await waitForRuntimeHealth(conn.healthUrl, this.config.healthTimeoutMs ?? 30000);
    this.conn = conn;
    return conn;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.conn = null;
    const child = this.proc;
    this.proc = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    child.kill('SIGTERM');
    await Promise.race([
      exited,
      new Promise<void>(resolve => setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        resolve();
      }, 5000)),
    ]);
  }
}
