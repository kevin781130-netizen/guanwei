// LLM Provider 适配层：Gemini / Groq / DeepSeek / Qwen / 自定义 OpenAI 兼容端点
// Key 只存服务端环境变量，绝不进入前端

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type ProviderId = 'gemini' | 'groq' | 'deepseek' | 'qwen' | 'custom';

interface ProviderConfig {
  id: ProviderId;
  label: string;
  keyEnv: string;
  endpoint?: string;
  modelEnv?: string;
  defaultModel: string;
  // OpenAI 兼容（chat/completions）还是 Google 格式
  kind: 'openai' | 'google';
}

const PROVIDERS: ProviderConfig[] = [
  { id: 'gemini', label: 'Gemini', keyEnv: 'LLM_GEMINI_KEY', modelEnv: 'LLM_GEMINI_MODEL', defaultModel: 'gemini-2.0-flash', kind: 'google' },
  { id: 'groq', label: 'Groq', keyEnv: 'LLM_GROQ_KEY', modelEnv: 'LLM_GROQ_MODEL', defaultModel: 'llama-3.3-70b-versatile', kind: 'openai', endpoint: 'https://api.groq.com/openai/v1/chat/completions' },
  { id: 'deepseek', label: 'DeepSeek', keyEnv: 'LLM_DEEPSEEK_KEY', modelEnv: 'LLM_DEEPSEEK_MODEL', defaultModel: 'deepseek-chat', kind: 'openai', endpoint: 'https://api.deepseek.com/v1/chat/completions' },
  { id: 'qwen', label: '通义千问', keyEnv: 'LLM_QWEN_KEY', modelEnv: 'LLM_QWEN_MODEL', defaultModel: 'qwen-turbo', kind: 'openai', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions' },
  { id: 'custom', label: '自定义端点', keyEnv: 'LLM_CUSTOM_KEY', modelEnv: 'LLM_CUSTOM_MODEL', defaultModel: 'gpt-4o-mini', kind: 'openai' },
];

export function activeProvider(): ProviderConfig | null {
  const env = process.env.LLM_PROVIDER as ProviderId | undefined;
  if (env) {
    const p = PROVIDERS.find(x => x.id === env);
    if (p && process.env[p.keyEnv]) return p;
  }
  // 自动探测：第一个有 Key 的 Provider
  return PROVIDERS.find(p => process.env[p.keyEnv]) || null;
}

export function providerStatus(): { id: string; label: string; configured: boolean; model: string }[] {
  return PROVIDERS.map(p => ({
    id: p.id,
    label: p.label,
    configured: !!process.env[p.keyEnv],
    model: process.env[p.modelEnv || ''] || p.defaultModel,
  }));
}

interface RequestLimits { signal?: AbortSignal; maxTokens?: number }
async function callOpenAI(cfg: ProviderConfig, messages: ChatMessage[], stream: boolean, limits: RequestLimits = {}): Promise<Response> {
  const endpoint = cfg.endpoint || process.env.LLM_CUSTOM_ENDPOINT || 'https://api.openai.com/v1/chat/completions';
  return fetch(endpoint, {
    signal: limits.signal,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + process.env[cfg.keyEnv],
    },
    body: JSON.stringify({
      model: process.env[cfg.modelEnv || ''] || cfg.defaultModel,
      messages,
      stream,
      // 温度：偏低以保证解读稳定自洽（同一盘面多次解读不互相矛盾、不编造盘面事实）；留有余地避免呆板
      temperature: Number(process.env.LLM_TEMPERATURE || 0.35),
      // 输出上限：长报告（原始解读+性格+阶段+三域+建议）约需 3-6K tokens
      max_tokens: limits.maxTokens ?? Number(process.env.LLM_MAX_TOKENS || 8192),
      // 关闭思考模式：pro 模型默认思考，reasoning_content 会占满输出预算导致正文截断（finish_reason: length）
      ...(cfg.id === 'deepseek' ? { thinking: { type: 'disabled' } } : {}),
      // 强制 JSON 输出（DeepSeek/Groq/Qwen 及 OpenAI 兼容端点均支持）
      response_format: { type: 'json_object' },
    }),
  });
}

