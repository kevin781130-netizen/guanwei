import { Router, type Request, type Response } from 'express';
import { planRitual } from '../../../shared/core/engine/ritualPlanner.js';
import { resolveTokenUser, type TokenUser } from '../services/auth.js';
import { inspectBirthProfile, availableRitualArts } from '../services/ritualInputs.js';
import { prepareAdaptiveRitual } from '../services/ritualAdaptive.js';
import {
  createRitual, executeStoredRitual, getRitual, getRitualByRequest, listRituals,
  claimRitualInterpretation, completeRitualInterpretation, failRitualInterpretation,
  claimAdaptiveReasoning, completeAdaptiveReasoning, recoverRitual, ownsInterpretationClaim,
  type StoredRitual,
} from '../services/ritualStore.js';
import { activeProvider } from '../services/llmProvider.js';
import { createRitualBudget } from '../services/ritualBudget.js';
import { buildAdaptiveMessages, parseAdaptiveDecision } from '../services/ritualReasoning.js';
import { generateVerifiedRitualReport } from '../services/ritualCorrection.js';
import { buildNpcDialogueMessages, parseNpcDialogue, type NpcDialogueRequest, type NpcDialogueRole } from '../services/npcDialogue.js';

const router = Router();

function readRequest(req: Request, res: Response) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'BAD_BODY', message: '请提供 JSON 物件。' });
    return null;
  }
  if (typeof body.question !== 'string' || !body.question.trim()) {
    res.status(400).json({ error: 'BAD_QUESTION', message: '请提供占问问题。' });
    return null;
  }
  const question: string = body.question.trim();
  if (question.length > 300) {
    res.status(400).json({ error: 'QUESTION_TOO_LONG', message: '问题请控制在 300 字以内。' });
    return null;
  }
  if (body.maxStages !== undefined && (!Number.isInteger(body.maxStages) || body.maxStages < 1 || body.maxStages > 3)) {
    res.status(400).json({ error: 'BAD_MAX_STAGES', message: 'maxStages 必须是 1 至 3 的整数。' });
    return null;
  }
  const profileId = body.profileId === undefined ? 'main' : body.profileId;
  if (typeof profileId !== 'string' || !profileId.trim() || profileId.length > 100) {
    res.status(400).json({ error: 'BAD_PROFILE_ID', message: 'profileId 格式不正确。' });
    return null;
  }
  return { question, profileId, maxStages: (body.maxStages ?? 3) as number };
}

function requireAuth(req: Request, res: Response): TokenUser | null {
  const auth = resolveTokenUser(req);
  if (!auth) res.status(401).json({ error: 'AUTH_REQUIRED', message: '请先登录，再进行多流派占卜。' });
  return auth;
}

function readProfile(auth: TokenUser, profileId: string): { value: unknown } | null {
  if (profileId === 'main') return { value: auth.user.profile };
  const sample = Array.isArray(auth.user.samples)
    ? auth.user.samples.find(item => item && item.id === profileId)
    : undefined;
  return sample ? { value: sample.profile } : null;
}

function profileNotFound(res: Response) {
  return res.status(404).json({ error: 'PROFILE_NOT_FOUND', message: '本人档案中找不到指定的出生档案。' });
}

function buildPlan(question: string, maxStages: number, profile: unknown) {
  const context = inspectBirthProfile(profile);
  return { context, plan: planRitual({ question, maxStages, hasBirthProfile: context.ready, availableArts: availableRitualArts(profile) }) };
}

// 不回传内部排盘输入、认领凭据或用户名；只向本人展示已保存结果。
function publicRitual(run: StoredRitual) {
  return {
    id: run.id, profileId: run.profileId, ritualAt: run.ritualAt, plan: run.plan, status: run.status,
    stages: run.stages.map(({ stage, status, resultRaw, failureCode }) => ({ stage, status, resultRaw, failureCode })),
    canResume: run.status === 'pending',
    blocked: run.status === 'running',
    recovery: run.recovery || null,
    aiInterpretation: {
      status: run.aiInterpretation.status,
      report: run.aiInterpretation.report,
      failureCode: run.aiInterpretation.failureCode,
    },
  };
}

