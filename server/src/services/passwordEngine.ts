// Cross-runtime password hashing & verification engine (Node.js 24 + Cloudflare Workers).
// Primary scheme: Web Crypto PBKDF2-HMAC-SHA256 (600,000 iterations, 16-byte random salt, 256-bit key).
// Legacy compatibility: retains scrypt and legacy djb2 verification, flagging successful logins for
// CAS-guarded upgrade to PBKDF2. Never logs plaintext passwords or full password hashes.
import { scrypt } from 'node:crypto';

export const PBKDF2_SCHEME = 'pbkdf2-sha256';
export const PBKDF2_DEFAULT_ITERATIONS = 600_000;
export const PBKDF2_MIN_ITERATIONS = 600_000;
export const PBKDF2_MAX_ITERATIONS = 2_000_000;
export const PBKDF2_SALT_BYTES = 16;
export const PBKDF2_KEY_BITS = 256;
export const PBKDF2_KEY_BYTES = PBKDF2_KEY_BITS / 8;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 256;

const PBKDF2_RE = /^pbkdf2-sha256\$([1-9]\d{5,6})\$([a-f0-9]{32,128})\$([a-f0-9]{64})$/;
const SCRYPT_RE = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
const LEGACY_DJB2_RE = /^h[0-9a-f]{1,8}$/;
const DUMMY_SALT = new Uint8Array(PBKDF2_SALT_BYTES);
const textEncoder = new TextEncoder();

export type PasswordScheme = 'pbkdf2-sha256' | 'scrypt' | 'legacy-djb2' | 'unknown';

export interface ParsedPbkdf2Hash {
  scheme: typeof PBKDF2_SCHEME;
  iterations: number;
  salt: Uint8Array;
  derivedKey: Uint8Array;
}

export interface PasswordVerifyResult {
  ok: boolean;
  needsUpgrade: boolean;
  scheme: PasswordScheme;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[a-f0-9]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Constant-time equality over Uint8Array (pure JS, no Node Buffer required). */
export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function getWebCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
    throw new Error('WEB_CRYPTO_UNAVAILABLE');
  }
  return c;
}

/** Pure Web Crypto PBKDF2-HMAC-SHA256 derivation (identical across Node.js 24 and Cloudflare Workers). */
export async function derivePbkdf2Bytes(
  password: string,
  salt: Uint8Array,
  iterations: number = PBKDF2_DEFAULT_ITERATIONS,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(iterations) || iterations < PBKDF2_MIN_ITERATIONS || iterations > PBKDF2_MAX_ITERATIONS) {
    throw new Error('INVALID_PBKDF2_ITERATIONS');
  }
  if (!(salt instanceof Uint8Array) || salt.byteLength < PBKDF2_SALT_BYTES || salt.byteLength > 64) {
    throw new Error('INVALID_PBKDF2_SALT');
  }
  const webCrypto = getWebCrypto();
  const keyMaterial = await webCrypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  // Copy into a clean ArrayBuffer-backed view for strict Web Crypto BufferSource compatibility.
  const saltBuf = new Uint8Array(salt.byteLength);
  saltBuf.set(salt);
  const bits = await webCrypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBuf, iterations, hash: 'SHA-256' },
    keyMaterial,
    PBKDF2_KEY_BITS,
  );
  return new Uint8Array(bits);
}

export function parsePbkdf2Hash(stored: string): ParsedPbkdf2Hash | null {
  if (typeof stored !== 'string') return null;
  const m = PBKDF2_RE.exec(stored);
  if (!m) return null;
  const iterations = Number(m[1]);
  if (!Number.isSafeInteger(iterations) || iterations < PBKDF2_MIN_ITERATIONS || iterations > PBKDF2_MAX_ITERATIONS) {
    return null;
  }
  const salt = hexToBytes(m[2]);
  const derivedKey = hexToBytes(m[3]);
  if (!salt || salt.byteLength < PBKDF2_SALT_BYTES || salt.byteLength > 64) return null;
  if (!derivedKey || derivedKey.byteLength !== PBKDF2_KEY_BYTES) return null;
  return { scheme: PBKDF2_SCHEME, iterations, salt, derivedKey };
}

