// AI 解读路由：/api/ai/interpret（非流式）+ /api/ai/interpret/stream（SSE）
import { Router } from 'express';
import { resolveTokenUser } from '../services/auth.js';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildMessages, buildReportMessages, buildStep1Messages, buildStep2Messages } from '../services/promptBuilder.js';
import { chatOnce, chatStream, activeProvider, providerStatus, lastFinishReason } from '../services/llmProvider.js';
import { getDivination, attachReport, markAiFailed, createDivination } from '../services/divineStore.js';
import { chartCalc, CHART_ARTS } from '../../../shared/core/engine/chart.js';
import { getUser, createUserIfAbsent, newToken } from '../services/usersStore.js';
import { allowAnonymous } from '../services/auth.js';
import { verifyRelatives, fixFamilyRelatives } from '../services/relativesCheck.js';
import { orchestrateZiweiDeep } from '../services/orchestrator.js';
import { MINGPAN_TEMPLATE } from '../services/promptBuilder.js';
import { parseReport, parseSections, mapLlmError } from '../services/aiReport.js';
export { parseReport, parseSections, mapLlmError } from '../services/aiReport.js';
export type { AIReportNormalized } from '../services/aiReport.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 请求 token → 用户名（统一走 services/auth：含 tokenExpires 校验，2026-09 修 P1-1）
function authedUsername(req: any): string | null {
  return resolveTokenUser(req)?.username ?? null;
}


// 解读归属校验：正式账号须本人 token；占位账号仅限「可信内网来源」无 token 访问
// （2026-09 修 P0-2：原实现 catch 分支 fail-open，读库失败即放行，配合无鉴权建档可跨用户读档案/耗 AI 额度）
function canReadChart(req: any, recUsername: string): boolean {
  // 解读 = 读取排盘记录 + 消耗 owner 的 LLM 额度：一律须持凭据（2026-09 W38 收紧）
  const authed = authedUsername(req);
  return !!authed && authed === recUsername;
}

const MINGPAN_ARTS = ['bazi', 'ziwei', 'astrology'];

/**
 * 解析「本次解读所依据的盘面」。
 *
 * 为什么需要它（2026-10-14 修）：解读原先强制要求 divineId 对应的记录存在，于是
 * 「本地存档记录 / 换过数据库（如 Docker 卷）/ 记录被清理」时点解读必然 400 DIVINE_NOT_FOUND，
 * 用户侧表现为「AI 不能用了」（实际是记录对不上，与 Key 无关）。
 *
 * 安全取舍：仍**不接受**前端直传 resultRaw（v6 的加固保留），改为让调用方带上**原始起占参数**
 * `inputs`，由服务端用同一引擎重算（引擎是唯一事实来源）并补建一条记录，报告照常落库。
 * 归属沿用 divine 路由口径：有 token 以 token 用户为准；无 token 仅限本机/内网（allowAnonymous）。
 */
