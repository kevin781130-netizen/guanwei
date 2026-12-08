import { chartCalc, CHART_ARTS } from '../../../shared/core/engine/chart.js';
import { buildReportMessages, buildStep1Messages, buildStep2Messages, MINGPAN_TEMPLATE } from '../services/promptBuilder.js';
import { activeProvider, chatOnce, chatStream } from '../services/llmProvider.js';
import { verifyRelatives, fixFamilyRelatives } from '../services/relativesCheck.js';
import { orchestrateZiweiDeep } from '../services/orchestrator.js';
import { parseReport, parseSections, mapLlmError, type AIReportNormalized } from '../services/aiReport.js';
import type { DivinationRepository, DivineRecord } from '../services/persistence/divinationRepository.js';
import type { UserRow } from '../services/persistence/userRepository.js';
import type { WorkerEnv } from './http.js';
import { json, fail } from './http.js';

const MINGPAN_ARTS = ['bazi', 'ziwei', 'astrology'];
const step1Cache = new Map<string, string>();
const MAX_STEP1_CACHE = 300;
const MAX_REPORT_CHARS = 512 * 1024;
type ChartContext = { record: DivineRecord; question: string; kind: 'mingpan' | 'zhanwen'; fit?: { suitable: boolean | 'partial'; reason: string; suggestion: string }; semantic?: unknown };
function plainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function reportKind(artId: string): 'mingpan' | 'zhanwen' {
  return MINGPAN_ARTS.includes(artId) ? 'mingpan' : 'zhanwen';
}
function fitInput(value: unknown): ChartContext['fit'] {
  if (!plainObject(value) || !['true', 'false', 'partial'].includes(String(value.suitable))) return undefined;
  if (typeof value.reason !== 'string') return undefined;
  return {
    suitable: value.suitable === true || value.suitable === 'true' ? true : value.suitable === 'partial' ? 'partial' : false,
    reason: value.reason.slice(0, 1000),
    suggestion: typeof value.suggestion === 'string' ? value.suggestion.slice(0, 1000) : '',
  };
}
async function resolveChart(divinations: DivinationRepository, owner: UserRow, body: Record<string, any>): Promise<{ context?: ChartContext; response?: Response }> {
  const artId = typeof body.artId === 'string' ? body.artId : '';
  if (!CHART_ARTS.includes(artId as any)) return { response: fail(400, 'BAD_ART_ID') };
  if (body.question !== undefined && (typeof body.question !== 'string' || body.question.length > 300)) return { response: fail(400, 'BAD_QUESTION') };
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  let record: DivineRecord | null;
  if (body.divineId !== undefined && body.divineId !== null && body.divineId !== '') {
    if (typeof body.divineId !== 'string' || body.divineId.length > 160) return { response: fail(400, 'BAD_DIVINE_ID') };
    record = await divinations.getDivination(owner.username, body.divineId);
    if (!record) return { response: fail(404, 'DIVINE_NOT_FOUND') };
    if (record.artId !== artId) return { response: fail(409, 'DIVINE_ART_MISMATCH') };
  } else {
    if (!plainObject(body.inputs)) return { response: fail(400, 'DIVINE_REQUIRED') };
    const profileId = typeof body.profileId === 'string' ? body.profileId : 'main';
    if (!profileId.trim() || profileId.length > 100) return { response: fail(400, 'BAD_PROFILE_ID') };
    const profile = profileId === 'main' ? owner.profile : owner.samples.find(s => s.id === profileId)?.profile;
    if (!profile) return { response: fail(404, 'PROFILE_NOT_FOUND') };
    let resultRaw: unknown;
    try { resultRaw = chartCalc(artId, body.inputs); }
    catch { return { response: fail(400, 'DIVINE_FAILED', '起占参数不合法，无法重算盘面') }; }
    record = await divinations.createDivination({
      username: owner.username, artId, kind: reportKind(artId), question: question || undefined,
      profileId, profile, params: body.inputs, resultRaw,
    });
  }
  return { context: {
    record, question: question || record.question || '', kind: reportKind(artId),
    ...(fitInput(body.fit) ? { fit: fitInput(body.fit) } : {}),
    ...(body.semantic === undefined ? {} : { semantic: body.semantic }),
  } };
}
async function getStep1(context: ChartContext, signal: AbortSignal): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  const key = context.record.id + '|' + day + '|' + context.question;
  const cached = step1Cache.get(key);
  if (cached) return cached;
  try {
    const text = await chatOnce(buildStep1Messages(context.record.artId, context.question, context.record.resultRaw, context.record.profile), { signal });
    if (step1Cache.size >= MAX_STEP1_CACHE) step1Cache.clear();
    step1Cache.set(key, text);
    return text;
  } catch (error) {
    if (signal.aborted) throw new Error('AI_ABORTED');
    // Preserve the established two-step fallback: Step 1 failure falls back to the full report prompt.
    return '';
  }
}
async function finalizeReport(
  divinations: DivinationRepository,
  context: ChartContext,
  full: string,
  finishReason: string | null,
  signal: AbortSignal,
): Promise<{ report: AIReportNormalized; sections: { title: string; content: string }[]; truncated: boolean; quality: 'ok' | 'poor' }> {
  if (signal.aborted) throw new Error('AI_ABORTED');
  const report = parseReport(full, context.kind);
  const errors = verifyRelatives(context.record.artId, context.record.resultRaw, report);
  if (errors.length > 0 && errors.length <= 6) {
    const corrected = await fixFamilyRelatives(context.record.artId, context.record.resultRaw, report, errors, { signal });
    if (corrected && plainObject(corrected)) report.family = corrected as AIReportNormalized['family'];
  }
  const truncated = finishReason === 'length' || finishReason === 'MAX_TOKENS';
  const quality: 'ok' | 'poor' = report.quality === 'ok' && !truncated ? 'ok' : 'poor';
  if (quality === 'ok') {
    if (!await divinations.attachReport(context.record.username, context.record.id, report, 'ok')) throw new Error('DIVINE_WRITE_CONFLICT');
  } else {
    const reason = truncated ? '输出截断（finish_reason=length）' : '质量评分未达标';
    if (!await divinations.markAiFailed(context.record.username, context.record.id, context.record.artId, context.kind, reason)) throw new Error('DIVINE_WRITE_CONFLICT');
  }
  return { report, sections: parseSections(full), truncated, quality };
}
function aiError(error: unknown): { status: number; code: string; message: string } {
  const message = error instanceof Error ? error.message : '';
  if (message === 'AI_UNCONFIGURED') return { status: 503, code: message, message: '未配置 AI 服务，请设置服务端 Provider 与 Key' };
  if (message === 'AI_ABORTED') return { status: 408, code: message, message: 'AI 请求已取消' };
  if (message === 'AI_RESPONSE_TOO_LARGE') return { status: 502, code: message, message: 'AI 输出超过大小限制' };
  if (message === 'DIVINE_WRITE_CONFLICT') return { status: 409, code: message, message: '排盘记录已变化，请重新解读' };
  const mapped = mapLlmError(error);
  if (mapped) return { status: 502, code: mapped.code, message: mapped.message };
  return { status: 502, code: 'AI_FAILED', message: 'AI 解读暂未应机' };
}
export async function aiRoute(
  request: Request,
  env: WorkerEnv,
  divinations: DivinationRepository,
  owner: UserRow,
  path: string[],
  body: Record<string, any>,
): Promise<Response> {
  if (env.GUANWEI_ENABLE_AI !== 'true' || !activeProvider()) return fail(503, 'AI_UNCONFIGURED');
  const resolved = await resolveChart(divinations, owner, body);
  if (!resolved.context) return resolved.response || fail(400, 'BAD_REQUEST');
  const context = resolved.context;
  if (path.length === 2 && path[1] === 'stream') {
    const abort = new AbortController();
    const onRequestAbort = () => abort.abort();
    request.signal.addEventListener('abort', onRequestAbort, { once: true });
    if (request.signal.aborted) abort.abort();
    let cancelled = false;
    const encoder = new TextEncoder();
    const send = (controller: ReadableStreamDefaultController<Uint8Array>, value: unknown) => {
      if (cancelled || abort.signal.aborted) return;
      controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\n\n'));
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        void (async () => {
          send(controller, { type: 'start', provider: activeProvider()?.id });
          try {
            const step1 = await getStep1(context, abort.signal);
            const messages = step1
              ? buildStep2Messages(context.record.artId, context.question, context.record.resultRaw, step1, context.record.profile, context.semantic, context.fit)
              : buildReportMessages(context.record.artId, context.question, context.record.resultRaw, context.record.profile, context.semantic, context.fit);
            let full = '';
            let finishReason: string | null = null;
            for await (const chunk of chatStream(messages, { signal: abort.signal, onFinishReason: reason => { finishReason = reason; } })) {
              if (abort.signal.aborted) throw new Error('AI_ABORTED');
              full += chunk;
              if (full.length > MAX_REPORT_CHARS) throw new Error('AI_RESPONSE_TOO_LARGE');
              send(controller, { type: 'char', char: chunk });
            }
            const result = await finalizeReport(divinations, context, full, finishReason, abort.signal);
            send(controller, { type: 'done', report: result.report, sections: result.sections, full, truncated: result.truncated, quality: result.quality });
          } catch (error) {
            if (!abort.signal.aborted) {
              const mapped = aiError(error);
              send(controller, { type: 'error', code: mapped.code, message: mapped.message });
            }
          } finally {
            request.signal.removeEventListener('abort', onRequestAbort);
            if (!cancelled) controller.close();
          }
        })();
      },
      cancel() {
        cancelled = true;
        abort.abort();
        request.signal.removeEventListener('abort', onRequestAbort);
      },
    });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' } });
  }
  if (path.length !== 1) return fail(404, 'API_NOT_FOUND');
  const abort = new AbortController();
  const onRequestAbort = () => abort.abort();
  request.signal.addEventListener('abort', onRequestAbort, { once: true });
  try {
    if (request.signal.aborted) abort.abort();
    const signal = abort.signal;
    let full: string;
    let orchestrated = false;
    if (body.orchestrate === 'ziwei-deep' && context.record.artId === 'ziwei') {
      const result = await orchestrateZiweiDeep(context.record.resultRaw, context.question, MINGPAN_TEMPLATE, (context.record.profile as any)?.gender, { signal });
      full = result.full;
      orchestrated = true;
    } else {
      const step1 = await getStep1(context, signal);
      const messages = step1
        ? buildStep2Messages(context.record.artId, context.question, context.record.resultRaw, step1, context.record.profile, context.semantic, context.fit)
        : buildReportMessages(context.record.artId, context.question, context.record.resultRaw, context.record.profile, context.semantic, context.fit);
      full = await chatOnce(messages, { signal });
    }
    if (full.length > MAX_REPORT_CHARS) throw new Error('AI_RESPONSE_TOO_LARGE');
    const result = await finalizeReport(divinations, context, full, null, signal);
    if (result.quality !== 'ok') return fail(502, 'AI_REPORT_INVALID', 'AI 输出不符合报告结构，请重试');
    return json({ provider: activeProvider()?.id, report: result.report, sections: result.sections, ...(orchestrated ? { orchestrated: true } : {}) });
  } catch (error) {
    const mapped = aiError(error);
    return fail(mapped.status, mapped.code, mapped.message);
  } finally {
    request.signal.removeEventListener('abort', onRequestAbort);
  }
}
