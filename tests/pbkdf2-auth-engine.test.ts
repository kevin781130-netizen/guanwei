// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { randomBytes, scryptSync } from 'node:crypto';
import worker from '../server/src/worker/index';
import type { WorkerEnv } from '../server/src/worker/http';
import type { D1Binding, D1Statement } from '../server/src/services/persistence/d1';
import type { SqlValue } from '../server/src/services/persistence/contract';
import {
  PBKDF2_DEFAULT_ITERATIONS,
  PBKDF2_MIN_ITERATIONS,
  PBKDF2_MAX_ITERATIONS,
  MAX_PASSWORD_LENGTH,
  hashPassword,
  verifyPassword,
  parsePbkdf2Hash,
  derivePbkdf2Bytes,
  legacyDjb2Hash,
} from '../server/src/services/passwordEngine';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

async function withWorkerFixture(
  fn: (
    call: (path: string, method?: string, body?: unknown, token?: string, origin?: string) => Promise<Response>,
    env: WorkerEnv,
    db: any,
  ) => Promise<void>,
) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    for (const name of ['0001_initial_schema.sql', '0002_ritual_revision.sql']) {
      db.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
    }
    type FakeStatement = D1Statement & { sql: string; params: SqlValue[] };
    function make(sql: string, params: SqlValue[] = []): FakeStatement {
      return {
        sql,
        params,
        bind(...values) { return make(sql, values); },
        async all() { return { success: true, results: db.prepare(sql).all(...params), meta: {} }; },
        async run() { return { success: true, results: [], meta: { changes: Number(db.prepare(sql).run(...params).changes) } }; },
      };
    }
    const binding: D1Binding = {
      prepare: sql => make(sql),
      async batch(statements) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const results = statements.map(s => {
            const x = s as FakeStatement;
            if (/^SELECT\b/i.test(x.sql)) return { success: true, results: db.prepare(x.sql).all(...x.params), meta: {} };
            return { success: true, results: [], meta: { changes: Number(db.prepare(x.sql).run(...x.params).changes) } };
          });
          db.exec('COMMIT');
          return results;
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      },
    };
    const rate = { async limit() { return { success: true }; } };
    const env: WorkerEnv = {
      DB: binding,
      API_LIMIT: rate,
      AUTH_LIMIT: rate,
      AI_LIMIT: rate,
      GUANWEI_DEMO_GUEST: 'true',
      GUANWEI_ENABLE_AI: 'false',
      GUANWEI_ALLOWED_ORIGINS: 'https://test.example',
    };
    const call = (path: string, method = 'GET', body?: unknown, token?: string, origin = 'https://test.example') =>
      worker.fetch(
        new Request('https://api.example' + path, {
          method,
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            ...(token ? { 'X-Guanwei-Token': token } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        env,
      );
    await fn(call, env, db);
  } finally {
    db.close();
  }
}

describe('Web Crypto PBKDF2 Password Engine (Unit Security Matrix)', () => {
  it('1 & 2. accepts correct password (ASCII + UTF-8) and rejects wrong password', async () => {
    const pw = '觀微Guanwei-2026!🔐';
    const hashed = await hashPassword(pw);
    expect(hashed).toMatch(/^pbkdf2-sha256\$600000\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    const okRes = await verifyPassword(pw, hashed);
    expect(okRes).toEqual({ ok: true, needsUpgrade: false, scheme: 'pbkdf2-sha256' });
    const badRes = await verifyPassword(pw + 'x', hashed);
    expect(badRes).toEqual({ ok: false, needsUpgrade: false, scheme: 'pbkdf2-sha256' });
  });

  it('3. generates unique random salts for identical passwords', async () => {
    const h1 = await hashPassword('SamePassword2026!');
    const h2 = await hashPassword('SamePassword2026!');
    expect(h1).not.toBe(h2);
    expect(h1.split('$')[2]).not.toBe(h2.split('$')[2]);
  });

  it('4. rejects malformed hash formats', async () => {
    const malformed = [
      '',
      'pbkdf2-sha256',
      'pbkdf2-sha256$600000$short$00',
      'pbkdf2-sha256$600000$' + 'a'.repeat(32) + '$' + 'b'.repeat(62), // wrong key len
      'pbkdf2-sha256$600000$' + 'A'.repeat(32) + '$' + 'b'.repeat(64), // uppercase hex rejected
      'pbkdf2-sha256$600000$' + 'a'.repeat(31) + '$' + 'b'.repeat(64), // odd hex len
      'pbkdf2-sha256$600000$' + 'g'.repeat(32) + '$' + 'b'.repeat(64), // non-hex
      'pbkdf2-sha256$600000$' + 'a'.repeat(32) + '$' + 'b'.repeat(64) + '$extra',
    ];
    for (const h of malformed) {
      expect(parsePbkdf2Hash(h)).toBeNull();
      const r = await verifyPassword('ValidPass123!', h);
      expect(r.ok).toBe(false);
    }
  });

  it('5. rejects out-of-bounds or invalid iterations', async () => {
    const saltHex = '01'.repeat(16);
    const keyHex = 'ab'.repeat(32);
    const badIters = [
      '0',
      '1000',
      String(PBKDF2_MIN_ITERATIONS - 1),
      String(PBKDF2_MAX_ITERATIONS + 1),
      '0600000',
      '-600000',
      'NaN',
    ];
    for (const iter of badIters) {
      const h = `pbkdf2-sha256$${iter}$${saltHex}$${keyHex}`;
      expect(parsePbkdf2Hash(h)).toBeNull();
      expect((await verifyPassword('ValidPass123!', h)).ok).toBe(false);
    }
    await expect(derivePbkdf2Bytes('ValidPass123!', new Uint8Array(16), PBKDF2_MIN_ITERATIONS - 1)).rejects.toThrow('INVALID_PBKDF2_ITERATIONS');
    await expect(derivePbkdf2Bytes('ValidPass123!', new Uint8Array(16), PBKDF2_MAX_ITERATIONS + 1)).rejects.toThrow('INVALID_PBKDF2_ITERATIONS');
  });

  it('6. rejects unsupported algorithms', async () => {
    const saltHex = '01'.repeat(16);
    const keyHex = 'ab'.repeat(32);
    const unsupported = [
      `pbkdf2-sha1$600000$${saltHex}$${keyHex}`,
      `pbkdf2-sha512$600000$${saltHex}$${keyHex}`,
      `sha256$${saltHex}$${keyHex}`,
      `argon2id$v=19$m=65536,t=3,p=1$${saltHex}$${keyHex}`,
      '$2b$10$abcdefghijklmnopqrstuvwxyz0123456789012345678901234',
    ];
    for (const h of unsupported) {
      expect((await verifyPassword('ValidPass123!', h)).ok).toBe(false);
    }
  });

  it('7 & 8. deterministic Web Crypto test vector matches Node & Worker spec', async () => {
    const salt = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    const derived = await derivePbkdf2Bytes('GuanweiVector-2026!', salt, PBKDF2_DEFAULT_ITERATIONS);
    const hex = Buffer.from(derived).toString('hex');
    expect(hex).toHaveLength(64);
    const formatted = `pbkdf2-sha256$${PBKDF2_DEFAULT_ITERATIONS}$${Buffer.from(salt).toString('hex')}$${hex}`;
    expect((await verifyPassword('GuanweiVector-2026!', formatted)).ok).toBe(true);
    // Cross-check against Node's native crypto.pbkdf2Sync to guarantee RFC 2898 / Web Crypto parity
    const { pbkdf2Sync } = await import('node:crypto');
    const nodeHex = pbkdf2Sync(Buffer.from('GuanweiVector-2026!', 'utf8'), salt, PBKDF2_DEFAULT_ITERATIONS, 32, 'sha256').toString('hex');
    expect(hex).toBe(nodeHex);
  });

  it('17. rejects overly long passwords (> 256 chars)', async () => {
    const tooLong = 'A'.repeat(MAX_PASSWORD_LENGTH + 1);
    await expect(hashPassword(tooLong)).rejects.toThrow('BAD_PASSWORD_LENGTH');
    const validHash = await hashPassword('ValidPass2026!');
    const res = await verifyPassword(tooLong, validHash);
    expect(res.ok).toBe(false);
  });
});

describe('Worker Auth Integration with PBKDF2 + Legacy Compatibility', () => {
  it('9, 10, 14, 16, 17, 18. register/login/token rotation/isolation/unknown user/overlong password/rate limit', () =>
    withWorkerFixture(async (call, env, db) => {
      const pw = 'MemberPBKDF2-2026!';
      // 9. Register stores PBKDF2 hash
      const regA = await call('/api/users/register', 'POST', { username: 'memberA', password: pw });
      expect(regA.status).toBe(200);
      const dataA = (await regA.json()) as any;
      const storedA = db.prepare('SELECT pass_hash, token_expires FROM users WHERE username=?').get('memberA') as any;
      expect(storedA.pass_hash).toMatch(/^pbkdf2-sha256\$600000\$/);
      // 30-day token policy preserved
      expect(storedA.token_expires - Date.now()).toBeGreaterThan(29 * 24 * 3600 * 1000);

      // 10. Login rotates token & invalidates old token
      const loginA = await call('/api/users/login', 'POST', { username: 'memberA', password: pw });
      expect(loginA.status).toBe(200);
      const loginDataA = (await loginA.json()) as any;
      expect(loginDataA.token).not.toBe(dataA.token);
      expect((await call('/api/users/memberA/profile', 'GET', undefined, dataA.token)).status).toBe(401);
      expect((await call('/api/users/memberA/profile', 'GET', undefined, loginDataA.token)).status).toBe(200);

      // 14. Cross-member isolation
      const regB = await call('/api/users/register', 'POST', { username: 'memberB', password: 'MemberBPass-2026!' });
      const dataB = (await regB.json()) as any;
      expect((await call('/api/users/memberA/profile', 'GET', undefined, dataB.token)).status).toBe(401);

      // 16. Unknown account returns identical 401 BAD_CREDENTIALS as wrong password
      const badPw = await call('/api/users/login', 'POST', { username: 'memberA', password: 'WrongPassword1!' });
      const unknownUser = await call('/api/users/login', 'POST', { username: 'no_such_member', password: 'WrongPassword1!' });
      expect(badPw.status).toBe(401);
      expect(unknownUser.status).toBe(401);
      expect(await badPw.json()).toEqual(await unknownUser.json());

      // 17. Overlong password rejected at HTTP boundary
      const overlong = await call('/api/users/register', 'POST', { username: 'memberC', password: 'P'.repeat(257) });
      expect(overlong.status).toBe(400);

      // 18. AUTH_LIMIT still enforced
      env.AUTH_LIMIT = { async limit() { return { success: false }; } };
      const limited = await call('/api/users/login', 'POST', { username: 'memberA', password: pw });
      expect(limited.status).toBe(429);
    }),
  );

  it('11. legacy scrypt member logs in and atomically upgrades to PBKDF2', () =>
    withWorkerFixture(async (call, _env, db) => {
      const pw = 'LegacyScrypt-2026!';
      const salt = randomBytes(16);
      const key = scryptSync(pw, salt, 64);
      const scryptHash = `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
      db.prepare('INSERT INTO users(username,pass_hash,created_at,profile_json,samples_json,records_json) VALUES(?,?,?,?,?,?)')
        .run('scrypt_user', scryptHash, Date.now(), '{}', '[]', '[]');

      const login1 = await call('/api/users/login', 'POST', { username: 'scrypt_user', password: pw });
      expect(login1.status).toBe(200);
      const after = db.prepare('SELECT pass_hash FROM users WHERE username=?').get('scrypt_user') as any;
      expect(after.pass_hash).toMatch(/^pbkdf2-sha256\$600000\$/);

      // Subsequent login uses upgraded PBKDF2 hash
      const login2 = await call('/api/users/login', 'POST', { username: 'scrypt_user', password: pw });
      expect(login2.status).toBe(200);
    }),
  );

  it('12. legacy djb2 member logs in and atomically upgrades to PBKDF2', () =>
    withWorkerFixture(async (call, _env, db) => {
      const pw = 'LegacyDjb2-2026!';
      const djb2 = legacyDjb2Hash(pw);
      db.prepare('INSERT INTO users(username,pass_hash,created_at,profile_json,samples_json,records_json) VALUES(?,?,?,?,?,?)')
        .run('djb2_user', djb2, Date.now(), '{}', '[]', '[]');

      const login1 = await call('/api/users/login', 'POST', { username: 'djb2_user', password: pw });
      expect(login1.status).toBe(200);
      const after = db.prepare('SELECT pass_hash FROM users WHERE username=?').get('djb2_user') as any;
      expect(after.pass_hash).toMatch(/^pbkdf2-sha256\$600000\$/);
    }),
  );

  it('13. demo guest sessions remain unaffected', () =>
    withWorkerFixture(async (call) => {
      const g = await call('/api/users/demo-guest', 'POST', {});
      expect(g.status).toBe(200);
      const body = (await g.json()) as any;
      expect(body.user.username).toMatch(/^demo_guest_/);
      expect(body.token).toBeTruthy();
    }),
  );

  it('15. concurrent login upgrade CAS prevents stale hash from overwriting newer hash', () =>
    withWorkerFixture(async (call, _env, db) => {
      const pw = 'ConcurrentUpgrade-2026!';
      const djb2 = legacyDjb2Hash(pw);
      db.prepare('INSERT INTO users(username,pass_hash,created_at,profile_json,samples_json,records_json) VALUES(?,?,?,?,?,?)')
        .run('race_user', djb2, Date.now(), '{}', '[]', '[]');

      const [r1, r2] = await Promise.all([
        call('/api/users/login', 'POST', { username: 'race_user', password: pw }),
        call('/api/users/login', 'POST', { username: 'race_user', password: pw }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([200, 409]);
      const finalHash = (db.prepare('SELECT pass_hash FROM users WHERE username=?').get('race_user') as any).pass_hash;
      expect(finalHash).toMatch(/^pbkdf2-sha256\$600000\$/);
      // Winner token works
      const winner = r1.status === 200 ? await r1.json() as any : await r2.json() as any;
      expect((await call('/api/users/race_user/profile', 'GET', undefined, winner.token)).status).toBe(200);
    }),
  );
});
