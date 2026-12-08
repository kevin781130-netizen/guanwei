// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { planRitual } from '../shared/core/engine/ritualPlanner';
import { prepareAdaptiveRitual, chooseAdaptiveStage } from '../server/src/services/ritualAdaptive';

const profile = { birthDate: '1990-06-15', birthTime: '12:00', gender: '男' };
const now = new Date('2026-12-07T04:00:00Z');
const question = '我和他会复合吗';

describe('Adaptive ritual v1', () => {
  it('freezes only eligible reserve inputs without starting a third stage', () => {
    const plan = planRitual({ question, hasBirthProfile: true });
    const prepared = prepareAdaptiveRitual(plan, profile, now);
    expect(prepared.plan.stages.map(s => s.artId)).toEqual(['tarot', 'liuren']);
    expect(prepared.reserve.map(c => c.stage.artId)).toContain('ziwei');
    expect(prepared.reserve.find(c => c.stage.artId === 'ziwei')?.inputs.solarDate).toEqual([1990, 6, 15]);
    expect(prepared.inputs.ziwei).toBeUndefined();
  });

  it('selects natal context for mixed tarot orientations, or an event school without birth data', () => {
    for (const withProfile of [true, false]) {
      const plan = planRitual({ question, hasBirthProfile: withProfile });
      const prepared = prepareAdaptiveRitual(plan, withProfile ? profile : null, now);
      const readings = prepared.plan.stages.map(stage => ({
        stage, status: 'completed',
        resultRaw: stage.artId === 'tarot' ? { cards: [{ reversed: false }, { reversed: true }] } : { chuanMethod: '知一课' },
      }));
      const decision = chooseAdaptiveStage(readings, prepared.reserve);
      expect(decision.decision.signals).toEqual(['TAROT_MIXED_ORIENTATION']);
      expect(decision.candidate?.stage.artId).toBe(withProfile ? 'ziwei' : 'meihua');
    }
  });

  it('does not infer a trigger from arbitrary text or incomplete results', () => {
    const prepared = prepareAdaptiveRitual(planRitual({ question }), null, now);
    const readings = prepared.plan.stages.map(stage => ({ stage, status: 'completed', resultRaw: { text: 'TAROT_MIXED_ORIENTATION' } }));
    expect(chooseAdaptiveStage(readings, prepared.reserve).decision.action).toBe('stop');
    expect(() => chooseAdaptiveStage([{ ...readings[0], status: 'pending' }, readings[1]], prepared.reserve)).toThrow('RITUAL_ADAPTIVE_NOT_READY');
  });

  it('prefers an event candidate for native liuren repetition when tarot is uniform', () => {
    const prepared = prepareAdaptiveRitual(planRitual({ question, hasBirthProfile: true }), profile, now);
    const readings = prepared.plan.stages.map(stage => ({
      stage, status: 'completed', resultRaw: stage.artId === 'liuren'
        ? { chuanMethod: '伏吟课' } : { cards: [{ reversed: false }, { reversed: false }] },
    }));
    const decision = chooseAdaptiveStage(readings, prepared.reserve);
    expect(decision.decision.signals).toEqual(['LIUREN_REPEAT_PATTERN']);
    expect(decision.candidate?.stage.kind).toBe('event');
  });

  it('never reserves more schools for a two-stage budget', () => {
    const prepared = prepareAdaptiveRitual(planRitual({ question, hasBirthProfile: true, maxStages: 2 }), profile, now);
    expect(prepared.reserve).toEqual([]);
    expect(prepared.plan.stages).toHaveLength(2);
  });
});
