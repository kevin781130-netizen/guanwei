// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planRitual } from '../shared/core/engine/ritualPlanner';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-ritual-'));
let db: typeof import('../server/src/services/db');
let store: typeof import('../server/src/services/ritualStore');

beforeAll(async () => {
  vi.stubEnv('GUANWEI_DATA_DIR', tmp);
  vi.stubEnv('GUANWEI_DB_FILE', path.join(tmp, 'ritual.db'));
  vi.stubEnv('GUANWEI_USERS_DB', path.join(tmp, 'legacy.json'));
  db = await import('../server/src/services/db');
  store = await import('../server/src/services/ritualStore');
  const insert = db.getDb().prepare('INSERT INTO users (username, created_at) VALUES (?, ?)');
  insert.run('alice', Date.now());
  insert.run('bob', Date.now());
});
afterAll(() => {
  db?.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function args(requestId: string, username = 'alice') {
  return {
    username, requestId, profileId: 'main',
    plan: planRitual({ question: '我和他会复合吗' }),
    ritualAt: new Date('2026-12-07T12:00:00+08:00'),
    inputs: { tarot: { spread: 'three' }, liuren: { datetime: '2026-12-07T04:00:00.000Z' } },
  };
}

describe('ORACLE TEMPLE persistent ritual store', () => {
  it('stores ordered immutable inputs and deduplicates request IDs per owner', () => {
    const input = args('same');
    const first = store.createRitual(input);
    input.inputs.tarot.spread = 'changed';
    const again = store.createRitual(input);
    expect(first.id).toBe(again.id);
    expect(again.stages[0].inputs).toEqual({ spread: 'three' });
    expect(again.status).toBe('pending');
    expect(store.createRitual(args('same', 'bob')).id).not.toBe(first.id);
    expect(() => store.createRitual({ ...input, profileId: 'other' })).toThrow('RITUAL_REQUEST_CONFLICT');
  });

  it('does not create a partial ritual when a later input is missing', () => {
    const input = args('invalid');
    expect(() => store.createRitual({ ...input, inputs: { tarot: {} } })).toThrow('RITUAL_MISSING_INPUTS:liuren');
    expect(store.createRitual(input).stages).toHaveLength(2);
  });

  it('isolates read, claim and completion by owner and claim token', () => {
    const run = store.createRitual(args('owner'));
    expect(store.getRitual('bob', run.id)).toBeNull();
    expect(store.claimNextStage('bob', run.id)).toBeNull();
    const claim = store.claimNextStage('alice', run.id)!;
    expect(store.completeStage('bob', claim, { cards: ['bad'] })).toBe(false);
    expect(store.completeStage('alice', { ...claim, token: 'wrong' }, {})).toBe(false);
    expect(store.completeStage('alice', claim, { cards: ['original'] })).toBe(true);
    expect(store.completeStage('alice', claim, { cards: ['overwrite'] })).toBe(false);
    expect(store.getRitual('alice', run.id)?.stages[0].resultRaw).toEqual({ cards: ['original'] });
  });

  it('recovers completed snapshots after closing and reopening the database', () => {
    const run = store.createRitual(args('resume'));
    const first = store.claimNextStage('alice', run.id)!;
    expect(first.stage.artId).toBe('tarot');
    expect(store.completeStage('alice', first, { cards: ['original'] })).toBe(true);
    db.closeDb();
    const calculate = vi.fn((art: string) => ({ art }));
    const resumed = store.executeStoredRitual('alice', run.id, calculate)!;
    expect(resumed.status).toBe('completed');
    expect(calculate.mock.calls.map(call => call[0])).toEqual(['liuren']);
    expect(resumed.stages[0].resultRaw).toEqual({ cards: ['original'] });
    store.executeStoredRitual('alice', run.id, calculate);
    expect(calculate).toHaveBeenCalledTimes(1);
  });

  it('blocks a previously claimed but uncommitted stage after reopen', () => {
    const run = store.createRitual(args('interrupted'));
    expect(store.claimNextStage('alice', run.id)?.stage.artId).toBe('tarot');
    expect(store.claimNextStage('alice', run.id)).toBeNull();
    db.closeDb();
    const calculate = vi.fn(() => ({}));
    expect(store.executeStoredRitual('alice', run.id, calculate)?.status).toBe('running');
    expect(calculate).not.toHaveBeenCalled();
  });

  it('stops after a known engine failure without retrying or erasing snapshots', () => {
    const run = store.createRitual(args('failed'));
    const calculate = vi.fn((art: string) => {
      if (art === 'liuren') throw new Error('private error');
      return { cards: ['first'] };
    });
    const failed = store.executeStoredRitual('alice', run.id, calculate)!;
    expect(failed.status).toBe('failed');
    expect(failed.stages[0].resultRaw).toEqual({ cards: ['first'] });
    expect(failed.stages[1].failureCode).toBe('CHART_FAILED');
    expect(JSON.stringify(failed)).not.toContain('private error');
    store.executeStoredRitual('alice', run.id, calculate);
    expect(calculate).toHaveBeenCalledTimes(2);
  });

  it('distinguishes an empty plan without starting an engine', () => {
    const run = store.createRitual({ ...args('empty'), plan: planRitual({ question: '我和他会复合吗', availableArts: [] }), inputs: {} });
    const calculate = vi.fn(() => ({}));
    expect(store.executeStoredRitual('alice', run.id, calculate)?.status).toBe('no_stages');
    expect(calculate).not.toHaveBeenCalled();
  });

  it('leaves unpersistable results blocked instead of silently drawing again', () => {
    const run = store.createRitual(args('bad-result'));
    const calculate = vi.fn(() => ({ value: BigInt(1) }));
    expect(() => store.executeStoredRitual('alice', run.id, calculate)).toThrow();
    expect(store.executeStoredRitual('alice', run.id, calculate)?.status).toBe('running');
    expect(calculate).toHaveBeenCalledTimes(1);
  });

  it('claims and persists one AI interpretation only after every school is completed', () => {
    const run = store.createRitual(args('ai-report'));
    expect(() => store.claimRitualInterpretation('alice', run.id)).toThrow('RITUAL_STAGES_NOT_COMPLETE');
    store.executeStoredRitual('alice', run.id, (art: string) => ({ art }));
    const claim = store.claimRitualInterpretation('alice', run.id)!;
    expect(claim).toBeTruthy();
    expect(store.claimRitualInterpretation('alice', run.id)).toBeNull();
    expect(store.completeRitualInterpretation('bob', claim, { title: 'forged' })).toBe(false);
    const report = { title: '跨流派报告', schoolFindings: [{ artId: 'tarot' }, { artId: 'liuren' }] };
    expect(store.completeRitualInterpretation('alice', claim, report)).toBe(true);
    expect(store.completeRitualInterpretation('alice', claim, { title: 'overwrite' })).toBe(false);
    expect(store.getRitual('alice', run.id)?.aiInterpretation).toEqual({
      status: 'completed', report, failureCode: null,
    });
  });

  it('requires explicit retry after a failed AI interpretation', () => {
    const run = store.createRitual(args('ai-retry'));
    store.executeStoredRitual('alice', run.id, (art: string) => ({ art }));
    const claim = store.claimRitualInterpretation('alice', run.id)!;
    expect(store.failRitualInterpretation('alice', claim, 'AI_FAILED')).toBe(true);
    expect(store.claimRitualInterpretation('alice', run.id)).toBeNull();
    const retry = store.claimRitualInterpretation('alice', run.id, true)!;
    expect(retry.token).not.toBe(claim.token);
    expect(store.failRitualInterpretation('alice', retry, 'AI_INVALID_REPORT')).toBe(true);
  });

});
