// ORACLE TEMPLE: 同一 SQLite 库、原子认领、一次起占；未确认的 running 绝不自动重试。
import { createHash, randomUUID } from 'node:crypto';
import { getDb, withTx } from './db.js';
import { chooseAdaptiveStage, type AdaptiveCandidate } from './ritualAdaptive.js';
import type { RitualPlan, RitualStage } from '../../../shared/core/engine/ritualPlanner.js';
import { prepareStages, calculateStageSnapshot, type PreparedRitualInputs, type RitualCalculator } from './ritualOrchestrator.js';

export type StageStatus = 'pending' | 'running' | 'completed' | 'failed';
export type RitualStatus = StageStatus | 'no_stages';
export type RitualAIStatus = 'pending' | 'running' | 'completed' | 'failed';
export interface StoredAIInterpretation {
  status: RitualAIStatus;
  report: unknown | null;
  failureCode: string | null;
}
export interface StoredStage {
  stage: RitualStage;
  inputs: Record<string, unknown>;
  status: StageStatus;
  resultRaw: unknown | null;
  failureCode: string | null;
}
export interface RitualRecovery { kind: 'chart' | 'adaptive' | 'interpretation'; revision: string }
export interface StoredRitual {
  id: string;
  profileId: string;
  ritualAt: string;
  plan: RitualPlan;
  status: RitualStatus;
  stages: StoredStage[];
  aiInterpretation: StoredAIInterpretation;
  recovery?: RitualRecovery;
}
export interface CreateRitualArgs {
  username: string; // 必须来自已鉴权服务端上下文
  requestId: string; // 同一次用户操作的幂等键
  profileId: string;
  plan: RitualPlan;
  inputs: PreparedRitualInputs;
  ritualAt: Date;
  reserve?: AdaptiveCandidate[];
  adaptiveMode?: 'rules' | 'ai';
}
interface RunRow {
  id: string; profile_id: string; ritual_at: string; plan_json: string;
  ai_status: RitualAIStatus; ai_report_json: string | null; ai_failure_code: string | null;
  adaptive_mode: string; adaptive_reserve_json: string | null; adaptive_claim_token: string | null;
  ai_claim_token: string | null;
}
interface StageRow {
  stage_json: string; inputs_json: string; status: StageStatus;
  result_json: string | null; failure_code: string | null; claim_token: string | null;
}
export interface StageClaim {
  ritualId: string;
  stage: RitualStage;
  inputs: Record<string, unknown>;
  token: string; // 仅供内部执行器，不放入 HTTP 响应
}

// Public revision is a digest, not the internal claim token. A stale UI cannot cancel a later claim.
function recoveryRevision(id: string, kind: RitualRecovery['kind'], token: string | null): RitualRecovery {
  return { kind, revision: createHash('sha256').update(JSON.stringify([id, kind, token])).digest('hex') };
}

