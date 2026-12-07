// ORACLE TEMPLE: 同一 SQLite 库、原子认领、一次起占；未确认的 running 绝不自动重试。
import { randomUUID } from 'node:crypto';
import { getDb, withTx } from './db.js';
import type { RitualPlan, RitualStage } from '../../../shared/core/engine/ritualPlanner.js';
import { prepareStages, calculateStageSnapshot, type PreparedRitualInputs, type RitualCalculator } from './ritualOrchestrator.js';

export type StageStatus = 'pending' | 'running' | 'completed' | 'failed';
export type RitualStatus = StageStatus | 'no_stages';
export interface StoredStage {
  stage: RitualStage;
  inputs: Record<string, unknown>;
  status: StageStatus;
  resultRaw: unknown | null;
  failureCode: string | null;
}
export interface StoredRitual {
  id: string;
  profileId: string;
  ritualAt: string;
  plan: RitualPlan;
  status: RitualStatus;
  stages: StoredStage[];
}
export interface CreateRitualArgs {
  username: string; // 必须来自已鉴权服务端上下文
  requestId: string; // 同一次用户操作的幂等键
  profileId: string;
  plan: RitualPlan;
  inputs: PreparedRitualInputs;
  ritualAt: Date;
}
interface RunRow { id: string; profile_id: string; ritual_at: string; plan_json: string }
interface StageRow {
  stage_json: string; inputs_json: string; status: StageStatus;
  result_json: string | null; failure_code: string | null;
}
export interface StageClaim {
  ritualId: string;
  stage: RitualStage;
  inputs: Record<string, unknown>;
  token: string; // 仅供内部执行器，不放入 HTTP 响应
}

function readOwned(username: string, id: string): StoredRitual | null {
  const d = getDb();
  const run = d.prepare('SELECT id, profile_id, ritual_at, plan_json FROM ritual_runs WHERE id = ? AND username = ?').get(id, username) as unknown as RunRow | undefined;
  if (!run) return null;
  const rows = d.prepare('SELECT stage_json, inputs_json, status, result_json, failure_code FROM ritual_stages WHERE ritual_id = ? ORDER BY priority').all(id) as unknown as StageRow[];
  const stages: StoredStage[] = rows.map(row => ({
    stage: JSON.parse(row.stage_json), inputs: JSON.parse(row.inputs_json), status: row.status,
    resultRaw: row.result_json === null ? null : JSON.parse(row.result_json), failureCode: row.failure_code,
  }));
  const status: RitualStatus = !stages.length ? 'no_stages'
    : stages.some(s => s.status === 'failed') ? 'failed'
    : stages.some(s => s.status === 'running') ? 'running'
    : stages.some(s => s.status === 'pending') ? 'pending' : 'completed';
  return { id: run.id, profileId: run.profile_id, ritualAt: run.ritual_at, plan: JSON.parse(run.plan_json), status, stages };
}

// 两次查询置于同一事务，避免读到不同时间点的仪式与阶段。
export function getRitual(username: string, id: string): StoredRitual | null {
  return withTx(() => readOwned(username, id));
}

/** 查找同一用户的幂等操作；重试不依赖当前出生档案仍存在。 */
export function getRitualByRequest(username: string, requestId: string): StoredRitual | null {
  return withTx(() => {
    const row = getDb().prepare('SELECT id FROM ritual_runs WHERE username = ? AND request_id = ?').get(username, requestId) as { id: string } | undefined;
    return row ? readOwned(username, row.id) : null;
  });
}