function replyRun(res: Response, run: StoredRitual | null) {
  if (!run) return res.status(404).json({ error: 'RITUAL_NOT_FOUND' });
  // 200 表示取得仪式状态，不代表排盘一定成功；前端必须检查 ritual.status。
  res.set('Cache-Control', 'no-store');
  return res.json({ ok: true, ritual: publicRitual(run) });
}

function failRequest(res: Response, error: unknown) {
  if (error instanceof Error && error.message === 'RITUAL_REQUEST_CONFLICT') {
    return res.status(409).json({ error: 'RITUAL_REQUEST_CONFLICT', message: '同一请求编号不能用于不同问题、档案或阶段预算。' });
  }
  if (error instanceof Error && error.message === 'RITUAL_RECOVERY_CONFLICT') {
    return res.status(409).json({ error: 'RITUAL_RECOVERY_CONFLICT', message: '当前认领状态已改变，请重新查询。' });
  }
  // 不记录或返回个人资料、原始输入或堆栈。
  console.error('[oracle] ritual operation failed');
  return res.status(500).json({ error: 'RITUAL_OPERATION_FAILED', message: '仪式暂时无法处理，请使用原请求编号查询或重试。' });
}

// POST /api/oracle/plan：只规划，不进行排盘或写入数据库。
router.post('/plan', (req, res) => {
  const input = readRequest(req, res);
  if (!input) return;
  const auth = requireAuth(req, res);
  if (!auth) return;
  const profile = readProfile(auth, input.profileId);
  if (!profile) return profileNotFound(res);
  try {
    const { context, plan } = buildPlan(input.question, input.maxStages, profile.value);
    return res.json({
      ok: true, plan,
      profileContext: {
        profileId: input.profileId, status: context.status, missingFields: context.missingFields,
        timePrecision: context.timePrecision, locationAvailable: context.locationAvailable,
      },
      execution: { mode: 'plan-only', profileRead: true, chartCalculation: false, aiInterpretation: false, persistence: false },
    });
  } catch (error) { return failRequest(res, error); }
});

// First execute only unclaimed charts, then atomically claim at most one reasoning decision.
async function executeWithReasoning(username: string, id: string) {
  const base = executeStoredRitual(username, id);
  if (!base || base.status !== 'pending') return base;
  const claim = claimAdaptiveReasoning(username, id);
  if (!claim) return getRitual(username, id);
  let decision: NonNullable<typeof base.plan.adaptiveDecision> | undefined;
  try {
    if (activeProvider()) decision = parseAdaptiveDecision(await createRitualBudget('reasoning')(buildAdaptiveMessages(claim)), claim);
  } catch {
    // Model errors or invalid evidence fall back to deterministic rules, without re-drawing.
  }
  if (!completeAdaptiveReasoning(username, claim, decision)) throw new Error('RITUAL_ADAPTIVE_CLAIM_LOST');
  return executeStoredRitual(username, id);
}

// POST /api/oracle/run：一次提问，由服务器规划、准备输入、保存并执行。
// requestId 由客户端为每次明确的新仪式生成；网络重试必须复用。
router.post('/run', async (req, res) => {
  const input = readRequest(req, res);
  if (!input) return;
  const auth = requireAuth(req, res);
  if (!auth) return;
  const requestId = req.body.requestId;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId)) {
    return res.status(400).json({ error: 'BAD_REQUEST_ID', message: '请提供有效的 requestId。' });
  }
  try {
    const existing = getRitualByRequest(auth.username, requestId);
    if (existing) {
      if (existing.profileId !== input.profileId || existing.plan.question !== input.question || existing.plan.maxStages !== input.maxStages) {
        throw new Error('RITUAL_REQUEST_CONFLICT');
      }
      return replyRun(res, await executeWithReasoning(auth.username, existing.id));
    }
    const profile = readProfile(auth, input.profileId);
    if (!profile) return profileNotFound(res);
    const ritualAt = new Date();
    const { plan } = buildPlan(input.question, input.maxStages, profile.value);
    const prepared = prepareAdaptiveRitual(plan, profile.value, ritualAt);
    const run = createRitual({ username: auth.username, requestId, profileId: input.profileId, ...prepared, ritualAt, adaptiveMode: activeProvider() ? 'ai' : 'rules' });
    return replyRun(res, await executeWithReasoning(auth.username, run.id));
  } catch (error) { return failRequest(res, error); }
});