function resolveChartForInterpret(req: any, body: any): { ok: true; recId: string; resultRaw: unknown; recProfile: unknown; artId: string; kind: 'mingpan' | 'zhanwen'; owner: string } | { ok: false; status: number; error: string; message: string } {
  const artId = String(body?.artId || '');
  const divineId = body?.divineId ? String(body.divineId) : '';
  const authed = authedUsername(req);

  if (divineId) {
    const rec = getDivination(divineId);
    if (rec) {
      if (!canReadChart(req, rec.username)) return { ok: false, status: 403, error: 'FORBIDDEN', message: '无权解读该记录：当前登录状态与记录所属账号不一致，请重新入馆（登录）后再试' };
      return { ok: true, recId: rec.id, resultRaw: rec.resultRaw, recProfile: rec.profile, artId, kind: MINGPAN_ARTS.includes(artId) ? 'mingpan' : 'zhanwen', owner: rec.username };
    }
    // 记录不存在 → 落到下方「重算」分支（若有 inputs 且有权限）
  }

  // 无 token 时仅允许可信来源（与起占同一口径）
  if (!authed && !allowAnonymous(req)) {
    return { ok: false, status: 401, error: 'AUTH_REQUIRED', message: '请先入馆（登录）后再解读（公网访问不开放匿名解读；本机访问请刷新页面后重试）' };
  }
  const owner = authed || String(body?.username || '').trim();
  if (!owner) return { ok: false, status: 401, error: 'UNAUTHORIZED', message: '请先入馆（登录）再解读' };
  const inputs = body?.inputs;
  if (!inputs || typeof inputs !== 'object') {
    return divineId
      ? { ok: false, status: 400, error: 'DIVINE_NOT_FOUND', message: '起占记录不存在，且未带上起占参数——请重新起占后再解读' }
      : { ok: false, status: 400, error: 'DIVINE_REQUIRED', message: '请先起占（divineId 缺失）' };
  }
  if (!CHART_ARTS.includes(artId as any)) return { ok: false, status: 400, error: '术无此名', message: '术无此名' };

  // 正式账号（有密语）必须持本人 token，避免自报他人用户名耗其额度
  let user: any = null;
  try { user = getUser(owner); } catch { /* 读失败按占位处理 */ }
  if (!authed && user && user.passHash) {
    return { ok: false, status: 401, error: 'AUTH_REQUIRED', message: '请先入馆（登录）后再解读' };
  }
  if (!user) createUserIfAbsent({ username: owner, token: newToken(), tokenExpires: Date.now() + 30 * 24 * 3600 * 1000 });

  let resultRaw: unknown;
  try {
    resultRaw = chartCalc(artId, inputs);
  } catch (e: any) {
    return { ok: false, status: 400, error: 'DIVINE_FAILED', message: e?.message?.includes('术无此名') ? '术无此名' : '起占参数不合法，无法重算盘面' };
  }
  const kind: 'mingpan' | 'zhanwen' = MINGPAN_ARTS.includes(artId) ? 'mingpan' : 'zhanwen';
  const rec = createDivination({
    username: owner, artId, kind,
    question: body?.question || undefined,
    profileId: String(body?.profileId || 'main'),
    profile: body?.profile || undefined,
    params: inputs,
    resultRaw,
  });
  console.log(`[ai] 记录缺失，已按起占参数服务端重算并补建记录: ${rec.id}（${artId} · ${owner}）`);
  return { ok: true, recId: rec.id, resultRaw, recProfile: body?.profile, artId, kind, owner };
}

// 非流式：token 优先归属
const router = Router();

// Provider 健康状态
router.get('/providers', (_req, res) => {
  res.json({ providers: providerStatus(), active: activeProvider()?.id ?? null });
});

