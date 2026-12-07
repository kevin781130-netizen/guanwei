import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiOracle, OracleApiError, type OracleNpcDialogue } from '../src/services/api';

const dialogue: OracleNpcDialogue = {
  npcRole: 'ritual-guide',
  speaker: '守殿引路人',
  text: '仪式已完成。接下来可以选择一门术数深入了解。',
  emotion: 'warm',
  delivery: 'measured',
  choices: ['解释本次仪式', '查看各流派结果'],
  references: [{ artId: 'tarot', field: 'cards.0.name', value: '愚者' }],
};

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ORACLE TEMPLE NPC dialogue API', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls the versioned game dialogue endpoint with the player's token and request body", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, dialogue }));
    const input = {
      npcRole: 'ritual-guide',
      playerMessage: '请告诉我接下来可以做什么。',
    } as const;

    await expect(apiOracle.dialogue('owner-token', 'ritual/run 1', input)).resolves.toEqual(dialogue);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/game/v1/oracle/runs/ritual%2Frun%201/dialogue');
    expect(init).toMatchObject({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Guanwei-Token': 'owner-token',
      },
      body: JSON.stringify(input),
    });
  });

  it('fails locally without a player token and does not send a request', async () => {
    await expect(apiOracle.dialogue('', 'r_test', {
      npcRole: 'ritual-guide',
      playerMessage: '继续。',
    })).rejects.toMatchObject({ status: 401, code: 'AUTH_REQUIRED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves server error status and code for the UI to handle', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      error: 'RITUAL_SYNTHESIS_NOT_READY',
      message: '请先完成统合解读。',
    }, 409));
    await expect(apiOracle.dialogue('owner-token', 'r_test', {
      npcRole: 'synthesis-oracle',
      playerMessage: '请给我最终结论。',
    })).rejects.toMatchObject({
      status: 409,
      code: 'RITUAL_SYNTHESIS_NOT_READY',
      message: '请先完成统合解读。',
    });
  });

  it('rejects malformed NPC payloads rather than exposing an incomplete dialogue to components', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, dialogue: { speaker: '未知' } }));
    await expect(apiOracle.dialogue('owner-token', 'r_test', {
      npcRole: 'ritual-guide',
      playerMessage: '继续。',
    })).rejects.toBeInstanceOf(OracleApiError);
  });
});
