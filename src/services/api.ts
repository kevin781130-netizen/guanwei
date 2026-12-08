import { readLocale, translateText } from '@/i18n/locale';
import type { QuestionCategory, Spread, DrawnCard } from '@/types';
import type { InterpretationResult } from '@core/engine/tarotEngine';

// 开发环境直连后端（规避 proxy/IPv6 组合的 SSE 不确定性）；生产同域 /api
const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) || '/api';

// 云同步 token（登录后 localStorage 会话中保存）：所有需要归属校验的请求带上，
// 后端有 token 即以 token 解析用户，堵「自报 username」越权（H-NEW1 修复）
function authHeaders(username?: string): Record<string, string> {
  try {
    const sess = JSON.parse(localStorage.getItem('guanwei_session') || 'null');
    if (sess?.token) return { 'X-Guanwei-Token': sess.token };
    // 本地占位账号（未注册）：带上起占时下发的 claimToken，后端据此校验归属
    const claim = (username && claimTokenOf(username)) || claimTokenOf(sess?.username || '') || currentClaimToken();
    if (claim) return { 'X-Guanwei-Token': claim };
  } catch { /* ignore */ }
  return {};
}

/** 当前生效的占位账号凭据（单机本地流程通常只有一个） */
function currentClaimToken(): string {
  try { return localStorage.getItem(CLAIM_CURRENT_KEY) || ''; } catch { return ''; }
}
// 诊断：全局暴露当前 API 基址
if (typeof window !== 'undefined') { (window as any).__API_BASE__ = API_BASE; }
console.log('[观微] API_BASE =', API_BASE);

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${endpoint}`, {
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
      ...options.headers,
    },
    ...options,
  });
  
  if (!res.ok) {
    throw new Error(`API Error: ${res.status}`);
  }
  
  return res.json();
}

export const api = {
  health: () => request<{ status: string; timestamp: number }>('/health'),
  
  tarot: {
    getCards: () => request<{ cards: any[] }>('/tarot/cards'),
    
    getSpreads: () => request<{ spreads: Spread[] }>('/tarot/spreads'),
    
    draw: (spreadId: string, customSpread?: Spread) => request<{ cards: DrawnCard[]; spread: Spread }>('/tarot/draw', {
      method: 'POST',
      body: JSON.stringify({ spreadId, customSpread }),
    }),
    
    interpret: (cards: DrawnCard[], spread: Spread, question: string, category: QuestionCategory) => 
      request<InterpretationResult>('/tarot/interpret', {
        method: 'POST',
        body: JSON.stringify({ cards, spread, question, category }),
      }),
    
    analyze: (question: string, category?: string) => request('/tarot/analyze', {
      method: 'POST',
      body: JSON.stringify({ question, category }),
    }),
    
    streamInterpret: (
      cards: DrawnCard[],
      spread: Spread,
      question: string,
      category: QuestionCategory,
      onEvent: (event: any) => void,
      onDone: () => void,
      onError?: (error: Error) => void
    ) => {
      const eventSource = new EventSource(`${API_BASE}/tarot/interpret/stream`);
      
      const postData = async () => {
        try {
          const res = await fetch(`${API_BASE}/tarot/interpret/stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cards, spread, question, category }),
          });
          
          const reader = res.body?.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          
          if (!reader) {
            onError?.(new Error('无法读取响应'));
            return;
          }
          
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n\n');
            buffer = lines.pop() || '';
            
            for (const line of lines) {
              if (line.startsWith('data: ')) {
                const data = line.slice(6);
                if (data === '[DONE]') {
                  onDone();
                  return;
                }
                try {
                  const parsed = JSON.parse(data);
                  onEvent(parsed);
                } catch (e) {
                  console.error('解析SSE数据失败:', e);
                }
              }
            }
          }
          onDone();
        } catch (e: any) {
          onError?.(e);
        }
      };
      
      postData();
      
      return () => {
        eventSource.close();
      };
    },
  },
};