export function isPbkdf2Hash(stored: string): boolean {
  return parsePbkdf2Hash(stored) !== null;
}

/** Generate a new versioned PBKDF2-HMAC-SHA256 hash using CSPRNG salt and fixed 600,000 iterations. */
export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error('BAD_PASSWORD_LENGTH');
  }
  const webCrypto = getWebCrypto();
  const salt = new Uint8Array(PBKDF2_SALT_BYTES);
  webCrypto.getRandomValues(salt);
  const derived = await derivePbkdf2Bytes(password, salt, PBKDF2_DEFAULT_ITERATIONS);
  return `${PBKDF2_SCHEME}$${PBKDF2_DEFAULT_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

/** Legacy djb2 hash verifier (historical compatibility only; never used to create new hashes). */
export function legacyDjb2Hash(password: string): string {
  let h = 5381;
  const value = 'guanwei::' + password;
  for (let i = 0; i < value.length; i++) {
    h = ((h << 5) + h + value.charCodeAt(i)) >>> 0;
  }
  return 'h' + h.toString(16);
}

function deriveLegacyScrypt(password: string, salt: Uint8Array, keylen = 64): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(new Uint8Array(derivedKey.buffer, derivedKey.byteOffset, derivedKey.byteLength));
    });
  });
}

/**
 * Verify password against stored hash (PBKDF2 / legacy scrypt / legacy djb2).
 * When stored is empty, unknown, or malformed, executes an equivalent dummy PBKDF2 derivation
 * to reduce timing-based account enumeration.
 */
export async function verifyPassword(password: string, stored: string): Promise<PasswordVerifyResult> {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, needsUpgrade: false, scheme: 'unknown' };
  }

  // 1. Primary scheme: PBKDF2-HMAC-SHA256
  if (typeof stored === 'string' && stored.startsWith(`${PBKDF2_SCHEME}$`)) {
    const parsed = parsePbkdf2Hash(stored);
    if (!parsed) {
      await derivePbkdf2Bytes(password, DUMMY_SALT, PBKDF2_DEFAULT_ITERATIONS);
      return { ok: false, needsUpgrade: false, scheme: 'unknown' };
    }
    const derived = await derivePbkdf2Bytes(password, parsed.salt, parsed.iterations);
    const ok = constantTimeEqualBytes(derived, parsed.derivedKey);
    return { ok, needsUpgrade: false, scheme: PBKDF2_SCHEME };
  }

  // 2. Legacy scrypt scheme (verified and marked for CAS upgrade to PBKDF2)
  if (typeof stored === 'string' && stored.startsWith('scrypt$')) {
    const m = SCRYPT_RE.exec(stored);
    if (!m) {
      await derivePbkdf2Bytes(password, DUMMY_SALT, PBKDF2_DEFAULT_ITERATIONS);
      return { ok: false, needsUpgrade: false, scheme: 'unknown' };
    }
    const salt = hexToBytes(m[1]);
    const expected = hexToBytes(m[2]);
    if (!salt || !expected) {
      await derivePbkdf2Bytes(password, DUMMY_SALT, PBKDF2_DEFAULT_ITERATIONS);
      return { ok: false, needsUpgrade: false, scheme: 'unknown' };
    }
    const derived = await deriveLegacyScrypt(password, salt, expected.byteLength);
    const ok = constantTimeEqualBytes(derived, expected);
    return { ok, needsUpgrade: ok, scheme: 'scrypt' };
  }

  // 3. Legacy djb2 scheme (verified and marked for CAS upgrade to PBKDF2)
  if (typeof stored === 'string' && LEGACY_DJB2_RE.test(stored)) {
    const candidate = textEncoder.encode(legacyDjb2Hash(password));
    const expected = textEncoder.encode(stored);
    const ok = constantTimeEqualBytes(candidate, expected);
    return { ok, needsUpgrade: ok, scheme: 'legacy-djb2' };
  }

  // 4. Missing account / empty / unsupported hash format: run dummy PBKDF2 to equalize timing.
  await derivePbkdf2Bytes(password, DUMMY_SALT, PBKDF2_DEFAULT_ITERATIONS);
  return { ok: false, needsUpgrade: false, scheme: 'unknown' };
}
