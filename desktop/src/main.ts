import { app, BrowserWindow, ipcMain } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultModelsDir, defaultUserDataDir, inspectHardware } from './hardware.js';
import { ensureModelFile, selectModelForHardware } from './models.js';
import { LocalAiRuntimeManager } from './runtimeManager.js';
import { DesktopServerManager } from './serverManager.js';
import { isTrustedIpcSender, type DesktopInitStatus } from './ipcContract.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let runtimeManager: LocalAiRuntimeManager | null = null;
let serverManager: DesktopServerManager | null = null;
let currentStatus: DesktopInitStatus = {
  phase: 'detecting',
  message: '正在初始化觀微 AI…',
  progressPercent: 5,
  aiAvailable: false,
};

function resourceRoot(): string {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..', '..');
}

function resolveLlamaBinary(): string | null {
  if (process.env.GUANWEI_LLAMA_SERVER_BIN && fs.existsSync(process.env.GUANWEI_LLAMA_SERVER_BIN)) {
    return process.env.GUANWEI_LLAMA_SERVER_BIN;
  }
  const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const candidate = path.join(resourceRoot(), 'llama', exe);
  return fs.existsSync(candidate) ? candidate : null;
}

function logDesktopError(message: string): void {
  try {
    const logDir = path.join(defaultUserDataDir(), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, 'desktop.log'), `[${new Date().toISOString()}] ${message}\n`);
  } catch { /* ignore */ }
}

function publishStatus(next: DesktopInitStatus): void {
  currentStatus = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('guanwei:status-update', next);
  }
}

async function startGuanweiServer(aiEnabled: boolean): Promise<void> {
  publishStatus({
    phase: 'starting-server',
    message: '正在啟動觀微本機服務…',
    progressPercent: 92,
    aiAvailable: aiEnabled,
  });
  const root = resourceRoot();
  const serverBundlePath = path.join(root, 'server', 'dist-bundle', 'server.mjs');
  const staticDir = path.join(root, 'dist');
  const dataDir = defaultUserDataDir();
  const logFile = path.join(dataDir, 'logs', 'desktop.log');

  if (serverManager) await serverManager.stop();
  serverManager = new DesktopServerManager({
    nodeExecPath: process.execPath,
    runAsNode: true,
    serverBundlePath,
    staticDir,
    dataDir,
    logFile,
    localAi: aiEnabled ? runtimeManager?.connection ?? null : null,
    modelId: 'guanwei-ai',
  });
  const handle = await serverManager.start();
  publishStatus({
    phase: aiEnabled ? 'ready' : 'offline-ready',
    message: aiEnabled ? '觀微 AI 已就緒' : '已進入離線排盤模式',
    progressPercent: 100,
    aiAvailable: aiEnabled,
  });
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(handle.url + '/');
  }
}

async function runInitialization(): Promise<void> {
  try {
    const modelsDir = defaultModelsDir();
    publishStatus({ phase: 'detecting', message: '正在檢測本機運算環境…', progressPercent: 10, aiAvailable: false });
    const hw = inspectHardware(modelsDir);
    const spec = selectModelForHardware(hw);
    const llamaBin = resolveLlamaBinary();

    if (!llamaBin) {
      logDesktopError('llama-server binary not bundled; starting in offline divination mode');
      await startGuanweiServer(false);
      return;
    }

    publishStatus({ phase: 'downloading', message: '正在準備觀微 AI（首次啟動需下載，之後免重下）…', progressPercent: 15, aiAvailable: false });
    const modelRes = await ensureModelFile({
      modelsDir,
      spec,
      freeDiskBytes: hw.freeDiskBytes,
      onProgress: p => {
        publishStatus({
          phase: 'downloading',
          message: `正在準備觀微 AI（${p.percent}%）…`,
          progressPercent: 15 + Math.round(p.percent * 0.6),
          aiAvailable: false,
        });
      },
    });

    publishStatus({ phase: 'verifying', message: '正在驗證觀微 AI 完整性…', progressPercent: 80, aiAvailable: false });
    if (runtimeManager) await runtimeManager.stop();
    runtimeManager = new LocalAiRuntimeManager({
      binaryPath: llamaBin,
      modelPath: modelRes.modelPath,
      ctxSize: spec.recommendedCtxSize,
      backend: hw.backend,
      onLog: line => logDesktopError(line),
      onCrash: info => logDesktopError(`llama-server exited code=${info.code} signal=${info.signal} restarting=${info.restarting}`),
    });

    publishStatus({ phase: 'starting-ai', message: '正在喚醒觀微 AI 引擎…', progressPercent: 86, aiAvailable: false });
    await runtimeManager.start();
    await startGuanweiServer(true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logDesktopError(`Initialization failed: ${msg}`);
    publishStatus({
      phase: 'error',
      message: '觀微 AI 初始化未完成，您可重試或先使用離線九術排盤。',
      progressPercent: 0,
      aiAvailable: false,
      error: msg,
    });
  }
}

async function shutdownAll(): Promise<void> {
  await Promise.allSettled([
    serverManager?.stop(),
    runtimeManager?.stop(),
  ]);
  serverManager = null;
  runtimeManager = null;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: '觀微 · Guanwei',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  // Block untrusted external popups
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void mainWindow.loadFile(path.join(__dirname, 'splash.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

function assertSender(event: Electron.IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url || '';
  if (!isTrustedIpcSender(url, serverManager?.info?.port ?? null)) {
    throw new Error('IPC_UNTRUSTED_SENDER');
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  ipcMain.handle('guanwei:get-status', event => {
    assertSender(event);
    return currentStatus;
  });
  ipcMain.handle('guanwei:retry-init', async event => {
    assertSender(event);
    await runInitialization();
  });
  ipcMain.handle('guanwei:continue-offline', async event => {
    assertSender(event);
    await startGuanweiServer(false);
  });
  ipcMain.handle('guanwei:get-licenses', event => {
    assertSender(event);
    const licPath = path.join(resourceRoot(), 'desktop', 'THIRD_PARTY_LICENSES.md');
    return fs.existsSync(licPath) ? fs.readFileSync(licPath, 'utf8') : 'Guanwei (MIT) · Qwen3 (Apache-2.0) · llama.cpp (MIT) · Electron (MIT)';
  });

  app.whenReady().then(() => {
    createWindow();
    void runInitialization();
  });

  let quitting = false;
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void shutdownAll().finally(() => app.exit(0));
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