// POST /api/oracle/runs/:id/interpret：只对已完成的多流派结果进行一次统合解读。
// retry=true 是显式重试；不会重新抽牌或重新计算任何术数。
router.post('/runs/:id/interpret', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;

  const retry = req.body?.retry;
  if (retry !== undefined && typeof retry !== 'boolean') {
    return res.status(400).json({ error: 'BAD_RETRY_FLAG', message: 'retry 必须是布林值。' });
  }

  const current = getRitual(auth.username, req.params.id);
  if (!current) return res.status(404).json({ error: 'RITUAL_NOT_FOUND' });
  if (current.aiInterpretation.status === 'completed') return replyRun(res, current);
  if (current.status !== 'completed') {
    return res.status(409).json({ error: 'RITUAL_STAGES_NOT_COMPLETE', message: '所有术数阶段完成后才能进行统合解读。' });
  }
  if (current.aiInterpretation.status === 'running') {
    return res.status(202).json({ ok: true, ritual: publicRitual(current) });
  }
  if (current.aiInterpretation.status === 'failed' && retry !== true) {
    return res.status(409).json({ error: 'RITUAL_AI_RETRY_REQUIRED', message: '上次统合解读失败；如需重试，请明确传入 retry:true。' });
  }
  if (!activeProvider()) {
    return res.status(503).json({ error: 'AI_UNCONFIGURED', message: '尚未配置 AI 服务；术数结果已保存，不会重新起占。' });
  }

  const claim = claimRitualInterpretation(auth.username, req.params.id, retry === true);
  if (!claim) {
    const latest = getRitual(auth.username, req.params.id);
    if (!latest) return res.status(404).json({ error: 'RITUAL_NOT_FOUND' });
    return res.status(latest.aiInterpretation.status === 'running' ? 202 : 200)
      .json({ ok: true, ritual: publicRitual(latest) });
  }

  try {
    const run = getRitual(auth.username, req.params.id);
    if (!run) throw new Error('RITUAL_NOT_FOUND');
    const generate = createRitualBudget('synthesis');
    const report = await generateVerifiedRitualReport(run, messages => {
      if (!ownsInterpretationClaim(auth.username, claim)) throw new Error('RITUAL_AI_CLAIM_LOST');
      return generate(messages);
    });
    if (!completeRitualInterpretation(auth.username, claim, report)) {
      throw new Error('RITUAL_AI_CLAIM_LOST');
    }
    const saved = getRitual(auth.username, req.params.id);
    return replyRun(res, saved);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const failureCode = code === 'RITUAL_AI_INVALID_REPORT' ? 'AI_INVALID_REPORT'
      : code === 'AI_TIMEOUT' ? 'AI_TIMEOUT'
      : code === 'AI_BUDGET_EXHAUSTED' || code === 'AI_RESPONSE_TOO_LARGE' ? 'AI_BUDGET_EXHAUSTED'
      : code === 'AI_CAPACITY_EXHAUSTED' ? 'AI_CAPACITY_EXHAUSTED' : 'AI_FAILED';
    try {
      failRitualInterpretation(auth.username, claim, failureCode);
    } catch {
      // 写库不确定时保留 running；不自动重新调用模型，避免重复消耗额度。
    }
    console.error('[oracle] ritual AI interpretation failed');
    return res.status(failureCode === 'AI_TIMEOUT' ? 504 : failureCode === 'AI_CAPACITY_EXHAUSTED' ? 503 : 502).json({
      error: 'RITUAL_AI_FAILED',
      failureCode,
      message: '多流派统合解读未完成；可使用 retry:true 显式重试，已完成的术数结果不会重抽。',
    });
  }
});


/**
 * POST /runs/:id/dialogue
 * Game NPC conversation over a completed, owner-scoped ritual snapshot.
 * The response is ephemeral: it never redraws charts or writes dialogue to the ritual store.
 */
