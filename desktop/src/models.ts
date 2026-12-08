import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HardwareProfile } from './hardware.js';

export type ModelTierId = 'qwen3-1.7b-q4_k_m' | 'qwen3-4b-q4_k_m' | 'qwen3-8b-q4_k_m';

export interface LocalModelSpec {
  id: ModelTierId;
  displayName: string;
  upstreamRepo: string;
  filename: string;
  quantization: 'Q4_K_M';
  license: 'Apache-2.0';
  attribution: string;
  downloadUrl: string;
  approxSizeBytes: number;
  /** Optional pinned SHA-256 hex (lowercase 64 chars); if set, download MUST match before activation. */
  sha256?: string;
  minRamGb: number;
  recommendedCtxSize: number;
}

export const DISK_SAFETY_MARGIN_BYTES = 512 * 1024 * 1024; // 512 MB safety buffer

/**
 * Verified Apache-2.0 Qwen3 GGUF model catalog.
 * Sources point to official Qwen Hugging Face GGUF repositories.
 */
export const MODEL_CATALOG: ReadonlyArray<LocalModelSpec> = [
  {
    id: 'qwen3-1.7b-q4_k_m',
    displayName: 'Guanwei AI (Lite)',
    upstreamRepo: 'Qwen/Qwen3-1.7B-GGUF',
    filename: 'Qwen3-1.7B-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    license: 'Apache-2.0',
    attribution: 'Qwen3-1.7B by Qwen Team, Alibaba Cloud (Apache-2.0)',
    downloadUrl: 'https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf',
    approxSizeBytes: 1_280_000_000,
    minRamGb: 8,
    recommendedCtxSize: 4096,
  },
  {
    id: 'qwen3-4b-q4_k_m',
    displayName: 'Guanwei AI (Standard)',
    upstreamRepo: 'Qwen/Qwen3-4B-GGUF',
    filename: 'Qwen3-4B-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    license: 'Apache-2.0',
    attribution: 'Qwen3-4B by Qwen Team, Alibaba Cloud (Apache-2.0)',
    downloadUrl: 'https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf',
    approxSizeBytes: 2_650_000_000,
    minRamGb: 16,
    recommendedCtxSize: 8192,
  },
  {
    id: 'qwen3-8b-q4_k_m',
    displayName: 'Guanwei AI (Pro)',
    upstreamRepo: 'Qwen/Qwen3-8B-GGUF',
    filename: 'Qwen3-8B-Q4_K_M.gguf',
    quantization: 'Q4_K_M',
    license: 'Apache-2.0',
    attribution: 'Qwen3-8B by Qwen Team, Alibaba Cloud (Apache-2.0)',
    downloadUrl: 'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
    approxSizeBytes: 5_030_000_000,
    minRamGb: 20,
    recommendedCtxSize: 8192,
  },
];

export function selectModelForHardware(hw: HardwareProfile): LocalModelSpec {
  if (hw.totalRamGb >= 20 && (hw.hasUnifiedMetalGpu || hw.backend === 'vulkan')) {
    return MODEL_CATALOG[2]; // 8B
  }
  if (hw.totalRamGb >= 12) {
    return MODEL_CATALOG[1]; // 4B
  }
  return MODEL_CATALOG[0]; // 1.7B
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export interface DownloadProgress {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  resumed: boolean;
}

export interface EnsureModelOptions {
  modelsDir: string;
  spec: LocalModelSpec;
  freeDiskBytes: number;
  expectedSha256?: string;
  fetchImpl?: typeof fetch;
  onProgress?: (p: DownloadProgress) => void;
  signal?: AbortSignal;
}

export interface EnsureModelResult {
  modelPath: string;
  sha256: string;
  reusedExisting: boolean;
}

/**
 * Ensure model exists locally with SHA-256 verification, disk-space pre-check,
 * resumable download (.part), and atomic rename so valid existing models are never corrupted.
 */
export async function ensureModelFile(opts: EnsureModelOptions): Promise<EnsureModelResult> {
  const { modelsDir, spec, freeDiskBytes, onProgress, signal } = opts;
  const fetchFn = opts.fetchImpl ?? fetch;
  const expected = (opts.expectedSha256 || spec.sha256 || '').toLowerCase().trim();

  fs.mkdirSync(modelsDir, { recursive: true });
  const finalPath = path.join(modelsDir, spec.filename);
  const partPath = finalPath + '.part';
  const metaPath = finalPath + '.sha256';

  // 1. Reuse existing verified model without re-downloading
  if (fs.existsSync(finalPath) && fs.statSync(finalPath).size > 0) {
    const actual = await sha256File(finalPath);
    if (!expected || actual === expected) {
      return { modelPath: finalPath, sha256: actual, reusedExisting: true };
    }
    // Existing model does not match newly expected hash; keep old intact until new .part is verified!
  }

  // 2. Disk space pre-check (accounting for existing .part bytes)
  const existingPartBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
  const neededBytes = Math.max(0, spec.approxSizeBytes - existingPartBytes) + DISK_SAFETY_MARGIN_BYTES;
  if (freeDiskBytes < neededBytes) {
    throw new Error(`INSUFFICIENT_DISK_SPACE: need ${(neededBytes / (1024 ** 3)).toFixed(2)} GB, available ${(freeDiskBytes / (1024 ** 3)).toFixed(2)} GB`);
  }

  // 3. Resumable download into .part
  const headers: Record<string, string> = {};
  if (existingPartBytes > 0) headers.Range = `bytes=${existingPartBytes}-`;
  const res = await fetchFn(spec.downloadUrl, { headers, signal });
  if (!res.ok && res.status !== 206) {
    throw new Error(`MODEL_DOWNLOAD_HTTP_${res.status}`);
  }
  const resumed = res.status === 206 && existingPartBytes > 0;
  const startOffset = resumed ? existingPartBytes : 0;
  const contentLen = Number(res.headers.get('content-length') || 0);
  const totalBytes = contentLen > 0 ? startOffset + contentLen : spec.approxSizeBytes;

  const reader = res.body?.getReader();
  if (!reader) throw new Error('MODEL_DOWNLOAD_EMPTY_BODY');

  const out = fs.createWriteStream(partPath, { flags: resumed ? 'a' : 'w' });
  let downloadedBytes = startOffset;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        if (!out.write(Buffer.from(value))) {
          await new Promise<void>(r => out.once('drain', r));
        }
        downloadedBytes += value.byteLength;
        onProgress?.({
          downloadedBytes,
          totalBytes,
          percent: totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0,
          resumed,
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.on('error', reject);
    });
  } catch (err) {
    out.destroy();
    throw err;
  } finally {
    reader.releaseLock();
  }

  // 4. Verify SHA-256 before atomic swap
  const actualSha = await sha256File(partPath);
  if (expected && actualSha !== expected) {
    fs.rmSync(partPath, { force: true });
    throw new Error(`MODEL_SHA256_MISMATCH: expected=${expected} actual=${actualSha}`);
  }

  // 5. Atomic swap (never corrupts a valid previous model)
  fs.renameSync(partPath, finalPath);
  fs.writeFileSync(metaPath, actualSha + '\n', 'utf8');
  return { modelPath: finalPath, sha256: actualSha, reusedExisting: false };
}
