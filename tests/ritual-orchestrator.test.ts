// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { planRitual } from '../shared/core/engine/ritualPlanner';
import { executeRitual } from '../server/src/services/ritualOrchestrator';

const lovePlan = () => planRitual({ question: '我和他会复合吗', hasBirthProfile: true });
const prepared = () => ({
  tarot: { spread: 'three' },
  liuren: { datetime: '2026-12-07T12:00:00+08:00' },
  ziwei: { ganzhi: '庚午', month: 5, day: 23, hour: 6, gender: '男', birthYear: 1990 },
});

describe('ORACLE TEMPLE ritual execution', () => {
  it('executes each selected engine once and in planner order', () => {
    const calculate = vi.fn((artId: string) => ({ source: artId }));
    const input = prepared();
    const result = executeRitual(lovePlan(), input, calculate);
    expect(result.status).toBe('completed');
    expect(calculate.mock.calls.map(call => call[0])).toEqual(['tarot', 'liuren', 'ziwei']);
    expect(result.completed.map(stage => stage.resultRaw)).toEqual([
      { source: 'tarot' }, { source: 'liuren' }, { source: 'ziwei' },
    ]);
    expect(result.completed[0].inputs).toEqual(input.tarot);
  });

  it('rejects a missing later-stage input before any engine is called', () => {
    const calculate = vi.fn(() => ({}));
    expect(() => executeRitual(lovePlan(), { tarot: {} }, calculate)).toThrow('RITUAL_MISSING_INPUTS:liuren');
    expect(calculate).not.toHaveBeenCalled();
  });

  it('rejects duplicate stages before any draw', () => {
    const plan = lovePlan();
    plan.stages[1] = { ...plan.stages[0], priority: 2 };
    const calculate = vi.fn(() => ({}));
    expect(() => executeRitual(plan, prepared(), calculate)).toThrow('RITUAL_INVALID_STAGE');
    expect(calculate).not.toHaveBeenCalled();
  });

  it('rejects an invalid stage budget before any draw', () => {
    const calculate = vi.fn(() => ({}));
    expect(() => executeRitual({ ...lovePlan(), maxStages: 1 }, prepared(), calculate)).toThrow('RITUAL_INVALID_STAGE_COUNT');
    expect(calculate).not.toHaveBeenCalled();
  });

  it('stops at failure, preserves earlier snapshots and never retries', () => {
    const calculate = vi.fn((artId: string) => {
      if (artId === 'liuren') throw new Error('private error');
      return { cards: ['original'] };
    });
    const result = executeRitual(lovePlan(), prepared(), calculate);
    expect(result.status).toBe('failed');
    if (result.status !== 'failed') throw new Error('expected failure');
    expect(calculate.mock.calls.map(call => call[0])).toEqual(['tarot', 'liuren']);
    expect(result.completed[0].resultRaw).toEqual({ cards: ['original'] });
    expect(result.failure).toEqual({ artId: 'liuren', code: 'CHART_FAILED' });
    expect(result.notRun).toEqual(['ziwei']);
    expect(JSON.stringify(result)).not.toContain('private error');
  });

  it('keeps snapshots independent from input and engine-result mutation', () => {
    const plan = planRitual({ question: '我和他会复合吗', maxStages: 1 });
    const input = { tarot: { spread: 'three', nested: { value: 1 } } };
    const raw = { cards: ['original'] };
    const result = executeRitual(plan, input, (_art, params) => {
      (params.nested as { value: number }).value = 2;
      return raw;
    });
    input.tarot.nested.value = 3;
    raw.cards[0] = 'changed';
    expect(result.completed[0].inputs).toEqual({ spread: 'three', nested: { value: 1 } });
    expect(result.completed[0].resultRaw).toEqual({ cards: ['original'] });
  });

  it('distinguishes an empty plan from a completed ritual', () => {
    const calculate = vi.fn(() => ({}));
    const plan = planRitual({ question: '我和他会复合吗', availableArts: [] });
    expect(executeRitual(plan, {}, calculate)).toEqual({ status: 'no_stages', completed: [] });
    expect(calculate).not.toHaveBeenCalled();
  });

  it('uses the existing real chart dispatcher for a three-card tarot reading', () => {
    const plan = planRitual({ question: '我和他会复合吗', maxStages: 1 });
    const result = executeRitual(plan, { tarot: { spread: 'three' } });
    expect(result.status).toBe('completed');
    const raw = result.completed[0].resultRaw as { spread: { id: string }; cards: unknown[] };
    expect(raw.spread.id).toBe('three');
    expect(raw.cards).toHaveLength(3);
  });
});