router.post('/runs/:id/dialogue', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !['ritual-guide', 'school-interpreter', 'synthesis-oracle'].includes(body.npcRole)
    || typeof body.playerMessage !== 'string' || !body.playerMessage.trim() || body.playerMessage.length > 300
    || (body.artId !== undefined && typeof body.artId !== 'string')) {
    return res.status(400).json({ error: 'BAD_NPC_DIALOGUE_REQUEST', message: '请提供有效的 NPC 角色、玩家消息与可选流派编号。' });
  }
  const request: NpcDialogueRequest = {
    npcRole: body.npcRole as NpcDialogueRole,
    playerMessage: body.playerMessage,
    ...(typeof body.artId === 'string' ? { artId: body.artId as NpcDialogueRequest['artId'] } : {}),
  };
  const current = getRitual(auth.username, req.params.id);
  if (!current) return res.status(404).json({ error: 'RITUAL_NOT_FOUND' });
  if (current.status !== 'completed') {
    return res.status(409).json({ error: 'RITUAL_STAGES_NOT_COMPLETE', message: '所有占卜阶段完成后，NPC 才能开始解读。' });
  }
  if (request.npcRole === 'synthesis-oracle' && current.aiInterpretation.status !== 'completed') {
    return res.status(409).json({ error: 'RITUAL_SYNTHESIS_NOT_READY', message: '请先完成多流派统合解读。' });
  }
  try {
    const messages = buildNpcDialogueMessages(current, request);
    if (!activeProvider()) {
      return res.status(503).json({ error: 'AI_UNCONFIGURED', message: '尚未配置 AI 服务；已保存的占卜结果不会改变。' });
    }
    const generate = createRitualBudget('reasoning');
    const raw = await generate(messages);
    const dialogue = parseNpcDialogue(raw, current, request);
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, dialogue });
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const status = code === 'NPC_DIALOGUE_INVALID' ? 400
      : code === 'RITUAL_SYNTHESIS_NOT_READY' || code === 'RITUAL_STAGES_NOT_COMPLETE' ? 409
      : code === 'AI_TIMEOUT' ? 504
      : code === 'AI_CAPACITY_EXHAUSTED' || code === 'AI_UNCONFIGURED' ? 503
      : code === 'AI_BUDGET_EXHAUSTED' ? 429 : 502;
    console.error('[oracle] NPC dialogue generation failed');
    return res.status(status).json({
      error: code === 'NPC_DIALOGUE_INVALID' ? 'NPC_DIALOGUE_INVALID' : 'NPC_DIALOGUE_FAILED',
      message: status === 400 ? 'NPC 角色、流派或消息内容不符合接口契约。'
        : status === 409 ? '当前仪式资料尚未满足 NPC 对话条件。'
        : 'NPC 暂时无法回应；原始占卜结果与统合报告均已保留。',
    });
  }
});

// GET /api/oracle/runs：本人历史摘要，绝不触发起占或 AI。
router.get('/runs', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const raw = req.query.page;
  if (raw !== undefined && (typeof raw !== 'string' || !/^[1-9]\d{0,4}$/.test(raw) || Number(raw) > 10000)) {
    return res.status(400).json({ error: 'RITUAL_BAD_PAGE', message: '页码必须是 1 至 10000 的整数。' });
  }
  res.set('Cache-Control', 'no-store');
  try { return res.json({ ok: true, ...listRituals(auth.username, raw === undefined ? 1 : Number(raw)) }); }
  catch (error) { return failRequest(res, error); }
});

// GET /api/oracle/runs/:id：只读，不会触发占卜。
router.get('/runs/:id', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  try { return replyRun(res, getRitual(auth.username, req.params.id)); }
  catch (error) { return failRequest(res, error); }
});

// POST /api/oracle/runs/:id/resume：只执行尚未认领的阶段；不确定或失败状态不重抽。
router.post('/runs/:id/resume', async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  try { return replyRun(res, await executeWithReasoning(auth.username, req.params.id)); }
  catch (error) { return failRequest(res, error); }
});

// POST /api/oracle/runs/:id/recover: explicit cancellation, no chart/LLM execution.
router.post('/runs/:id/recover', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const body = req.body;
  if (body?.confirm !== true || !['chart', 'adaptive', 'interpretation'].includes(body.kind)
    || typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision)) {
    return res.status(400).json({ error: 'BAD_RECOVERY_CONFIRMATION', message: '请确认关闭当前认领并提交最新状态版本。' });
  }
  try { return replyRun(res, recoverRitual(auth.username, req.params.id, { kind: body.kind, revision: body.revision })); }
  catch (error) { return failRequest(res, error); }
});

export default router;