async function callGoogle(cfg: ProviderConfig, messages: ChatMessage[], stream: boolean, limits: RequestLimits = {}): Promise<Response> {
  const model = process.env[cfg.modelEnv || ''] || cfg.defaultModel;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
  // 合并 messages 为 Google 格式：system → systemInstruction，其余 → contents
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
  const contents = messages.filter(m => m.role !== 'system').map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  return fetch(endpoint, {
    signal: limits.signal,
    method: 'POST',
    // API Key 用 header 传递（原 ?key= 会进入 URL、代理日志与错误对象）
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': String(process.env[cfg.keyEnv] || '') },
    body: JSON.stringify({
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents,
      generationConfig: { temperature: 0.8, responseMimeType: 'application/json', ...(limits.maxTokens === undefined ? {} : { maxOutputTokens: limits.maxTokens }) },
    }),
  });
}

// 瞬时错误重试（429/5xx/网络），最多 2 次
async function waitRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('AI_ABORTED');
  await new Promise<void>((resolve, reject) => {
    const finish = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new Error('AI_ABORTED')); };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

// Transient upstream failures retry at most twice. A disconnected client never starts another attempt.
async function withRetry<T>(fn: () => Promise<T>, label: string, signal?: AbortSignal): Promise<T> {
  let lastErr: any;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) throw new Error('AI_ABORTED');
    try {
      return await fn();
    } catch (e: any) {
      if (signal?.aborted || e?.name === 'AbortError') throw new Error('AI_ABORTED');
      lastErr = e;
      if (!/AI_HTTP_(429|5\d\d)/.test(e?.message || '')) throw e;
      if (attempt < 2) {
        console.warn('[llm] ' + label + ' 第 ' + (attempt + 1) + ' 次失败(' + e.message + ')，重试…');
        await waitRetry(1500 * (attempt + 1), signal);
      }
    }
  }
  throw lastErr;
}

// Bounded non-streaming path for Oracle. Keep legacy stream and retry semantics unchanged.
export interface BoundedChatOptions {
  timeoutMs: number;
  maxTokens: number;
  maxResponseBytes: number;
}

export async function chatOnceBounded(messages: ChatMessage[], options: BoundedChatOptions): Promise<string> {
  const cfg = activeProvider();
  if (!cfg) throw new Error('AI_UNCONFIGURED');
  // Explicit custom endpoint is mandatory for the private Oracle payload.
  if (cfg.id === 'custom' && !process.env.LLM_CUSTOM_ENDPOINT?.trim()) throw new Error('AI_CUSTOM_ENDPOINT_REQUIRED');
  for (const n of [options.timeoutMs, options.maxTokens, options.maxResponseBytes]) {
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error('AI_BAD_LIMITS');
  }
  const configured = Number(process.env.LLM_MAX_TOKENS || options.maxTokens);
  const maxTokens = Number.isSafeInteger(configured) && configured > 0 ? Math.min(configured, options.maxTokens) : options.maxTokens;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const limits = { signal: controller.signal, maxTokens };
    const res = cfg.kind === 'google' ? await callGoogle(cfg, messages, false, limits) : await callOpenAI(cfg, messages, false, limits);
    if (!res.ok) {
      // Do not read/log potentially sensitive or unbounded upstream error bodies.
      void res.body?.cancel().catch(() => {});
      throw new Error('AI_HTTP_' + res.status);
    }
    if (Number(res.headers.get('content-length')) > options.maxResponseBytes) {
      void res.body?.cancel().catch(() => {});
      throw new Error('AI_RESPONSE_TOO_LARGE');
    }
    reader = res.body?.getReader();
    if (!reader) throw new Error('AI_EMPTY_RESPONSE');
    const decoder = new TextDecoder();
    let bytes = 0, body = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > options.maxResponseBytes) throw new Error('AI_RESPONSE_TOO_LARGE');
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    let data: any;
    try { data = JSON.parse(body); } catch { throw new Error('AI_INVALID_RESPONSE'); }
    const text = cfg.kind === 'google'
      ? data?.candidates?.[0]?.content?.parts?.map((p: any) => typeof p.text === 'string' ? p.text : '').join('')
      : data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('AI_EMPTY_RESPONSE');
    return text;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('AI_TIMEOUT');
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (reader) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

