import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopInitStatus } from './ipcContract.js';

// Strictly expose only minimal read-only status & lifecycle controls; zero Node.js / fs / process APIs.
contextBridge.exposeInMainWorld('guanweiDesktop', {
  getStatus: (): Promise<DesktopInitStatus> => ipcRenderer.invoke('guanwei:get-status'),
  retryInit: (): Promise<void> => ipcRenderer.invoke('guanwei:retry-init'),
  continueOffline: (): Promise<void> => ipcRenderer.invoke('guanwei:continue-offline'),
  getLicenses: (): Promise<string> => ipcRenderer.invoke('guanwei:get-licenses'),
  onStatus: (cb: (status: DesktopInitStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: DesktopInitStatus) => cb(status);
    ipcRenderer.on('guanwei:status-update', listener);
    return () => ipcRenderer.removeListener('guanwei:status-update', listener);
  },
});
