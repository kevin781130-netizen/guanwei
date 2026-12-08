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


  it('lists only owner summaries, with bounded pagination and no raw data', () => {
    const own = store.createRitual(args('history-own'));
    const other = store.createRitual(args('history-other', 'bob'));
    store.executeStoredRitual('alice', own.id, () => ({ privateSnapshot: true }));
    const claim = store.claimRitualInterpretation('alice', own.id)!;
    store.completeRitualInterpretation('alice', claim, { privateReport: true });
    const result = store.listRituals('alice');
    expect(result.items.find(item => item.id === own.id)).toMatchObject({
      status: 'completed', aiStatus: 'completed', question: own.plan.question, schools: own.plan.stages.map(s => s.artName),
    });
    expect(result.items.some(item => item.id === other.id)).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/privateSnapshot|privateReport|claim_token|inputs_json/);
    expect(store.listRituals('unknown').items).toEqual([]);
    expect(() => store.listRituals('alice', 0)).toThrow('RITUAL_BAD_PAGE');
    expect(() => store.listRituals('alice', 10001)).toThrow('RITUAL_BAD_PAGE');
  });

  it('paginates history without duplicate items in an unchanged catalog', () => {
    for (let i = 0; i < 21; i++) store.createRitual(args('history-page-' + i, 'bob'));
    const first = store.listRituals('bob', 1);
    const second = store.listRituals('bob', 2);
    expect(first.items).toHaveLength(20);
    expect(first.hasMore).toBe(true);
    expect(second.items.length).toBeGreaterThan(0);
    expect(new Set([...first.items, ...second.items].map(x => x.id)).size).toBe(first.items.length + second.items.length);
  });


  it('appends an eligible third school atomically after the saved base results and never redraws', () => {
    const input = args('adaptive-append');
    const natal = planRitual({ question: input.plan.question, hasBirthProfile: true }).stages[2];
    const run = store.createRitual({ ...input, reserve: [{ stage: natal, inputs: { frozen: true } }] });
    expect(run.stages).toHaveLength(2);
    const first = store.claimNextStage('alice', run.id)!;
    expect(store.completeStage('alice', first, { cards: [{ reversed: true }, { reversed: false }] })).toBe(true);
    db.closeDb();
    const second = store.claimNextStage('alice', run.id)!;
    expect(store.completeStage('alice', second, { chuanMethod: '知一课' })).toBe(true);
    const expanded = store.getRitual('alice', run.id)!;
    expect(expanded.status).toBe('pending');
    expect(expanded.plan.adaptiveDecision).toMatchObject({ action: 'append', artId: 'ziwei' });
    expect(expanded.stages).toHaveLength(3);
    expect(() => store.claimRitualInterpretation('alice', run.id)).toThrow('RITUAL_STAGES_NOT_COMPLETE');
    expect(store.claimNextStage('bob', run.id)).toBeNull();
    db.closeDb();
    const calculate = vi.fn((art: string, inputs: unknown) => ({ art, inputs }));
    const done = store.executeStoredRitual('alice', run.id, calculate)!;
    expect(done.status).toBe('completed');
    expect(calculate.mock.calls).toEqual([['ziwei', { frozen: true }]]);
    expect(done.stages[0].resultRaw).toEqual({ cards: [{ reversed: true }, { reversed: false }] });
    store.executeStoredRitual('alice', run.id, calculate);
    expect(calculate).toHaveBeenCalledTimes(1);
  });

  it('stops without a third school when no configured signal is present', () => {
    const input = args('adaptive-stop');
    const natal = planRitual({ question: input.plan.question, hasBirthProfile: true }).stages[2];
    const run = store.createRitual({ ...input, reserve: [{ stage: natal, inputs: {} }] });
    const calc = vi.fn((art: string) => art === 'tarot' ? { cards: [{ reversed: false }, { reversed: false }] } : { chuanMethod: '知一课' });
    const done = store.executeStoredRitual('alice', run.id, calc)!;
    expect(done.status).toBe('completed');
    expect(done.stages).toHaveLength(2);
    expect(done.plan.adaptiveDecision).toMatchObject({ action: 'stop', signals: [] });
    expect(calc).toHaveBeenCalledTimes(2);
  });

  it('rejects duplicate or over-budget reserve before any engine executes', () => {
    const input = args('adaptive-invalid');
    expect(() => store.createRitual({ ...input, reserve: [{ stage: { ...input.plan.stages[0], priority: 3 }, inputs: {} }] })).toThrow();
    expect(store.getRitualByRequest('alice', 'adaptive-invalid')).toBeNull();
  });


  function reasoningRun(requestId: string) {
    const input = args(requestId);
    const natal = planRitual({ question: input.plan.question, hasBirthProfile: true }).stages[2];
    return store.createRitual({ ...input, adaptiveMode: 'ai', reserve: [{ stage: natal, inputs: { frozen: true } }] });
  }
  const mixed = (art: string) => art === 'tarot'
    ? { cards: [{ name: '愚者', reversed: false }, { name: '月亮', reversed: true }] }
    : { chuanMethod: '知一课' };

  it('blocks synthesis until AI reasoning is settled and isolates the durable claim', () => {
    const run = reasoningRun('reasoning-append');
    expect(store.executeStoredRitual('alice', run.id, mixed)?.status).toBe('pending');
    expect(store.claimAdaptiveReasoning('bob', run.id)).toBeNull();
    expect(() => store.claimRitualInterpretation('alice', run.id)).toThrow('RITUAL_STAGES_NOT_COMPLETE');
    const claim = store.claimAdaptiveReasoning('alice', run.id)!;
    expect(claim).toBeTruthy();
    expect(store.getRitual('alice', run.id)?.status).toBe('running');
    db.closeDb();
    expect(store.claimAdaptiveReasoning('alice', run.id)).toBeNull();
    expect(store.completeAdaptiveReasoning('bob', claim)).toBe(false);
    expect(store.completeAdaptiveReasoning('alice', { ...claim, token: 'wrong' })).toBe(false);
    expect(() => store.completeAdaptiveReasoning('alice', claim, { action: 'append', source: 'ai', artId: 'qimen', reason: 'invalid', signals: [] })).toThrow('RITUAL_ADAPTIVE_BAD_CANDIDATE');
    expect(store.completeAdaptiveReasoning('alice', claim, { action: 'append', source: 'ai', artId: 'ziwei', reason: '补充长期视角', signals: [] })).toBe(true);
    expect(store.completeAdaptiveReasoning('alice', claim)).toBe(false);
    const calculate = vi.fn((art: string, inputs: unknown) => ({ art, inputs }));
    const done = store.executeStoredRitual('alice', run.id, calculate)!;
    expect(calculate.mock.calls).toEqual([['ziwei', { frozen: true }]]);
    expect(done.plan.adaptiveDecision).toMatchObject({ source: 'ai', action: 'append', artId: 'ziwei' });
    expect(done.stages[0].resultRaw).toEqual(mixed('tarot'));
    expect(done.status).toBe('completed');
    expect(store.claimAdaptiveReasoning('alice', run.id)).toBeNull();
  });

  it('honors an AI stop even when a deterministic rule would append', () => {
    const run = reasoningRun('reasoning-stop');
    store.executeStoredRitual('alice', run.id, mixed);
    const claim = store.claimAdaptiveReasoning('alice', run.id)!;
    expect(store.completeAdaptiveReasoning('alice', claim, { action: 'stop', source: 'ai', reason: '不需要更多象征视角', signals: [] })).toBe(true);
    expect(store.getRitual('alice', run.id)).toMatchObject({ status: 'completed', plan: { adaptiveDecision: { action: 'stop', source: 'ai' } } });
    expect(store.getRitual('alice', run.id)?.stages).toHaveLength(2);
  });

  it('falls back to rules without redrawing when the model is unavailable', () => {
    const run = reasoningRun('reasoning-fallback');
    store.executeStoredRitual('alice', run.id, mixed);
    const claim = store.claimAdaptiveReasoning('alice', run.id)!;
    expect(store.completeAdaptiveReasoning('alice', claim)).toBe(true);
    expect(store.getRitual('alice', run.id)?.plan.adaptiveDecision).toMatchObject({ action: 'append', source: 'rules' });
    expect(store.getRitual('alice', run.id)?.stages).toHaveLength(3);
  });


  it('closes an uncertain chart without re-drawing, preserving earlier committed results', () => {
    const run = store.createRitual(args('recover-chart'));
    const first = store.claimNextStage('alice', run.id)!;
    store.completeStage('alice', first, { cards: ['original'] });
    const second = store.claimNextStage('alice', run.id)!;
    db.closeDb();
    const saved = store.getRitual('alice', run.id)!;
    const recovery = saved.recovery!;
    expect(recovery.kind).toBe('chart');
    expect(recovery.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(recovery.revision).not.toBe(second.token);
    expect(store.recoverRitual('bob', run.id, recovery)).toBeNull();
    expect(() => store.recoverRitual('alice', run.id, { ...recovery, revision: 'stale' })).toThrow('RITUAL_RECOVERY_CONFLICT');
    const closed = store.recoverRitual('alice', run.id, recovery)!;
    expect(closed.status).toBe('failed');
    expect(closed.recovery).toBeUndefined();
    expect(closed.stages[0].resultRaw).toEqual({ cards: ['original'] });
    expect(closed.stages[1]).toMatchObject({ status: 'failed', failureCode: 'CHART_INTERRUPTED_UNKNOWN', resultRaw: null });
    expect(store.completeStage('alice', second, { late: true })).toBe(false);
    const calc = vi.fn(() => ({ redraw: true }));
    expect(store.executeStoredRitual('alice', run.id, calc)?.status).toBe('failed');
    expect(calc).not.toHaveBeenCalled();
    expect(() => store.recoverRitual('alice', run.id, recovery)).toThrow('RITUAL_RECOVERY_CONFLICT');
  });

  it('closes interrupted adaptive reasoning using only the saved two schools', () => {
    const run = reasoningRun('recover-adaptive');
    store.executeStoredRitual('alice', run.id, mixed);
    const claim = store.claimAdaptiveReasoning('alice', run.id)!;
    db.closeDb();
    const before = store.getRitual('alice', run.id)!;
    expect(before.recovery?.kind).toBe('adaptive');
    const closed = store.recoverRitual('alice', run.id, before.recovery!)!;
    expect(closed.status).toBe('completed');
    expect(closed.plan.adaptiveDecision).toMatchObject({ source: 'recovery', action: 'stop' });
    expect(closed.stages).toEqual(before.stages);
    expect(store.completeAdaptiveReasoning('alice', claim)).toBe(false);
    expect(store.claimAdaptiveReasoning('alice', run.id)).toBeNull();
    expect(closed.aiInterpretation.status).toBe('pending');
  });

  it('fences an interrupted report claim and requires an explicit new attempt', () => {
    const run = store.createRitual(args('recover-report'));
    store.executeStoredRitual('alice', run.id, mixed);
    const claim = store.claimRitualInterpretation('alice', run.id)!;
    expect(store.ownsInterpretationClaim('alice', claim)).toBe(true);
    db.closeDb();
    const saved = store.getRitual('alice', run.id)!;
    const recovery = saved.recovery!;
    expect(recovery.kind).toBe('interpretation');
    const closed = store.recoverRitual('alice', run.id, recovery)!;
    expect(closed.stages).toEqual(saved.stages);
    expect(closed.aiInterpretation).toEqual({ status: 'failed', report: null, failureCode: 'AI_INTERRUPTED_UNKNOWN' });
    expect(store.ownsInterpretationClaim('alice', claim)).toBe(false);
    expect(store.completeRitualInterpretation('alice', claim, { late: true })).toBe(false);
    expect(store.claimRitualInterpretation('alice', run.id)).toBeNull();
    const retry = store.claimRitualInterpretation('alice', run.id, true)!;
    expect(retry.token).not.toBe(claim.token);
    expect(() => store.recoverRitual('alice', run.id, recovery)).toThrow('RITUAL_RECOVERY_CONFLICT');
    expect(store.ownsInterpretationClaim('alice', retry)).toBe(true);
    expect(store.ownsInterpretationClaim('bob', retry)).toBe(false);
    expect(store.failRitualInterpretation('alice', claim, 'AI_FAILED')).toBe(false);
    expect(store.completeRitualInterpretation('alice', retry, { newReport: true })).toBe(true);
  });

  it('does not recover a completed or unclaimed ritual', () => {
    const run = store.createRitual(args('recover-not-running'));
    const fake = { kind: 'chart' as const, revision: '0'.repeat(64) };
    expect(() => store.recoverRitual('alice', run.id, fake)).toThrow('RITUAL_RECOVERY_CONFLICT');
    store.executeStoredRitual('alice', run.id, mixed);
    expect(() => store.recoverRitual('alice', run.id, fake)).toThrow('RITUAL_RECOVERY_CONFLICT');
  });

});
