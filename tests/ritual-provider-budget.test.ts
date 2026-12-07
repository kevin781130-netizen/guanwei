// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatOnce, chatOnceBounded } from '../server/src/services/llmProvider';

import { createRitualBudget } from '../server/src/services/ritualBudget';

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('single-request LLM provider option', () => {
  it('does not perform hidden transport retries in the correction budget', async () => {
    vi.stubEnv('LLM_PROVIDER', 'custom');
    vi.stubEnv('LLM_CUSTOM_KEY', 'test-key');
    const fetchMock = vi.fn(async () => new Response('unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(chatOnce([{ role: 'user', content: 'test' }], { retry: false })).rejects.toThrow('AI_HTTP_503');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});


const messages = [{ role: 'user' as const, content: 'test' }];
const options = { timeoutMs: 1000, maxTokens: 2048, maxResponseBytes: 1024 };
function provider(kind: 'custom' | 'gemini' = 'custom') {
  for (const key of ['LLM_GEMINI_KEY','LLM_GROQ_KEY','LLM_DEEPSEEK_KEY','LLM_QWEN_KEY','LLM_CUSTOM_KEY']) vi.stubEnv(key, '');
  vi.stubEnv('LLM_PROVIDER', kind);
  vi.stubEnv('LLM_MAX_TOKENS', '99999');
  vi.stubEnv(kind === 'custom' ? 'LLM_CUSTOM_KEY' : 'LLM_GEMINI_KEY', 'test-key');
  vi.stubEnv('LLM_CUSTOM_ENDPOINT', 'http://localhost:1234/v1/chat/completions');
}

describe('bounded Oracle requests', () => {
  it('caps requested output on both protocol families, honoring lower configured cap', async () => {
    for (const kind of ['custom', 'gemini'] as const) {
      provider(kind);
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(kind === 'custom'
        ? { choices: [{ message: { content: '{}' } }] }
        : { candidates: [{ content: { parts: [{ text: '{}' }] } }] })));
      vi.stubGlobal('fetch', fetchMock);
      expect(await chatOnceBounded(messages, options)).toBe('{}');
      const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      expect(kind === 'custom' ? body.max_tokens : body.generationConfig.maxOutputTokens).toBe(2048);
      vi.stubEnv('LLM_MAX_TOKENS', '512');
      await chatOnceBounded(messages, options);
      const lower = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
      expect(kind === 'custom' ? lower.max_tokens : lower.generationConfig.maxOutputTokens).toBe(512);
    }
  });

  it('aborts a stalled header request once, without retrying', async () => {
    provider();
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);
    const result = expect(chatOnceBounded(messages, options)).rejects.toThrow('AI_TIMEOUT');
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a stalled response body as well as headers', async () => {
    provider();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => new Response(new ReadableStream({
      start(controller) { init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true }); },
    }))));
    const result = expect(chatOnceBounded(messages, options)).rejects.toThrow('AI_TIMEOUT');
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects oversized streaming bodies and cancels the reader', async () => {
    provider();
    const cancel = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(1025)); },
      cancel,
    }))));
    await expect(chatOnceBounded(messages, options)).rejects.toThrow('AI_RESPONSE_TOO_LARGE');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('fails closed on missing custom endpoint instead of sending to an implicit destination', async () => {
    provider();
    vi.stubEnv('LLM_CUSTOM_ENDPOINT', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(chatOnceBounded(messages, options)).rejects.toThrow('AI_CUSTOM_ENDPOINT_REQUIRED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not retry upstream HTTP errors', async () => {
    provider();
    const fetchMock = vi.fn(async () => new Response('private error payload', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(chatOnceBounded(messages, options)).rejects.toThrow('AI_HTTP_503');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('Oracle claim budgets', () => {
  it('caps synthesis at three calls, including failed calls, and routing at one', async () => {
    const model = vi.fn(async () => { throw new Error('network'); });
    const synth = createRitualBudget('synthesis', model);
    for (let i = 0; i < 3; i++) await expect(synth(messages)).rejects.toThrow('network');
    await expect(synth(messages)).rejects.toThrow('AI_BUDGET_EXHAUSTED');
    const reason = createRitualBudget('reasoning', model);
    await expect(reason(messages)).rejects.toThrow('network');
    await expect(reason(messages)).rejects.toThrow('AI_BUDGET_EXHAUSTED');
    expect(model).toHaveBeenCalledTimes(4);
  });

  it('caps remaining wall time and rejects oversized input before dispatch', async () => {
    let now = 0;
    const model = vi.fn(async (_messages: typeof messages, _limits: typeof options) => '{}');
    // The injected provider accepts the entire ChatMessage union in production.
    const synth = createRitualBudget('synthesis', model as Parameters<typeof createRitualBudget>[1], () => now);
    await expect(synth([{ role: 'user', content: '中'.repeat(120000) }])).rejects.toThrow('AI_BUDGET_EXHAUSTED');
    now = 179500;
    expect(await synth(messages)).toBe('{}');
    expect(model.mock.calls[0][1].timeoutMs).toBe(500);
    now = 180000;
    await expect(synth(messages)).rejects.toThrow('AI_BUDGET_EXHAUSTED');
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('limits concurrent requests per process and frees capacity after settlement', async () => {
    let release!: (value: string) => void;
    const hold = new Promise<string>(resolve => { release = resolve; });
    const model = vi.fn(() => hold);
    const pending = Array.from({ length: 4 }, () => createRitualBudget('reasoning', model)(messages));
    const extra = createRitualBudget('reasoning', model);
    try {
      await expect(extra(messages)).rejects.toThrow('AI_CAPACITY_EXHAUSTED');
      expect(model).toHaveBeenCalledTimes(4);
    } finally {
      release('{}');
      await Promise.all(pending);
    }
    expect(await extra(messages)).toBe('{}');
    expect(model).toHaveBeenCalledTimes(5);
  });
});