// AI 解读客户端

export interface AIInterpretSection { title: string; content: string }

export interface AIInterpretResult {
  provider?: string;
  sections: AIInterpretSection[];
}

export interface AIReport {
  kind: 'mingpan' | 'zhanwen';
  title: string;
  overview: string;
  rawReading: { summary: string; keyPoints: string[] };
  character?: { summary: string; traits: { name: string; desc: string }[]; coreConflict?: string; emotion?: string };
  family?: { background?: string; parents?: string; imprint?: string };
  mind?: { action?: string; pattern?: string; growth?: string };
  lifeStages?: { stage: string; age: string; summary: string }[];
  career?: { summary: string; direction: string; advice: string };
  love?: { summary: string; advice: string };
  wealth?: { summary: string; advice: string };
  health?: { summary: string; advice: string };
  situation?: string;
  trend?: string;
  timing?: string;
  advice: string;
  conclusion: string;
  disclaimer: string;
  suitability?: { suitable: boolean | 'partial'; note: string; suggestion: string };
  chapters?: { skill: string; content: string }[];  // 兼容旧结构
  extraSections?: { skill: string; content: string }[];  // AI 自定义字段兜底
}

/**
 * 流式 AI 解读：POST /api/ai/interpret/stream
 * onEvent: 收到字符块；onDone: 结束（含结构化 sections）；onError: 失败
 */
export async function aiInterpretStream(
  params: { artId: string; divineId?: string; username?: string; question?: string; resultRaw?: unknown; semantic?: unknown; profile?: unknown; reportMode?: boolean; inputs?: unknown; fit?: { suitable: boolean | 'partial'; reason: string; suggestion: string } },
  onEvent: (char: string) => void,
  onDone: (sections: AIInterpretSection[], full: string, report?: AIReport, truncated?: boolean, quality?: 'ok' | 'poor') => void,
  onError?: (code: string, message: string) => void,
): Promise<void> {
  let timeoutTimer: ReturnType<typeof setInterval> | null = null;
  // 终态防重：error/done 只生效第一次，防止「超时/错误后流才结束」时兜底回调把错误状态覆盖成 done、再把原始文字当结果展示
  let settled = false;
  const controller = new AbortController();
  const fail = (code: string, message: string) => {
    if (settled) return;
    settled = true;
    onError?.(code, message);
  };
  try {
    const res = await fetch(API_BASE + '/ai/interpret/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(params),
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      fail(err.error || 'AI_HTTP_' + res.status, err.message || 'AI 解读暂未应机');
      return;
    }
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let firstByteAt = 0;
    if (!reader) {
      fail('NO_STREAM', '无法读取响应');
      return;
    }
    // 超时从「收到首个字节」起算（两步管线 Step1 为非流式，首字节前可能等待 30-120 秒，不能误判超时）
    timeoutTimer = setInterval(() => {
      if (firstByteAt && Date.now() - firstByteAt > 180000) {
        if (timeoutTimer) clearInterval(timeoutTimer);
        controller.abort();
        fail('STREAM_TIMEOUT', 'AI 生成逾时，请重试');
      }
    }, 5000);
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!firstByteAt) firstByteAt = Date.now();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6);
        try {
          const data = JSON.parse(payload);
          if (data.type === 'char') onEvent(data.char);
          else if (data.type === 'done') {
            if (settled) continue;
            settled = true;
            onDone(data.sections || [], data.full || '', data.report, data.truncated === true, data.quality === 'poor' ? 'poor' : 'ok');
          }
          else if (data.type === 'error') fail(data.code, data.message);
        } catch { /* 忽略 */ }
      }
    }
    if (timeoutTimer) clearInterval(timeoutTimer);
    // 流正常结束但未收到 done 事件 → 视为结束（useAIInterpret 以 flag 防重）
    if (!settled) {
      settled = true;
      onDone([], '', undefined, false, 'ok');
    }
  } catch (e: any) {
    if (timeoutTimer) clearInterval(timeoutTimer);
    if (e?.name === 'AbortError') return; // 主动超时中止，错误已由 fail 上报
    console.error('[观微 AI] 流式调用异常:', e);
    fail('NETWORK', e?.message || '网络异常');
  }
}

