import type { AsyncSqlAdapter, SqlRow, SqlValue } from './contract.js';

export interface Sample { id: string; name: string; profile: Record<string, unknown> }
export interface UserRow {
  username: string; passHash: string; createdAt: number;
  profile: Record<string, unknown>; samples: Sample[]; records: Record<string, unknown>[];
  token?: string; tokenExpires?: number;
}
export interface NewUser {
  username: string; passHash?: string; profile?: Record<string, unknown>;
  token?: string; tokenExpires?: number;
}
type Credentials = { passHash: string; token: string | null };
type JsonColumn = 'profile_json' | 'samples_json';
const COLS = 'username, pass_hash, created_at, profile_json, samples_json, records_json, token, token_expires';
const GUEST_PREFIX = 'demo_guest_';
const MAX_CONFLICT_ATTEMPTS = 5;
function guest(name: string) { return name.startsWith(GUEST_PREFIX); }
function objectJson(raw: unknown): Record<string, unknown> {
  const v: unknown = JSON.parse(String(raw));
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('INVALID_PROFILE_JSON');
  return v as Record<string, unknown>;
}
function arrayJson<T>(raw: unknown): T[] {
  const v: unknown = JSON.parse(String(raw));
  if (!Array.isArray(v)) throw Error('INVALID_ARRAY_JSON');
  return v as T[];
}
function toUser(row: SqlRow): UserRow {
  return { username: String(row.username), passHash: String(row.pass_hash), createdAt: Number(row.created_at),
    profile: objectJson(row.profile_json), samples: arrayJson<Sample>(row.samples_json),
    records: arrayJson<Record<string, unknown>>(row.records_json),
    token: row.token == null ? undefined : String(row.token),
    tokenExpires: row.token_expires == null ? undefined : Number(row.token_expires) };
}
export interface UserRepository {
  getUser(username: string): Promise<UserRow | null>;
  userCount(): Promise<number>;
  getUserByToken(token: string): Promise<UserRow | null>;
  createUserIfAbsent(user: NewUser): Promise<boolean>;
  upgradePlaceholder(username: string, expectedClaimToken: string, passHash: string, token: string, tokenExpires: number, patch?: Record<string, unknown>): Promise<boolean>;
  rotateToken(username: string, expected: Credentials, token: string, tokenExpires: number, upgradedPassHash?: string): Promise<boolean>;
  setPassHash(username: string, expected: Credentials, passHash: string): Promise<boolean>;
  mergeProfile(username: string, patch: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  addSample(username: string, sample: Sample): Promise<Sample[] | null>;
  removeSample(username: string, id: string): Promise<Sample[] | null>;
  setRecords(username: string, records: Record<string, unknown>[]): Promise<number | null>;
  cleanupExpiredDemoGuests(prefix: string, now?: number): Promise<number>;
}
// Request-scoped dependency. All callers must authenticate and authorize the owner before writes.
// Credential transitions additionally compare the credentials observed during authentication.
export function createUserRepository(db: AsyncSqlAdapter): UserRepository {
  const read = async (sql: string, ...params: SqlValue[]) => (await db.execute({ sql, params, mode: 'rows' })).rows;
  const write = async (sql: string, ...params: SqlValue[]) => (await db.execute({ sql, params, mode: 'write' })).changes === 1;
  async function getRaw(username: string) {
    return (await read('SELECT ' + COLS + ' FROM users WHERE username=?', username))[0];
  }
  async function updateJson<T>(username: string, col: JsonColumn, transform: (raw: unknown) => T): Promise<T | null> {
    for (let i = 0; i < MAX_CONFLICT_ATTEMPTS; i++) {
      const row = (await read('SELECT ' + col + ' FROM users WHERE username=?', username))[0];
      if (!row) return null;
      const old = String(row[col]);
      const next = transform(old);
      if (await write('UPDATE users SET ' + col + '=? WHERE username=? AND ' + col + '=?', JSON.stringify(next), username, old)) return next;
    }
    throw Error('USER_WRITE_CONFLICT');
  }
  return {
    async getUser(username) {
      if (!username) return null;
      const row = await getRaw(username);
      return row ? toUser(row) : null;
    },
    async userCount() { return Number((await read('SELECT COUNT(*) AS c FROM users'))[0].c); },
    async getUserByToken(token) {
      if (!token) return null;
      // Reject ambiguous duplicate tokens rather than authenticating an arbitrary account.
      const rows = await read('SELECT ' + COLS + ' FROM users WHERE token=? LIMIT 2', token);
      return rows.length === 1 && rows[0].token === token ? toUser(rows[0]) : null;
    },
    async createUserIfAbsent(u) {
      if (!u.username || u.username === 'dev_guest') return false;
      if (guest(u.username) && (u.passHash || !u.token || !Number.isSafeInteger(u.tokenExpires) || u.tokenExpires! <= Date.now())) return false;
      return write('INSERT INTO users (username,pass_hash,created_at,profile_json,samples_json,records_json,token,token_expires) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(username) DO NOTHING',
        u.username, u.passHash ?? '', Date.now(), JSON.stringify(u.profile ?? {}), '[]', '[]', u.token ?? null, u.tokenExpires ?? null);
    },
    async upgradePlaceholder(username, expectedClaimToken, passHash, token, tokenExpires, patch) {
      if (!expectedClaimToken || !passHash || !token || guest(username) || username === 'dev_guest') return false;
      for (let i = 0; i < MAX_CONFLICT_ATTEMPTS; i++) {
        const row = await getRaw(username);
        if (!row || row.pass_hash !== '' || row.token !== expectedClaimToken) return false;
        const old = String(row.profile_json);
        const merged = patch ? JSON.stringify({ ...objectJson(old), ...patch }) : old;
        if (await write("UPDATE users SET pass_hash=?,token=?,token_expires=?,profile_json=? WHERE username=? AND pass_hash='' AND token=? AND profile_json=?",
          passHash, token, tokenExpires, merged, username, expectedClaimToken, old)) return true;
      }
      throw Error('USER_WRITE_CONFLICT');
    },
    async rotateToken(username, expected, token, expiry, upgradedPassHash) {
      if (!expected.passHash || !token || guest(username) || username === 'dev_guest' || upgradedPassHash === '') return false;
      return write('UPDATE users SET token=?,token_expires=?,pass_hash=? WHERE username=? AND pass_hash=? AND token IS ?',
        token, expiry, upgradedPassHash ?? expected.passHash, username, expected.passHash, expected.token);
    },
    async setPassHash(username, expected, passHash) {
      if (!expected.passHash || !passHash || guest(username) || username === 'dev_guest') return false;
      return write('UPDATE users SET pass_hash=? WHERE username=? AND pass_hash=? AND token IS ?',
        passHash, username, expected.passHash, expected.token);
    },
    mergeProfile(username, patch) { return updateJson(username, 'profile_json', raw => ({ ...objectJson(raw), ...patch })); },
    addSample(username, sample) { return updateJson(username, 'samples_json', raw => [...arrayJson<Sample>(raw), sample]); },
    removeSample(username, id) { return updateJson(username, 'samples_json', raw => arrayJson<Sample>(raw).filter(s => s.id !== id)); },
    async setRecords(username, records) {
      return await write('UPDATE users SET records_json=? WHERE username=?', JSON.stringify(records), username) ? records.length : null;
    },
    async cleanupExpiredDemoGuests(prefix, now = Date.now()) {
      // Exact prefix, not LIKE (underscores are wildcards). Fixed, bounded cohort
      // stays stable across statements in one atomic batch until the final users DELETE.
      if (prefix !== GUEST_PREFIX || !Number.isSafeInteger(now)) return 0;
      const cohort = "SELECT username FROM users WHERE substr(username,1,?)=? AND pass_hash='' AND token_expires IS NOT NULL AND token_expires<? ORDER BY username LIMIT 100";
      const params = [prefix.length, prefix, now];
      const statements = [
        'DELETE FROM ai_fail_logs WHERE divine_id IN (SELECT id FROM divinations WHERE username IN (' + cohort + '))',
        'DELETE FROM ritual_runs WHERE username IN (' + cohort + ')',
        'DELETE FROM divinations WHERE username IN (' + cohort + ')',
        'DELETE FROM users WHERE username IN (' + cohort + ')',
      ];
      const result = await db.batch(statements.map(sql => ({ sql, params, mode: 'write' as const })));
      return result[3].changes ?? 0;
    },
  };
}
