import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

export type ComputeBackend = 'metal' | 'vulkan' | 'cpu';

export interface HardwareProfile {
  platform: NodeJS.Platform;
  arch: string;
  totalRamBytes: number;
  freeRamBytes: number;
  totalRamGb: number;
  cpuCores: number;
  cpuModel: string;
  freeDiskBytes: number;
  backend: ComputeBackend;
  hasUnifiedMetalGpu: boolean;
}

export function defaultModelsDir(platform: NodeJS.Platform = process.platform, homeDir = os.homedir(), localAppData = process.env.LOCALAPPDATA): string {
  if (platform === 'win32') {
    const base = localAppData || path.join(homeDir, 'AppData', 'Local');
    return path.join(base, 'Guanwei', 'models');
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Guanwei', 'models');
  }
  return path.join(homeDir, '.local', 'share', 'guanwei', 'models');
}

export function defaultUserDataDir(platform: NodeJS.Platform = process.platform, homeDir = os.homedir(), appData = process.env.APPDATA): string {
  if (platform === 'win32') {
    const base = appData || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(base, 'Guanwei', 'data');
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Guanwei', 'data');
  }
  return path.join(homeDir, '.guanwei', 'data');
}

export function getFreeDiskBytes(targetPath: string): number {
  try {
    let probe = path.resolve(targetPath);
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const stat = fs.statfsSync(probe);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return 0;
  }
}

/**
 * Detect conservative local compute backend.
 * - Apple Silicon macOS: Metal unified memory GPU acceleration.
 * - Intel macOS (e.g. macOS 12.6.2 x86_64): CPU fallback by default (avoids unstable legacy Metal/Intel iGPU).
 * - Windows: default to CPU unless discrete/Vulkan GPU is explicitly enabled (never assume all Intel iGPUs support Vulkan).
 */
export function detectComputeBackend(platform: NodeJS.Platform, arch: string, env: NodeJS.ProcessEnv = process.env): ComputeBackend {
  const override = (env.GUANWEI_AI_BACKEND || '').toLowerCase();
  if (override === 'cpu' || override === 'metal' || override === 'vulkan') return override;
  if (platform === 'darwin' && arch === 'arm64') return 'metal';
  return 'cpu';
}

export function inspectHardware(modelsDir = defaultModelsDir()): HardwareProfile {
  const cpus = os.cpus();
  const totalRamBytes = os.totalmem();
  const freeRamBytes = os.freemem();
  const platform = process.platform;
  const arch = process.arch;
  const backend = detectComputeBackend(platform, arch);
  return {
    platform,
    arch,
    totalRamBytes,
    freeRamBytes,
    totalRamGb: Math.round((totalRamBytes / (1024 ** 3)) * 10) / 10,
    cpuCores: cpus.length || 1,
    cpuModel: cpus[0]?.model || 'unknown',
    freeDiskBytes: getFreeDiskBytes(modelsDir),
    backend,
    hasUnifiedMetalGpu: platform === 'darwin' && arch === 'arm64',
  };
}
