import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { allocateLoopbackPort, type RuntimeConnection } from './runtimeManager.js';

export interface DesktopServerConfig {
  nodeExecPath: string;
  serverBundlePath: string;
  staticDir: string;
  dataDir: string;
  logFile?: string;
  /** True when nodeExecPath is the Electron binary (sets ELECTRON_RUN_AS_NODE=1). */
  runAsNode?: boolean;
  localAi?: RuntimeConnection | null;
  modelId?: string;
  healthTimeoutMs?: number;
}

export interface DesktopServerHandle {
  url: string;
  port: number;
  pid: number;
}

async function waitForServerHealth(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error('GUANWEI_SERVER_HEALTH_TIMEOUT');
}

/**
 * Managed Guanwei Node.js Server controller:
 * - Loopback-only (127.0.0.1) on an ephemeral port
 * - Production NODE_ENV=production enforced (hard-locks DEV_AUTH_BYPASS off in packaged builds)
 * - Isolated SQLite data directory (GUANWEI_DATA_DIR)
 * - Clean SIGTERM shutdown ensuring SQLite WAL flush
 */
export class DesktopServerManager {
  private proc: ChildProcess | null = null;
  private handle: DesktopServerHandle | null = null;

  constructor(private readonly config: DesktopServerConfig) {}

  get info(): DesktopServerHandle | null {
    return this.handle;
  }

  async start(): Promise<DesktopServerHandle> {
    fs.mkdirSync(this.config.dataDir, { recursive: true });
    if (this.config.logFile) {
      fs.mkdirSync(path.dirname(this.config.logFile), { recursive: true });
    }
    const port = await allocateLoopbackPort();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production', // Hard lock: packaged desktop builds NEVER allow DEV_AUTH_BYPASS
      DEV_AUTH_BYPASS: 'false',
      HOST: '127.0.0.1',
      PORT: String(port),
      GUANWEI_DATA_DIR: this.config.dataDir,
      GUANWEI_STATIC_DIR: this.config.staticDir,
      TZ: process.env.TZ || 'Asia/Shanghai',
    };
    if (this.config.runAsNode) {
      env.ELECTRON_RUN_AS_NODE = '1';
    }
    if (this.config.localAi) {
      env.LLM_PROVIDER = 'custom';
      env.LLM_CUSTOM_ENDPOINT = this.config.localAi.endpoint;
      env.LLM_CUSTOM_KEY = this.config.localAi.apiKey;
      env.LLM_CUSTOM_MODEL = this.config.modelId || 'guanwei-local';
    } else {
      delete env.LLM_PROVIDER;
      delete env.LLM_CUSTOM_ENDPOINT;
      delete env.LLM_CUSTOM_KEY;
    }

    const child = spawn(this.config.nodeExecPath, [this.config.serverBundlePath], {
      cwd: this.config.dataDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = child;

    const redactSecret = this.config.localAi?.apiKey || '';
    const appendLog = (prefix: string, chunk: Buffer) => {
      if (!this.config.logFile) return;
      let text = chunk.toString('utf8');
      if (redactSecret) text = text.replaceAll(redactSecret, '[REDACTED]');
      fs.appendFileSync(this.config.logFile, `[${new Date().toISOString()}] [${prefix}] ${text}`);
    };
    child.stdout?.on('data', c => appendLog('server:out', c));
    child.stderr?.on('data', c => appendLog('server:err', c));

    const url = `http://127.0.0.1:${port}`;
    await waitForServerHealth(`${url}/api/health`, this.config.healthTimeoutMs ?? 15000);
    this.handle = { url, port, pid: child.pid ?? 0 };
    return this.handle;
  }

  async stop(): Promise<{ code: number | null; signal: string | null }> {
    this.handle = null;
    const child = this.proc;
    this.proc = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return { code: child?.exitCode ?? 0, signal: child?.signalCode ?? null };
    }
    const exited = new Promise<{ code: number | null; signal: string | null }>(resolve => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.kill('SIGTERM');
    return await Promise.race([
      exited,
      new Promise<{ code: number | null; signal: string | null }>(resolve => setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        resolve({ code: null, signal: 'SIGKILL' });
      }, 5000)),
    ]);
  }
}
