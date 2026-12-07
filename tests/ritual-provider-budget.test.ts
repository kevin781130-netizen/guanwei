// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatOnce } from '../server/src/services/llmProvider';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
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
