import { performance } from 'node:perf_hooks';
import { chatOnceBounded, type ChatMessage, type BoundedChatOptions } from './llmProvider.js';

const LIMITS = {
  reasoning: { calls: 1, tokens: 2048, perCallTokens: 2048, durationMs: 45000 },
  synthesis: { calls: 3, tokens: 24576, perCallTokens: 8192, durationMs: 180000 },
} as const;
const MAX_CALL_MS = 60000;
const MAX_INPUT_BYTES = 320 * 1024;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_CONCURRENT = 4;
let active = 0;

type Generate = (messages: ChatMessage[], options: BoundedChatOptions) => Promise<string>;

/** A claim-local budget. Reserve the requested output cap before dispatch, even on failure.
 * The provider determines actual token usage; bytes are an input size guard, not a tokenizer.
 * Manual retries create a new budget. The concurrency cap is per process.
 */
export function createRitualBudget(kind: keyof typeof LIMITS, generate: Generate = chatOnceBounded, now = () => performance.now()) {
  const limit = LIMITS[kind];
  const deadline = now() + limit.durationMs;
  let calls = 0, reservedTokens = 0, inputBytes = 0;
  return async (messages: ChatMessage[]): Promise<string> => {
    const bytes = Buffer.byteLength(JSON.stringify(messages), 'utf8');
    const remainingMs = Math.floor(deadline - now());
    if (remainingMs <= 0 || calls >= limit.calls || reservedTokens + limit.perCallTokens > limit.tokens
      || bytes > MAX_INPUT_BYTES || inputBytes + bytes > MAX_INPUT_BYTES * limit.calls) {
      throw new Error('AI_BUDGET_EXHAUSTED');
    }
    if (active >= MAX_CONCURRENT) throw new Error('AI_CAPACITY_EXHAUSTED');
    calls++;
    reservedTokens += limit.perCallTokens;
    inputBytes += bytes;
    active++;
    try {
      return await generate(messages, {
        timeoutMs: Math.min(MAX_CALL_MS, remainingMs),
        maxTokens: limit.perCallTokens,
        maxResponseBytes: MAX_RESPONSE_BYTES,
      });
    } finally {
      active--;
    }
  };
}