// 非流式调用：返回完整文本
export interface ChatOnceOptions { retry?: boolean; signal?: AbortSignal }

// Non-streaming call with optional request cancellation.
export async function chatOnce(messages: ChatMessage[], options: ChatOnceOptions = {}): Promise<string> {
  const cfg = activeProvider();
  if (!cfg) throw new Error('AI_UNCONFIGURED');
  const request = async () => {
    if (options.signal?.aborted) throw new Error('AI_ABORTED');
    const limits = { signal: options.signal };
    const r0 = cfg.kind === 'google' ? await callGoogle(cfg, messages, false, limits) : await callOpenAI(cfg, messages, false, limits);
    if (!r0.ok) {
      if (options.retry !== false) {
        const body = await r0.text().catch(() => '');
        console.error('[llm] HTTP ' + r0.status + ' 响应体:', body.slice(0, 500));
      } else {
        await r0.body?.cancel().catch(() => {});
        console.error('[llm] HTTP ' + r0.status);
      }
      throw new Error('AI_HTTP_' + r0.status);
    }
    return r0;
  };
  const res = options.retry === false ? await request() : await withRetry(request, 'chatOnce', options.signal);
  if (options.signal?.aborted) throw new Error('AI_ABORTED');
  const data = await res.json();
  if (options.signal?.aborted) throw new Error('AI_ABORTED');
  if (cfg.kind === 'google') {
    return data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join('') ?? '';
  }
  return data?.choices?.[0]?.message?.content ?? '';
}

// 最近一次流式调用的结束原因（'stop' | 'length' 截断 | null）
export let lastFinishReason: string | null = null;

// 流式调用：逐块输出文本
export interface ChatStreamOptions {
  signal?: AbortSignal;
  onFinishReason?: (reason: string) => void;
}

// Stream chunks with request-local finish-reason reporting and upstream cancellation.
export async function* chatStream(messages: ChatMessage[], options: ChatStreamOptions = {}): AsyncGenerator<string> {
  const cfg = activeProvider();
  if (!cfg) throw new Error('AI_UNCONFIGURED');
  const res = await withRetry(async () => {
    if (options.signal?.aborted) throw new Error('AI_ABORTED');
    const limits = { signal: options.signal };
    const r0 = cfg.kind === 'google' ? await callGoogle(cfg, messages, true, limits) : await callOpenAI(cfg, messages, true, limits);
    if (!r0.ok) {
      await r0.body?.cancel().catch(() => {});
      throw new Error('AI_HTTP_' + r0.status);
    }
    return r0;
  }, 'chatStream', options.signal);
  lastFinishReason = null;
  const reader = res.body?.getReader();
  if (!reader) throw new Error('AI_EMPTY_RESPONSE');
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (options.signal?.aborted) throw new Error('AI_ABORTED');
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const data = JSON.parse(payload);
          if (cfg.kind === 'google') {
            const candidate = data?.candidates?.[0];
            const reason = candidate?.finishReason;
            if (typeof reason === 'string') {
              lastFinishReason = reason;
              options.onFinishReason?.(reason);
            }
            const text = candidate?.content?.parts?.map((p: any) => p.text).join('') ?? '';
            if (text) yield text;
          } else {
            const choice = data?.choices?.[0];
            const reason = choice?.finish_reason;
            if (typeof reason === 'string') {
              lastFinishReason = reason;
              options.onFinishReason?.(reason);
            }
            const delta = choice?.delta?.content ?? '';
            if (delta) yield delta;
          }
        } catch { /* ignore non-JSON provider frames */ }
      }
    }
  } finally {
    if (options.signal?.aborted) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