// 非流式解读（保底通道）
router.post('/interpret', async (req, res) => {
  const { artId, question, divineId, semantic, profile, report, fit, username, orchestrate } = req.body;
  if (!artId) return res.status(400).json({ error: '缺少必要参数' });
  try {
    // 盘面来源：既有记录优先；记录缺失时按调用方带来的起占参数服务端重算并补建（见 resolveChartForInterpret）
    const chart = resolveChartForInterpret(req, req.body);
    if (!chart.ok) return res.status(chart.status).json({ error: chart.error, message: chart.message });
    const resultRaw: unknown = chart.resultRaw;
    const recProfile: unknown = chart.recProfile;
    const recId = chart.recId;
    // 真·多 Agent 编排模式（v1：紫微深度三步链式）
    if (orchestrate === 'ziwei-deep' && artId === 'ziwei') {
      const { full } = await orchestrateZiweiDeep(resultRaw, question, MINGPAN_TEMPLATE, (recProfile as any)?.gender || (profile as any)?.gender);
      const parsed2 = parseReport(full, 'mingpan');
      const relErrs2 = verifyRelatives('ziwei', resultRaw, parsed2);
      if (relErrs2.length && relErrs2.length <= 6) {
        console.warn('[ai] 六亲表述矛盾，定向修正:', relErrs2.join('；'));
        const fixed2 = await fixFamilyRelatives('ziwei', resultRaw, parsed2, relErrs2);
        if (fixed2) parsed2.family = fixed2 as any;
      }
      if (parsed2.quality === 'ok') {
        attachReport(recId, parsed2, 'ok');
        return res.json({ provider: activeProvider()?.id, report: parsed2, sections: parseSections(full), orchestrated: true });
      }
      markAiFailed(recId, 'ziwei', 'mingpan', '编排质量未达标', full.slice(0, 4000));
      return res.status(502).json({ error: 'AI_REPORT_INVALID', message: 'AI 输出不符合报告结构，请重试' });
    }
    // 统一报告模式：两步管线（Step1 盘面解析 → Step2 深度报告），Step1 失败降级单步
    const kind = ['bazi', 'ziwei', 'astrology'].includes(artId) ? 'mingpan' : 'zhanwen';
    let step1Text = '';
    try {
      step1Text = await getStep1(recId, artId, question || '', resultRaw, recProfile);
    } catch (e1: any) {
      console.warn('[ai] Step1 盘面解析失败，降级为单步模式:', e1.message);
    }
    const messages = step1Text
      ? buildStep2Messages(artId, question || '', resultRaw, step1Text, recProfile, semantic, fit)
      : buildReportMessages(artId, question || '', resultRaw, profile, semantic, fit);
    const text = await chatOnce(messages);
    const parsed = parseReport(text, kind);
    // 六亲事实校验：模型长输出常编造宫位/主星（如把父母宫写成无主星），检测到矛盾则定向重写 family 区块
    const relErrs = verifyRelatives(artId, resultRaw, parsed);
    if (relErrs.length && relErrs.length <= 6) {
      console.warn('[ai] 六亲表述矛盾，定向修正:', relErrs.join('；'));
      const fixed = await fixFamilyRelatives(artId, resultRaw, parsed, relErrs);
      if (fixed) parsed.family = fixed as any;
    } else if (relErrs.length > 6) {
      console.warn('[ai] 六亲校验异常项过多（' + relErrs.length + ' 条，疑误报），跳过修正:', relErrs.slice(0, 3).join('；'));
    }
    if (parsed.quality === 'poor') {
      console.error('[ai] 输出不符合报告结构，拒绝返回（不入库）');
      markAiFailed(recId, artId, kind, '质量评分未达标', text.slice(0, 4000));
      return res.status(502).json({ error: 'AI_REPORT_INVALID', message: 'AI 输出不符合报告结构，请重试' });
    }
    // 达标 → 报告回写存储（quality=ok 才入库）
    attachReport(recId, parsed, 'ok');
    res.json({ provider: activeProvider()?.id, report: parsed, sections: parseSections(text) });
  } catch (e: any) {
    if (e.message === 'AI_UNCONFIGURED') {
      return res.status(503).json({ error: 'AI_UNCONFIGURED', message: '未配置 AI 服务，请设置 LLM_PROVIDER 与对应 Key' });
    }
    // 透传服务商 HTTP 错误码（401 Key 无效 / 404 模型不存在 / 429 额度限流 / 5xx 故障等），前端给专门引导
    const mapped = mapLlmError(e);
    if (mapped) {
      console.error('[ai/interpret]', e.message);
      return res.status(502).json({ error: mapped.code, message: mapped.message });
    }
    console.error('[ai/interpret]', e);
    res.status(502).json({ error: 'AI_FAILED', message: 'AI 解读暂未应机' });
  }
});