function readOwned(username: string, id: string): StoredRitual | null {
  const d = getDb();
  const run = d.prepare('SELECT id, profile_id, ritual_at, plan_json, ai_status, ai_report_json, ai_failure_code, adaptive_mode, adaptive_reserve_json, adaptive_claim_token, ai_claim_token FROM ritual_runs WHERE id = ? AND username = ?').get(id, username) as unknown as RunRow | undefined;
  if (!run) return null;
  const rows = d.prepare('SELECT stage_json, inputs_json, status, result_json, failure_code, claim_token FROM ritual_stages WHERE ritual_id = ? ORDER BY priority').all(id) as unknown as StageRow[];
  const stages: StoredStage[] = rows.map(row => ({
    stage: JSON.parse(row.stage_json), inputs: JSON.parse(row.inputs_json), status: row.status,
    resultRaw: row.result_json === null ? null : JSON.parse(row.result_json), failureCode: row.failure_code,
  }));
  const status: RitualStatus = !stages.length ? 'no_stages'
    : stages.some(s => s.status === 'failed') ? 'failed'
    : stages.some(s => s.status === 'running') ? 'running'
    : stages.some(s => s.status === 'pending') ? 'pending'
    : run.adaptive_mode === 'ai' && run.adaptive_reserve_json ? (run.adaptive_claim_token ? 'running' : 'pending') : 'completed';
  const running = rows.find(row => row.status === 'running');
  const recovery = status === 'running' && running ? recoveryRevision(id, 'chart', running.claim_token)
    : status === 'running' && run.adaptive_claim_token ? recoveryRevision(id, 'adaptive', run.adaptive_claim_token)
    : status === 'completed' && run.ai_status === 'running' ? recoveryRevision(id, 'interpretation', run.ai_claim_token) : undefined;
  return {
    id: run.id, profileId: run.profile_id, ritualAt: run.ritual_at,
    ...(recovery ? { recovery } : {}),
    plan: JSON.parse(run.plan_json), status, stages,
    aiInterpretation: {
      status: run.ai_status || 'pending',
      report: run.ai_report_json === null ? null : JSON.parse(run.ai_report_json),
      failureCode: run.ai_failure_code || null,
    },
  };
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
    const reserve = args.reserve || [];
    if (reserve.length > 2 || (reserve.length && (prepared.length !== 2 || args.plan.maxStages !== 3))) throw new Error('RITUAL_BAD_ADAPTIVE_RESERVE');
    const seenReserve = new Set<string>();
    for (const candidate of reserve) {
      if (seenReserve.has(candidate.stage.artId)) throw new Error('RITUAL_BAD_ADAPTIVE_RESERVE');
      seenReserve.add(candidate.stage.artId);
      prepareStages({ ...args.plan, stages: [...args.plan.stages, candidate.stage] }, { ...args.inputs, [candidate.stage.artId]: candidate.inputs });
    }
    const id = 'r_' + randomUUID();
    const now = Date.now();
    d.prepare('INSERT INTO ritual_runs (id, username, request_id, profile_id, plan_json, ritual_at, created_at, adaptive_reserve_json, adaptive_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, args.username, args.requestId, args.profileId, JSON.stringify(args.plan), args.ritualAt.toISOString(), now, reserve.length ? JSON.stringify(reserve) : null, args.adaptiveMode === 'ai' ? 'ai' : 'rules');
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

// Same transaction as final base-stage completion: no visible completed state before the adaptive decision.
function settleAdaptiveReserve(username: string, id: string): void {
  const d = getDb();
  const row = d.prepare('SELECT adaptive_reserve_json, adaptive_mode FROM ritual_runs WHERE id = ? AND username = ?').get(id, username) as { adaptive_reserve_json: string | null; adaptive_mode: string } | undefined;
  if (!row?.adaptive_reserve_json || row.adaptive_mode === 'ai') return;
  const run = readOwned(username, id);
  if (!run || run.status !== 'completed') return;
  const reserve: AdaptiveCandidate[] = JSON.parse(row.adaptive_reserve_json);
  const { candidate, decision } = chooseAdaptiveStage(run.stages, reserve);
  commitAdaptiveDecision(username, run, candidate, { ...decision, source: 'rules' });
}

type AdaptiveDecision = NonNullable<RitualPlan['adaptiveDecision']>;
function commitAdaptiveDecision(username: string, run: StoredRitual, candidate: AdaptiveCandidate | null, decision: AdaptiveDecision): void {
  const d = getDb();
  const id = run.id;
  const plan = { ...run.plan, adaptiveDecision: decision };
  if (candidate) {
    const expanded = { ...plan, stages: [...plan.stages, candidate.stage] };
    const allInputs: PreparedRitualInputs = {};
    for (const stage of run.stages) allInputs[stage.stage.artId] = stage.inputs;
    allInputs[candidate.stage.artId] = candidate.inputs;
    prepareStages(expanded, allInputs);
    d.prepare('INSERT INTO ritual_stages (ritual_id, priority, art_id, stage_json, inputs_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, candidate.stage.priority, candidate.stage.artId, JSON.stringify(candidate.stage), JSON.stringify(candidate.inputs), Date.now());
    plan.stages = expanded.stages;
  }
  const changed = d.prepare('UPDATE ritual_runs SET plan_json = ?, adaptive_reserve_json = NULL, adaptive_claim_token = NULL WHERE id = ? AND username = ? AND adaptive_reserve_json IS NOT NULL AND ai_status = ?')
    .run(JSON.stringify(plan), id, username, 'pending');
  if (Number(changed.changes) !== 1) throw new Error('RITUAL_ADAPTIVE_COMMIT_CONFLICT');
}

function finishStage(username: string, claim: StageClaim, status: 'completed' | 'failed', json: string | null): boolean {
  return withTx(() => {
    const changed = getDb().prepare(
      "UPDATE ritual_stages SET status = ?, result_json = ?, failure_code = ?, claim_token = NULL, updated_at = ? " +
      "WHERE ritual_id = ? AND priority = ? AND art_id = ? AND status = 'running' AND claim_token = ? " +
      "AND EXISTS (SELECT 1 FROM ritual_runs WHERE id = ? AND username = ?)"
    ).run(status, json, status === 'failed' ? 'CHART_FAILED' : null, Date.now(),
      claim.ritualId, claim.stage.priority, claim.stage.artId, claim.token, claim.ritualId, username);
    if (Number(changed.changes) !== 1) return false;
    if (status === 'completed') settleAdaptiveReserve(username, claim.ritualId);
    return true;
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


export interface RitualInterpretationClaim {
  ritualId: string;
  token: string;
}

/**
 * 原子认领一次多流派 AI 统合。
 * 仅所有术数阶段均已完成时可认领；running 不自动过期，避免并发重复消耗模型额度。
 * failed 只有显式 retryFailed=true 才能再次认领。
 */
export function claimRitualInterpretation(
  username: string,
  id: string,
  retryFailed = false,
): RitualInterpretationClaim | null {
  return withTx(() => {
    const run = readOwned(username, id);
    if (!run) return null;
    if (run.status !== 'completed') throw new Error('RITUAL_STAGES_NOT_COMPLETE');

    const status = run.aiInterpretation.status;
    if (status === 'completed' || status === 'running') return null;
    if (status === 'failed' && !retryFailed) return null;
    if (status !== 'pending' && status !== 'failed') return null;

    const token = randomUUID();
    const changed = getDb().prepare(
      "UPDATE ritual_runs SET ai_status = 'running', ai_claim_token = ?, ai_failure_code = NULL, ai_updated_at = ? " +
      "WHERE id = ? AND username = ? AND ai_status = ?"
    ).run(token, Date.now(), id, username, status);
    if (Number(changed.changes) !== 1) return null;
    return { ritualId: id, token };
  });
}

/** 只有当前认领者可提交 AI 报告；报告一经完成即不可覆盖。 */
export function completeRitualInterpretation(
  username: string,
  claim: RitualInterpretationClaim,
  report: unknown,
): boolean {
  const json = JSON.stringify(report);
  if (typeof json !== 'string' || json === 'null') throw new Error('RITUAL_AI_UNSERIALIZABLE_REPORT');
  return withTx(() => {
    const changed = getDb().prepare(
      "UPDATE ritual_runs SET ai_status = 'completed', ai_claim_token = NULL, ai_report_json = ?, ai_failure_code = NULL, ai_updated_at = ? " +
      "WHERE id = ? AND username = ? AND ai_status = 'running' AND ai_claim_token = ?"
    ).run(json, Date.now(), claim.ritualId, username, claim.token);
    return Number(changed.changes) === 1;
  });
}

/** 失败只保存稳定错误码，不保存供应商响应、提示词或个人资料。 */
export function failRitualInterpretation(
  username: string,
  claim: RitualInterpretationClaim,
  failureCode: 'AI_FAILED' | 'AI_INVALID_REPORT' | 'AI_TIMEOUT' | 'AI_BUDGET_EXHAUSTED' | 'AI_CAPACITY_EXHAUSTED',
): boolean {
  return withTx(() => {
    const changed = getDb().prepare(
      "UPDATE ritual_runs SET ai_status = 'failed', ai_claim_token = NULL, ai_failure_code = ?, ai_updated_at = ? " +
      "WHERE id = ? AND username = ? AND ai_status = 'running' AND ai_claim_token = ?"
    ).run(failureCode, Date.now(), claim.ritualId, username, claim.token);
    return Number(changed.changes) === 1;
  });
}


/** 本人仪式目录：只读取摘要，不加载原始盘面、出生输入或报告正文。 */
export function listRituals(username: string, page = 1) {
  if (!Number.isInteger(page) || page < 1 || page > 10000) throw new Error('RITUAL_BAD_PAGE');
  const size = 20;
  const rows = getDb().prepare(
    "SELECT r.id, r.profile_id, r.ritual_at, r.plan_json, r.ai_status, " +
    "CASE WHEN EXISTS (SELECT 1 FROM ritual_stages s WHERE s.ritual_id=r.id AND s.status='failed') THEN 'failed' " +
    "WHEN EXISTS (SELECT 1 FROM ritual_stages s WHERE s.ritual_id=r.id AND s.status='running') THEN 'running' " +
    "WHEN EXISTS (SELECT 1 FROM ritual_stages s WHERE s.ritual_id=r.id AND s.status='pending') THEN 'pending' " +
    "WHEN r.adaptive_mode='ai' AND r.adaptive_reserve_json IS NOT NULL THEN CASE WHEN r.adaptive_claim_token IS NULL THEN 'pending' ELSE 'running' END " +
    "WHEN EXISTS (SELECT 1 FROM ritual_stages s WHERE s.ritual_id=r.id) THEN 'completed' ELSE 'no_stages' END AS status " +
    "FROM ritual_runs r WHERE r.username=? ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?"
  ).all(username, size + 1, (page - 1) * size) as unknown as {
    id: string; profile_id: string; ritual_at: string; plan_json: string; ai_status: RitualAIStatus; status: RitualStatus;
  }[];
  return {
    page,
    hasMore: page < 10000 && rows.length > size,
    items: rows.slice(0, size).map(row => {
      const plan: RitualPlan = JSON.parse(row.plan_json);
      return { id: row.id, profileId: row.profile_id, ritualAt: row.ritual_at, question: plan.question,
        schools: plan.stages.map(stage => stage.artName), status: row.status, aiStatus: row.ai_status };
    }),
  };
}


export interface AdaptiveClaim {
  ritualId: string;
  token: string;
  run: StoredRitual;
  reserve: AdaptiveCandidate[];
}

/** Commit claim before any network call. No transaction is held across await. */
export function claimAdaptiveReasoning(username: string, id: string): AdaptiveClaim | null {
  return withTx(() => {
    const run = readOwned(username, id);
    if (!run || run.status !== 'pending' || run.aiInterpretation.status !== 'pending'
      || run.stages.length !== 2 || run.stages.some(s => s.status !== 'completed')) return null;
    const d = getDb();
    const row = d.prepare("SELECT adaptive_reserve_json FROM ritual_runs WHERE id = ? AND username = ? AND adaptive_mode = 'ai' AND adaptive_claim_token IS NULL").get(id, username) as { adaptive_reserve_json: string | null } | undefined;
    if (!row?.adaptive_reserve_json) return null;
    const reserve: AdaptiveCandidate[] = JSON.parse(row.adaptive_reserve_json);
    const token = randomUUID();
    const changed = d.prepare("UPDATE ritual_runs SET adaptive_claim_token = ? WHERE id = ? AND username = ? AND adaptive_claim_token IS NULL AND adaptive_reserve_json IS NOT NULL AND ai_status = 'pending'").run(token, id, username);
    if (Number(changed.changes) !== 1) return null;
    return { ritualId: id, token, run, reserve };
  });
}

/** Only the claimant may settle the frozen reserve. Never accept model-provided chart inputs. */
export function completeAdaptiveReasoning(username: string, claim: AdaptiveClaim, decision?: AdaptiveDecision): boolean {
  return withTx(() => {
    const d = getDb();
    const row = d.prepare("SELECT adaptive_reserve_json FROM ritual_runs WHERE id = ? AND username = ? AND adaptive_mode = 'ai' AND adaptive_claim_token = ? AND ai_status = 'pending'").get(claim.ritualId, username, claim.token) as { adaptive_reserve_json: string | null } | undefined;
    const run = readOwned(username, claim.ritualId);
    if (!row?.adaptive_reserve_json || !run || run.stages.length !== 2 || run.stages.some(s => s.status !== 'completed')) return false;
    const reserve: AdaptiveCandidate[] = JSON.parse(row.adaptive_reserve_json);
    if (!decision) {
      const fallback = chooseAdaptiveStage(run.stages, reserve);
      commitAdaptiveDecision(username, run, fallback.candidate, { ...fallback.decision, source: 'rules' });
      return true;
    }
    if (decision.source !== 'ai' || (decision.action !== 'append' && decision.action !== 'stop')) throw new Error('RITUAL_ADAPTIVE_BAD_DECISION');
    const selected = decision.action === 'append' ? reserve.find(c => c.stage.artId === decision.artId) : null;
    if (decision.action === 'append' && !selected) throw new Error('RITUAL_ADAPTIVE_BAD_CANDIDATE');
    commitAdaptiveDecision(username, run, selected ? { ...selected, stage: { ...selected.stage, reason: decision.reason } } : null, decision);
    return true;
  });
}


/**
 * Explicit owner cancellation of an uncertain claim, not a timeout or proof of a crashed worker.
 * Does not call charts or AI. All prior claim tokens are fenced by the same transaction.
 * An in-flight external call may already have been billed; its late result cannot be committed.
 */
export function recoverRitual(username: string, id: string, expected: RitualRecovery): StoredRitual | null {
  return withTx(() => {
    const run = readOwned(username, id);
    if (!run) return null;
    if (!run.recovery || run.recovery.kind !== expected.kind || run.recovery.revision !== expected.revision) {
      throw new Error('RITUAL_RECOVERY_CONFLICT');
    }
    const d = getDb();
    const now = Date.now();
    if (expected.kind === 'chart') {
      // An uncommitted random chart cannot be reconstructed. Never set it back to pending.
      const changed = d.prepare("UPDATE ritual_stages SET status='failed', claim_token=NULL, failure_code='CHART_INTERRUPTED_UNKNOWN', updated_at=? WHERE ritual_id=? AND status='running' AND result_json IS NULL")
        .run(now, id);
      if (Number(changed.changes) !== 1) throw new Error('RITUAL_RECOVERY_CONFLICT');
      // The interrupted stage terminates this ritual; remove unused reserves (not existing snapshots).
      d.prepare('UPDATE ritual_runs SET adaptive_reserve_json=NULL, adaptive_claim_token=NULL WHERE id=? AND username=?').run(id, username);
    } else if (expected.kind === 'adaptive') {
      if (run.stages.length !== 2 || run.stages.some(stage => stage.status !== 'completed')) throw new Error('RITUAL_RECOVERY_CONFLICT');
      // Finish with the two confirmed snapshots. No further draw or model call is made here.
      commitAdaptiveDecision(username, run, null, {
        action: 'stop', source: 'recovery', signals: [],
        reason: '用户关闭了未确认的追加分析；保留两术已保存盘面，不执行第三术。',
      });
    } else {
      // Allow a separate explicit AI retry, never an automatic replay.
      const changed = d.prepare("UPDATE ritual_runs SET ai_status='failed', ai_claim_token=NULL, ai_failure_code='AI_INTERRUPTED_UNKNOWN', ai_updated_at=? WHERE id=? AND username=? AND ai_status='running' AND ai_report_json IS NULL")
        .run(now, id, username);
      if (Number(changed.changes) !== 1) throw new Error('RITUAL_RECOVERY_CONFLICT');
    }
    return readOwned(username, id);
  });
}

/** Guard each new synthesis request after cancellation. This cannot recall an already sent HTTP request. */
export function ownsInterpretationClaim(username: string, claim: RitualInterpretationClaim): boolean {
  return !!getDb().prepare("SELECT 1 FROM ritual_runs WHERE id=? AND username=? AND ai_status='running' AND ai_claim_token=?")
    .get(claim.ritualId, username, claim.token);
}
