import type { AsyncSqlAdapter, SqlCommand, SqlRow, SqlValue } from './contract.js';

export interface DivineRecord {
  id: string; username: string; artId: string; kind: string; question?: string;
  profile?: unknown; params?: unknown; resultRaw: unknown; display: unknown;
  report?: unknown | null; reportQuality?: string | null; status: string; createdAt: number;
}
export interface CreateDivinationArgs {
  username: string; artId: string; kind: 'mingpan' | 'zhanwen'; question?: string;
  profileId?: string; profile?: unknown; params?: unknown; resultRaw: unknown; display?: unknown;
}
export interface DivinationRepository {
  createDivination(args: CreateDivinationArgs): Promise<DivineRecord>;
  getDivination(username: string, id: string): Promise<DivineRecord | null>;
  attachReport(username: string, id: string, report: unknown, quality?: 'ok' | 'poor'): Promise<boolean>;
  markAiFailed(username: string, id: string, artId: string, kind: string, reason: string): Promise<boolean>;
  listDivinations(username: string, page?: number, pageSize?: number, profileId?: string): Promise<{ list: { divineId: string; artId: string; question: string | null; createdAt: number; hasReport: boolean; status: string; profileId: string }[]; total: number }>;
  deleteDivination(id: string, username: string): Promise<boolean>;
}
function json(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (typeof encoded !== 'string') throw Error('INVALID_DIVINATION_JSON');
  return encoded;
}
const nullableJson = (raw: unknown) => raw == null ? null : JSON.parse(String(raw));
function toRecord(r: SqlRow): DivineRecord {
  return { id: String(r.id), username: String(r.username), artId: String(r.art_id), kind: String(r.kind),
    question: r.question ? String(r.question) : undefined, profile: nullableJson(r.profile_json) ?? undefined,
    params: nullableJson(r.params_json) ?? undefined, resultRaw: JSON.parse(String(r.result_raw_json)),
    display: JSON.parse(String(r.display_json)), report: nullableJson(r.report_json),
    reportQuality: r.report_quality ? String(r.report_quality) : null, status: String(r.status), createdAt: Number(r.created_at) };
}
const rows = (sql: string, ...params: SqlValue[]): SqlCommand => ({ sql, params, mode: 'rows' });
const write = (sql: string, ...params: SqlValue[]): SqlCommand => ({ sql, params, mode: 'write' });
// No runtime import of local SQLite. All persisted reads and report mutations are owner-scoped.
export function createDivinationRepository(db: AsyncSqlAdapter, uuid: () => string = () => crypto.randomUUID()): DivinationRepository {
  return {
    async createDivination(args) {
      const now = Date.now(), id = 'd_' + now + '_' + uuid();
      const display = args.display !== undefined ? args.display : args.resultRaw;
      const res = await db.execute(write(
        "INSERT INTO divinations (id,username,art_id,kind,question,profile_id,profile_json,params_json,result_raw_json,display_json,status,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,?,?,'divined',?,? WHERE EXISTS (SELECT 1 FROM users WHERE username=?)",
        id, args.username, args.artId, args.kind, args.question || null, args.profileId || 'main',
        args.profile ? json(args.profile) : null, args.params ? json(args.params) : null, json(args.resultRaw), json(display), now, now, args.username));
      if (res.changes !== 1) throw Error('DIVINATION_OWNER_NOT_FOUND');
      return { id, username: args.username, artId: args.artId, kind: args.kind, question: args.question,
        profile: args.profile, params: args.params, resultRaw: args.resultRaw, display, report: null,
        reportQuality: null, status: 'divined', createdAt: now };
    },
    async getDivination(username, id) {
      const r = (await db.execute(rows('SELECT * FROM divinations WHERE id=? AND username=?', id, username))).rows[0];
      return r ? toRecord(r) : null;
    },
    async attachReport(username, id, report, quality = 'ok') {
      return (await db.execute(write("UPDATE divinations SET report_json=?,report_quality=?,status='ai_done',updated_at=? WHERE id=? AND username=?",
        json(report), quality, Date.now(), id, username))).changes === 1;
    },
    async markAiFailed(username, id, artId, kind, reason) {
      // No provider raw output is persisted by the cloud repository. Both writes
      // independently enforce ownership and run atomically; unknown IDs write nothing.
      const now = Date.now();
      const result = await db.batch([
        write("INSERT INTO ai_fail_logs (art_id,kind,divine_id,raw_output,fail_reason,created_at) SELECT art_id,kind,id,NULL,?,? FROM divinations WHERE id=? AND username=? AND art_id=? AND kind=?",
          reason, now, id, username, artId, kind),
        write("UPDATE divinations SET status='ai_poor',report_quality='poor',updated_at=? WHERE id=? AND username=? AND art_id=? AND kind=?",
          now, id, username, artId, kind),
      ]);
      return result[1].changes === 1;
    },
    async listDivinations(username, page = 1, pageSize = 20, profileId) {
      if (!Number.isSafeInteger(page) || !Number.isSafeInteger(pageSize)) throw Error('INVALID_PAGE');
      const p = Math.max(1, page), size = Math.min(50, Math.max(1, pageSize));
      const offset = (p - 1) * size;
      if (!Number.isSafeInteger(offset)) throw Error('INVALID_PAGE');
      const where = profileId ? 'WHERE username=? AND profile_id=?' : 'WHERE username=?';
      const params = profileId ? [username, profileId] : [username];
      const [count, result] = await db.batch([
        rows('SELECT COUNT(*) AS c FROM divinations ' + where, ...params),
        rows('SELECT id,art_id,question,created_at,report_json IS NOT NULL AS has_report,status,profile_id FROM divinations ' + where + ' ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?', ...params, size, offset),
      ]);
      return { total: Number(count.rows[0].c), list: result.rows.map(r => ({
        divineId: String(r.id), artId: String(r.art_id), question: r.question ? String(r.question) : null,
        createdAt: Number(r.created_at), hasReport: Boolean(r.has_report), status: String(r.status), profileId: String(r.profile_id || 'main'),
      })) };
    },
    async deleteDivination(id, username) {
      const result = await db.batch([
        write('DELETE FROM ai_fail_logs WHERE divine_id IN (SELECT id FROM divinations WHERE id=? AND username=?)', id, username),
        write('DELETE FROM divinations WHERE id=? AND username=?', id, username),
      ]);
      return result[1].changes === 1;
    },
  };
}