// 解读报告导出（Markdown 下载）
// 解读报告导出（Markdown 下载）
// ===== 排盘（v6：后端计算 + 入库） =====
export interface DivineResult {
  ok: boolean;
  divineId: string;
  resultRaw: unknown;
  display?: unknown;
  /** 起占建档返回的 claimToken（本地占位账号注册升级用，L-NEW1） */
  claimToken?: string;
}

export async function apiDivine(username: string, artId: string, inputs: unknown, profile?: unknown, question?: string, _profileId?: string): Promise<DivineResult> {
  const res = await fetch(API_BASE + '/divine', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(username) },
    body: JSON.stringify({ username, artId, inputs, profile, question }),
  });
  if (!res.ok) {
    let msg = '推演未应机';
    try { const e = await res.json(); msg = e.message || e.error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  const data = await res.json();
  // L-NEW1 闭环：后端在「本次新建占位账号」时下发 claimToken（仅此一次），
  // 保存到本地，供之后在 app 内注册时升级该占位账号（否则注册接口拒绝、拿不到云同步 token）
  if (data?.claimToken) saveClaimToken(username, String(data.claimToken));
  return data;
}

const CLAIM_KEY = (name: string) => 'guanwei_claim_' + name;
const CLAIM_CURRENT_KEY = 'guanwei_claim_current';

/** 保存/读取占位账号认领凭据（仅本地持有，随注册一次性使用） */
export function saveClaimToken(username: string, token: string): void {
  try {
    localStorage.setItem(CLAIM_KEY(username), token);
    localStorage.setItem(CLAIM_CURRENT_KEY, token);   // 供无 username 上下文的请求（如 AI 解读）回退使用
  } catch { /* ignore */ }
}
export function claimTokenOf(username: string): string {
  try { return localStorage.getItem(CLAIM_KEY(username)) || ''; } catch { return ''; }
}
export function clearClaimToken(username: string): void {
  try {
    localStorage.removeItem(CLAIM_KEY(username));
    if (localStorage.getItem(CLAIM_CURRENT_KEY) === localStorage.getItem(CLAIM_KEY(username))) localStorage.removeItem(CLAIM_CURRENT_KEY);
  } catch { /* ignore */ }
}

export interface DivineHistoryItem {
  divineId: string;
  artId: string;
  question: string | null;
  createdAt: number;
  hasReport: boolean;
  status: string;
}

export async function apiDivineHistory(username: string, page = 1, pageSize = 20, profileId?: string): Promise<{ list: DivineHistoryItem[]; total: number }> {
  const res = await fetch(API_BASE + '/divine?username=' + encodeURIComponent(username) + '&page=' + page + '&pageSize=' + pageSize + (profileId ? '&profileId=' + encodeURIComponent(profileId) : ''), { headers: authHeaders(username) });
  if (!res.ok) return { list: [], total: 0 };
  return res.json();
}

export async function apiDivineDetail(id: string, username: string): Promise<Record<string, unknown> | null> {
  const res = await fetch(API_BASE + '/divine/' + id + '?username=' + encodeURIComponent(username), { headers: authHeaders(username) });
  if (!res.ok) return null;
  return res.json();
}

export async function apiDivineDelete(id: string, username: string): Promise<boolean> {
  const res = await fetch(API_BASE + '/divine/' + id + '?username=' + encodeURIComponent(username), { method: 'DELETE', headers: authHeaders(username) });
  return res.ok;
}

export function downloadReport(report: AIReport, artName: string, question: string): void {
  const lines = [
    '# ' + report.title,
    '',
    '> 术别：' + artName + '　·　所问：' + (question || '（未书，心念已至）'),
    '',
    '## 总述',
    '',
    report.overview,
    '',
    ...(report.chapters || []).flatMap(c => ['## ' + (c.skill || '参详'), '', c.content, '']),
    '## 结语',
    '',
    report.conclusion,
    '',
    '---',
    report.disclaimer,
  ];
  const locale = readLocale();
  // Preserve the original player question verbatim when exporting.
  const body = lines.map((line, index) => index === 2 ? translateText('> 术别：' + artName + '　·　所问：', locale) + (question || translateText('（未书，心念已至）', locale)) : translateText(line, locale)).join('\n');
  const blob = new Blob(['\uFEFF' + body], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = translateText(report.title || '观微报告', locale) + '.md';
  a.click();
  URL.revokeObjectURL(url);
}

export async function aiProviderStatus(): Promise<{ providers: { id: string; label: string; configured: boolean; model: string }[]; active: string | null }> {
  const res = await fetch(API_BASE + '/ai/providers');
  return res.ok ? res.json() : { providers: [], active: null };
}

// ===== 时辰反推（时辰未知时依关键事件推断最吻合时辰） =====
export interface HourInferHit { year: number; text: string; reason: string }
export interface HourInferCandidate { hourIndex: number; hourGZ: string; shichen: string; score: number; hits: HourInferHit[] }
export interface HourInferResult {
  best: HourInferCandidate;
  candidates: HourInferCandidate[];
  chart: { yearGZ: string; monthGZ: string; dayGZ: string };
  note: string;
}

export async function apiHourInfer(params: {
  y: number; m: number; d: number;
  gender: '男' | '女';
  location?: { lng: number; lat: number; province?: string; city?: string; district?: string } | null;
  events: { year: number; text: string }[];
}): Promise<HourInferResult> {
  const res = await fetch(API_BASE + '/hour-infer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    let msg = '推演未应机';
    try { const e = await res.json(); msg = e.message || e.error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json();
}


// ORACLE TEMPLE：只传问题、档案 ID 和幂等键；所有术数计算在服务端。
// 不走匿名 claimToken 回退，避免误用另一个账号的本地凭据。

export type OracleNpcRole = 'ritual-guide' | 'school-interpreter' | 'synthesis-oracle';
export interface OracleNpcDialogueRequest {
  npcRole: OracleNpcRole;
  playerMessage: string;
  artId?: string;
}
export interface OracleNpcDialogue {
  npcRole: OracleNpcRole;
  artId?: string;
  speaker: string;
  text: string;
  emotion: 'calm' | 'mysterious' | 'warm' | 'serious';
  delivery: 'measured' | 'whisper' | 'warm' | 'firm';
  choices: string[];
  references: OracleEvidenceRef[];
}

export interface OracleEvidenceRef { artId: string; field: string; value: string }
export interface OracleReport {
  title: string;
  overview: string;
  schoolFindings: { artId: string; artName: string; role: string; finding: string; evidence: string[] }[];
  agreements: string[];
  disagreements: string[];
  advice: { action: string; rationale: string }[];
  conclusion: string;
  disclaimer: string;
  generation?: { attempts: number; corrections: number };
  verification?: { version: 1; scope: 'citations_only'; overview: OracleEvidenceRef[]; schools: { artId: string; refs: OracleEvidenceRef[] }[]; agreements: OracleEvidenceRef[][]; disagreements: OracleEvidenceRef[][]; advice: OracleEvidenceRef[][]; conclusion: OracleEvidenceRef[] };
}
export interface OracleRunRequest {
  question: string;
  profileId: string;
  maxStages: number;
  requestId: string;
}
type OracleStageStatus = 'pending' | 'running' | 'completed' | 'failed';
export interface OracleRecovery { kind: 'chart' | 'adaptive' | 'interpretation'; revision: string }
export interface OracleRun {
  id: string;
  profileId: string;
  ritualAt: string;
  plan: import('@core/engine/ritualPlanner').RitualPlan;
  status: OracleStageStatus | 'no_stages';
  stages: { stage: import('@core/engine/ritualPlanner').RitualStage; status: OracleStageStatus; resultRaw: unknown; failureCode: string | null }[];
  canResume: boolean;
  blocked: boolean;
  recovery?: OracleRecovery | null;
  aiInterpretation: { status: OracleStageStatus; report: OracleReport | null; failureCode: string | null };
}

export class OracleApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = 'OracleApiError';
  }
}

async function oracleFetch(path: string, token: string, body?: object, routeBase = '/oracle') {
  if (!token) throw new OracleApiError(401, 'AUTH_REQUIRED', '请重新入馆取得服务端凭据。');
  const res = await fetch(API_BASE + routeBase + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Guanwei-Token': token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new OracleApiError(res.status, data?.error || 'ORACLE_HTTP_ERROR', data?.message || '仪式请求失败（' + res.status + '）。');
  return data;
}
async function oracleRequest(path: string, token: string, body?: object): Promise<OracleRun> {
  const data = await oracleFetch(path, token, body);
  if (!data?.ok || typeof data.ritual?.id !== 'string' || !data.ritual.aiInterpretation) {
    throw new OracleApiError(502, 'ORACLE_BAD_RESPONSE', '仪式响应不完整，请查询原记录或重试原请求。');
  }
  return data.ritual as OracleRun;
}
export interface OracleHistoryItem {
  id: string;
  profileId: string;
  ritualAt: string;
  question: string;
  schools: string[];
  status: OracleRun['status'];
  aiStatus: OracleStageStatus;
}
export interface OracleHistoryPage {
  page: number;
  hasMore: boolean;
  items: OracleHistoryItem[];
}
export const apiOracle = {
  async history(token: string, page = 1): Promise<OracleHistoryPage> {
    const data = await oracleFetch('/runs?page=' + encodeURIComponent(page), token);
    if (!data?.ok || !Array.isArray(data.items) || data.page !== page || typeof data.hasMore !== 'boolean') {
      throw new OracleApiError(502, 'ORACLE_BAD_RESPONSE', '仪式目录响应不完整。');
    }
    return { page: data.page, hasMore: data.hasMore, items: data.items };
  },
  run: (token: string, input: OracleRunRequest) => oracleRequest('/run', token, input),
  read: (token: string, id: string) => oracleRequest('/runs/' + encodeURIComponent(id), token),
  resume: (token: string, id: string) => oracleRequest('/runs/' + encodeURIComponent(id) + '/resume', token, {}),
  recover: (token: string, id: string, recovery: OracleRecovery) => oracleRequest('/runs/' + encodeURIComponent(id) + '/recover', token, { ...recovery, confirm: true }),
  async dialogue(token: string, id: string, input: OracleNpcDialogueRequest): Promise<OracleNpcDialogue> {
    const data = await oracleFetch(
      '/runs/' + encodeURIComponent(id) + '/dialogue',
      token,
      input,
      '/game/v1/oracle',
    );
    const value = data?.dialogue;
    if (!data?.ok || !value || typeof value.speaker !== 'string' || typeof value.text !== 'string'
      || !['ritual-guide', 'school-interpreter', 'synthesis-oracle'].includes(value.npcRole)
      || !['calm', 'mysterious', 'warm', 'serious'].includes(value.emotion)
      || !['measured', 'whisper', 'warm', 'firm'].includes(value.delivery)
      || !Array.isArray(value.choices) || !Array.isArray(value.references)) {
      throw new OracleApiError(502, 'ORACLE_BAD_RESPONSE', 'NPC 对话响应不完整，请稍后重试。');
    }
    return value as OracleNpcDialogue;
  },
  interpret: (token: string, id: string, retry = false) => oracleRequest('/runs/' + encodeURIComponent(id) + '/interpret', token, { retry }),
};