// SSE 流式解读：逐字推送（含 start / done 事件）
router.post('/interpret/stream', async (req, res) => {
  const { artId, question, divineId, semantic, profile, report, fit, username } = req.body;
  if (!artId) {
    res.status(400).json({ error: '缺少必要参数' });
    return;
  }
  // 盘面来源：既有记录优先；记录缺失时按起占参数服务端重算并补建（2026-10-14 修「记录对不上即无法解读」）
  const chart = resolveChartForInterpret(req, req.body);
  if (!chart.ok) {
    res.status(chart.status).json({ error: chart.error, message: chart.message });
    return;
  }
  const recId = chart.recId;
  const recProfile = chart.recProfile;
  const resultRaw = chart.resultRaw;
  try {
    // 两步管线（2026-08-20）：Step1 盘面解析（内部非流式，短输出，带缓存）→ Step2 深度报告（流式）
    let step1Text = '';
    try {
      step1Text = await getStep1(recId, artId, question || '', resultRaw, recProfile);
    } catch (e1: any) {
      console.warn('[ai] Step1 盘面解析失败，降级为单步模式:', e1.message);
      step1Text = '';
    }
    const messages = step1Text
      ? buildStep2Messages(artId, question || '', resultRaw, step1Text, recProfile, semantic, fit)
      : buildReportMessages(artId, question || '', resultRaw, profile, semantic, fit);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.write(`data: ${JSON.stringify({ type: 'start', provider: activeProvider()?.id })}\n\n`);
    let full = '';
    for await (const chunk of chatStream(messages)) {
      full += chunk;
      res.write(`data: ${JSON.stringify({ type: 'char', char: chunk })}\n\n`);
    }
    // 统一结构化报告：后端完成文本清洗与结构归一，前端只做渲染
    const kind2 = ['bazi', 'ziwei', 'astrology'].includes(artId) ? 'mingpan' : 'zhanwen';
    const rep = parseReport(full, kind2);
    // 六亲事实校验与修正（同非流式路径）
    const relErrs = verifyRelatives(artId, resultRaw, rep);
    if (relErrs.length && relErrs.length <= 6) {
      console.warn('[ai/stream] 六亲表述矛盾，定向修正:', relErrs.join('；'));
      const fixed = await fixFamilyRelatives(artId, resultRaw, rep, relErrs);
      if (fixed) rep.family = fixed as any;
    } else if (relErrs.length > 6) {
      console.warn('[ai/stream] 六亲校验异常项过多（' + relErrs.length + ' 条，疑误报），跳过修正:', relErrs.slice(0, 3).join('；'));
    }
    const sections = parseSections(full);
    const truncated = lastFinishReason === 'length';
    // 质量门槛：ok → 报告回写入库；poor/截断 → 不入库 + fail 留档
    if (rep.quality === 'ok' && !truncated) {
      attachReport(recId, rep, 'ok');
    } else {
      const reason = truncated ? '输出截断（finish_reason=length）' : '质量评分未达标';
      markAiFailed(recId, artId, kind2, reason, full.slice(0, 4000));
    }
    res.write(`data: ${JSON.stringify({ type: 'done', report: rep, sections, full, truncated, quality: rep.quality || 'ok' })}\n\n`);
    res.end();
  } catch (e: any) {
    if (e.message === 'AI_UNCONFIGURED') {
      // 流已开始则发送错误事件；否则返回 503
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ type: 'error', code: 'AI_UNCONFIGURED', message: '未配置 AI 服务' })}\n\n`);
        res.end();
      } else {
        res.status(503).json({ error: 'AI_UNCONFIGURED' });
      }
      return;
    }
    // 透传服务商 HTTP 错误码，前端给专门引导
    const mapped = mapLlmError(e);
    if (mapped) {
      console.error('[ai/stream]', e.message);
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ type: 'error', code: mapped.code, message: mapped.message })}\n\n`);
        res.end();
      } else {
        res.status(502).json({ error: mapped.code, message: mapped.message });
      }
      return;
    }
    console.error('[ai/stream]', e);
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ type: 'error', code: 'AI_FAILED', message: 'AI 解读暂未应机' })}\n\n`);
      res.end();
    } else {
      res.status(502).json({ error: 'AI_FAILED' });
    }
  }
});


// 报告解析：按两套 Schema 归一化（命盘类/占问类），字段缺失兜底
// ─── Step1 盘面解析缓存 ───
// 同一 divineId + 同一问题复用同一份盘面解析：多次解读的输入一致 → 输出不再互相矛盾
// （Step1 每次调用结果都不同是「一会严格一会宽松」的主因之一）
// 键含日期：prompt 注入了【当前时间 · 事实】，跨日/跨年复用会给出过期的"现在"——按天隔离
const step1Cache = new Map<string, string>();
const STEP1_CACHE_MAX = 300;
async function getStep1(divineId: string, artId: string, question: string, resultRaw: unknown, profile: unknown): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  const key = divineId + '|' + day + '|' + (question || '');
  const hit = step1Cache.get(key);
  if (hit) return hit;
  try {
    const text = await chatOnce(buildStep1Messages(artId, question, resultRaw, profile));
    if (step1Cache.size > STEP1_CACHE_MAX) step1Cache.clear();
    step1Cache.set(key, text);
    return text;
  } catch (e: any) {
    console.warn('[ai] Step1 盘面解析失败，降级为单步模式:', e.message);
    return '';
  }
}


export default router;