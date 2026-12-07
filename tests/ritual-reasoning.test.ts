// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { planRitual } from '../shared/core/engine/ritualPlanner';
import { buildAdaptiveMessages, parseAdaptiveDecision } from '../server/src/services/ritualReasoning';
import type { AdaptiveClaim } from '../server/src/services/ritualStore';

function fixture(): AdaptiveClaim {
  const full = planRitual({ question: '我和他会复合吗', hasBirthProfile: true });
  const plan = { ...full, stages: full.stages.slice(0, 2) };
  return {
    ritualId: 'test', token: 'private-claim',
    run: { id: 'test', profileId: 'main', ritualAt: '2026-12-07T04:00:00Z', plan, status: 'pending',
      aiInterpretation: { status: 'pending', report: null, failureCode: null },
      stages: plan.stages.map(stage => ({
        stage, status: 'completed', inputs: { secretBirthInput: true }, failureCode: null,
        resultRaw: stage.artId === 'tarot' ? { cards: [{ name: '愚者', reversed: false }] } : { chuanMethod: '知一课' },
      })),
    },
    reserve: [{ stage: full.stages[2], inputs: { privateCandidateInput: true } }],
  };
}
function answer() {
  return { action: 'append', artId: 'ziwei', reason: '补充长期关系象征视角', unresolved: '长期相处主题',
    references: [{ artId: 'tarot', field: 'cards.0.name', value: '愚者' },
      { artId: 'liuren', field: 'chuanMethod', value: '知一课' }],
  };
}
describe('Multi-school reasoning decision', () => {
  it('sends saved result fields and candidate metadata, never frozen inputs or claim tokens', () => {
    const prompt = JSON.stringify(buildAdaptiveMessages(fixture()));
    expect(prompt).toContain('愚者');
    expect(prompt).toContain('知一课');
    expect(prompt).toContain('ziwei');
    expect(prompt).not.toMatch(/private-claim|secretBirthInput|privateCandidateInput/);
  });
  it('accepts an allowlisted candidate with matching evidence from both schools', () => {
    expect(parseAdaptiveDecision(JSON.stringify(answer()), fixture())).toMatchObject({
      action: 'append', source: 'ai', artId: 'ziwei', references: answer().references,
    });
  });
  it('accepts stop with null candidate', () => {
    expect(parseAdaptiveDecision(JSON.stringify({ ...answer(), action: 'stop', artId: null }), fixture())).toMatchObject({ action: 'stop', source: 'ai' });
  });
  it('rejects fabricated evidence, missing schools, and prototype traversal', () => {
    const a = answer();
    const wrong = { ...a, references: [{ ...a.references[0], value: '不存在' }, a.references[1]] };
    const missing = { ...a, references: [a.references[0], a.references[0]] };
    const prototype = { ...a, references: [{ ...a.references[0], field: 'constructor.name' }, a.references[1]] };
    for (const bad of [wrong, missing, prototype]) {
      expect(() => parseAdaptiveDecision(JSON.stringify(bad), fixture())).toThrow('RITUAL_ADAPTIVE_INVALID_REPORT');
    }
  });
  it('rejects unavailable, repeated or extra candidate IDs and malformed JSON', () => {
    for (const artId of ['qimen', 'tarot', ['ziwei', 'bazi']]) {
      expect(() => parseAdaptiveDecision(JSON.stringify({ ...answer(), artId }), fixture())).toThrow('RITUAL_ADAPTIVE_INVALID_REPORT');
    }
    expect(() => parseAdaptiveDecision('not json', fixture())).toThrow('RITUAL_ADAPTIVE_INVALID_REPORT');
  });
});