export function createRitual(args: CreateRitualArgs): StoredRitual {
  if (!args.username || typeof args.requestId !== 'string' || !args.requestId.trim() || args.requestId.length > 100
    || typeof args.profileId !== 'string' || !args.profileId.trim() || args.profileId.length > 100) {
    throw new Error('RITUAL_BAD_IDENTITY');
  }
  return withTx(() => {
    const d = getDb();
    const existing = d.prepare('SELECT id FROM ritual_runs WHERE username = ? AND request_id = ?').get(args.username, args.requestId) as { id: string } | undefined;
    if (existing) {
      const saved = readOwned(args.username, existing.id)!;
      // 同一键不可用于另一问题、档案或预算。重复提交保留最初输入/时间/结果。
      if (saved.profileId !== args.profileId || saved.plan.question !== args.plan.question || saved.plan.maxStages !== args.plan.maxStages) {
        throw new Error('RITUAL_REQUEST_CONFLICT');
      }
      return saved;
    }
    if (!(args.ritualAt instanceof Date) || !Number.isFinite(args.ritualAt.getTime())) throw new Error('RITUAL_INVALID_TIME');
    const prepared = prepareStages(args.plan, args.inputs);
    const id = 'r_' + randomUUID();
    const now = Date.now();
    d.prepare('INSERT INTO ritual_runs (id, username, request_id, profile_id, plan_json, ritual_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, args.username, args.requestId, args.profileId, JSON.stringify(args.plan), args.ritualAt.toISOString(), now);
    const insert = d.prepare('INSERT INTO ritual_stages (ritual_id, priority, art_id, stage_json, inputs_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const item of prepared) {
      insert.run(id, item.stage.priority, item.stage.artId, JSON.stringify(item.stage), JSON.stringify(item.inputs), now);
    }
    return readOwned(args.username, id)!;
  });
}

// 原子认领下一未开始阶段。running 可能仍在执行或曾崩溃；两者均禁止再认领。
// 不使用超时租约：无法确认是否已经抽牌时，宁可阻塞，不重抽。
export function claimNextStage(username: string, id: string): StageClaim | null {
  return withTx(() => {
    const run = readOwned(username, id);
    if (!run || run.status !== 'pending') return null;
    const next = run.stages.find(s => s.status !== 'completed');
    if (!next || next.status !== 'pending') return null;
    const token = randomUUID();
    const changed = getDb().prepare("UPDATE ritual_stages SET status = 'running', claim_token = ?, updated_at = ? WHERE ritual_id = ? AND priority = ? AND status = 'pending'")
      .run(token, Date.now(), id, next.stage.priority);
    if (Number(changed.changes) !== 1) throw new Error('RITUAL_CLAIM_CONFLICT');
    return { ritualId: id, stage: next.stage, inputs: next.inputs, token };
  });
}

function finishStage(username: string, claim: StageClaim, status: 'completed' | 'failed', json: string | null): boolean {
  return withTx(() => {
    const changed = getDb().prepare(
      "UPDATE ritual_stages SET status = ?, result_json = ?, failure_code = ?, claim_token = NULL, updated_at = ? " +
      "WHERE ritual_id = ? AND priority = ? AND art_id = ? AND status = 'running' AND claim_token = ? " +
      "AND EXISTS (SELECT 1 FROM ritual_runs WHERE id = ? AND username = ?)"
    ).run(status, json, status === 'failed' ? 'CHART_FAILED' : null, Date.now(),
      claim.ritualId, claim.stage.priority, claim.stage.artId, claim.token, claim.ritualId, username);
    return Number(changed.changes) === 1;
  });
}

export function completeStage(username: string, claim: StageClaim, resultRaw: unknown): boolean {
  if (resultRaw == null) throw new Error('RITUAL_EMPTY_CHART');
  const json = JSON.stringify(resultRaw);
  if (typeof json !== 'string' || json === 'null') throw new Error('RITUAL_UNSERIALIZABLE_CHART');
  return finishStage(username, claim, 'completed', json);
}

export function failStage(username: string, claim: StageClaim): boolean {
  return finishStage(username, claim, 'failed', null);
}

/**
 * 安全续跑：只执行从未认领的阶段，已完成的结果直接从数据库读回。
 * 每个认领先提交事务，再调用引擎，结果单独提交；写入异常保留 running，
 * 不把不确定状态冒充失败后自动重试。仅内部调用，API 在下一阶段接入。
 */
export function executeStoredRitual(username: string, id: string, calculate?: RitualCalculator): StoredRitual | null {
  for (;;) {
    const claim = claimNextStage(username, id);
    if (!claim) return getRitual(username, id);
    let raw: unknown;
    try {
      raw = calculateStageSnapshot(claim.stage, claim.inputs, calculate).resultRaw;
    } catch {
      if (!failStage(username, claim)) throw new Error('RITUAL_CLAIM_LOST');
      return getRitual(username, id);
    }
    // 不捕获写库/序列化异常并重抽；running 保留为不确定状态。
    if (!completeStage(username, claim, raw)) throw new Error('RITUAL_CLAIM_LOST');
  }
}
