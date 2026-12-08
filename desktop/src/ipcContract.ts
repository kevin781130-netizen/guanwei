export const ALLOWED_IPC_CHANNELS = [
  'guanwei:get-status',
  'guanwei:retry-init',
  'guanwei:continue-offline',
  'guanwei:get-licenses',
] as const;

export type AllowedIpcChannel = (typeof ALLOWED_IPC_CHANNELS)[number];

export interface DesktopInitStatus {
  phase: 'detecting' | 'downloading' | 'verifying' | 'starting-ai' | 'starting-server' | 'ready' | 'offline-ready' | 'error';
  message: string;
  progressPercent: number;
  aiAvailable: boolean;
  error?: string;
}

/**
 * Validate IPC sender URL: only allow the bundled local splash file:// URL or our own loopback server origin.
 */
export function isTrustedIpcSender(senderUrl: string, allowedLoopbackPort: number | null): boolean {
  if (!senderUrl) return false;
  try {
    const parsed = new URL(senderUrl);
    if (parsed.protocol === 'file:' && parsed.pathname.endsWith('/splash.html')) {
      return true;
    }
    if (allowedLoopbackPort && parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && Number(parsed.port) === allowedLoopbackPort) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isAllowedIpcChannel(channel: string): channel is AllowedIpcChannel {
  return (ALLOWED_IPC_CHANNELS as readonly string[]).includes(channel);
}
