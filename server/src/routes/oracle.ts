import { Router, type Request, type Response } from 'express';
import { planRitual } from '../../../shared/core/engine/ritualPlanner.js';
import { resolveTokenUser, type TokenUser } from '../services/auth.js';
import { inspectBirthProfile, availableRitualArts, prepareRitualInputs } from '../services/ritualInputs.js';
import { createRitual, executeStoredRitual, getRitual, getRitualByRequest, type StoredRitual } from '../services/ritualStore.js';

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
    aiInterpretation: false,
  };
}

function replyRun(res: Response, run: StoredRitual | null) {
  if (!run) return res.status(404).json({ error: 'RITUAL_NOT_FOUND' });
  // 200 表示取得仪式状态，不代表排盘一定成功；前端必须检查 ritual.status。
  return res.json({ ok: true, ritual: publicRitual(run) });
}

function failRequest(res: Response, error: unknown) {
  if (error instanceof Error && error.message === 'RITUAL_REQUEST_CONFLICT') {
    return res.status(409).json({ error: 'RITUAL_REQUEST_CONFLICT', message: '同一请求编号不能用于不同问题、档案或阶段预算。' });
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

// POST /api/oracle/run：一次提问，由服务器规划、准备输入、保存并执行。
// requestId 由客户端为每次明确的新仪式生成；网络重试必须复用。
router.post('/run', (req, res) => {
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
      return replyRun(res, executeStoredRitual(auth.username, existing.id));
    }
    const profile = readProfile(auth, input.profileId);
    if (!profile) return profileNotFound(res);
    const ritualAt = new Date();
    const { plan } = buildPlan(input.question, input.maxStages, profile.value);
    const inputs = prepareRitualInputs(plan, profile.value, ritualAt);
    const run = createRitual({ username: auth.username, requestId, profileId: input.profileId, plan, inputs, ritualAt });
    return replyRun(res, executeStoredRitual(auth.username, run.id));
  } catch (error) { return failRequest(res, error); }
});

// GET /api/oracle/runs/:id：只读，不会触发占卜。
router.get('/runs/:id', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  try { return replyRun(res, getRitual(auth.username, req.params.id)); }
  catch (error) { return failRequest(res, error); }
});

// POST /api/oracle/runs/:id/resume：只执行尚未认领的阶段；不确定或失败状态不重抽。
router.post('/runs/:id/resume', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  try { return replyRun(res, executeStoredRitual(auth.username, req.params.id)); }
  catch (error) { return failRequest(res, error); }
});

export default router;
