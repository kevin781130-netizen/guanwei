// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { planRitual } from '../shared/core/engine/ritualPlanner';
import type { StoredRitual } from '../server/src/services/ritualStore';
import { buildRitualSynthesisMessages, parseRitualSynthesis } from '../server/src/services/ritualSynthesis';

function completedRun(): StoredRitual {
  const plan = planRitual({ question: '我和他会复合吗', maxStages: 2 });
  return {
    id: 'r_test',
    profileId: 'main',
    ritualAt: '2026-12-07T04:00:00.000Z',
    plan,
    status: 'completed',
    aiInterpretation: { status: 'pending', report: null, failureCode: null },
    stages: plan.stages.map(stage => ({
      stage,
      inputs: { mustNotLeak: true },
      status: 'completed',
      resultRaw: { source: stage.artId, fact: '真实引擎结果' },
      failureCode: null,
    })),
  };
}

function validReport(run: StoredRitual) {
  const refs = run.stages.map(({ stage }) => ({ artId: stage.artId, field: 'fact', value: '真实引擎结果' }));
  return {
    title: '多流派统合报告',
    overview: { text: '两种术数对当前关系给出相互参照的观察，但仍需结合现实沟通。', references: refs },
    schoolFindings: run.stages.map(({ stage }) => ({
      artId: stage.artId,
      finding: '该流派根据实际结果提供独立判断与限制。',
      references: refs.filter(ref => ref.artId === stage.artId),
    })),
    agreements: [{ text: '两个流派都提示需要更多现实沟通。', references: refs }],
    disagreements: [] as { text: string; references: typeof refs }[],
    advice: [
      { action: '先厘清双方期待', rationale: '主占结果显示关系议题仍有未确认信息。', references: refs },
      { action: '观察持续行动', rationale: '交叉参照不能替代现实行为证据。', references: refs },
    ],
    conclusion: { text: '此结果是象意参照，不代表关系必然走向。', references: refs },
    disclaimer: '占卜内容仅供参考，不构成现实决策依据。',
  };
}

describe('ORACLE TEMPLE cross-school synthesis', () => {
  it('builds a synthesis prompt from completed engine results only', () => {
    const run = completedRun();
    const messages = buildRitualSynthesisMessages(run);
    const prompt = messages.map(message => message.content).join('\n');
    expect(messages[0].role).toBe('system');
    expect(prompt).toContain('tarot');
    expect(prompt).toContain('liuren');
    expect(prompt).toContain('真实引擎结果');
    expect(prompt).not.toContain('mustNotLeak');
    expect(prompt).not.toContain('"inputs"');
  });

  it('refuses to synthesize while any school is incomplete', () => {
    const run = completedRun();
    run.stages[1].status = 'running';
    run.status = 'running';
    expect(() => buildRitualSynthesisMessages(run)).toThrow('RITUAL_STAGES_NOT_COMPLETE');
  });

  it('normalizes all school findings using trusted planner labels and roles', () => {
    const run = completedRun();
    const parsed = parseRitualSynthesis(JSON.stringify(validReport(run)), run);
    expect(parsed.schoolFindings.map(item => item.artId)).toEqual(run.plan.stages.map(item => item.artId));
    expect(parsed.schoolFindings[0].artName).toBe(run.plan.stages[0].artName);
    expect(parsed.schoolFindings[0].role).toBe(run.plan.stages[0].role);
    expect(parsed.disagreements).toEqual([]);
  });

  it('rejects missing, duplicate, or invented school findings', () => {
    const run = completedRun();
    const stages = run;
    const missing = validReport(run);
    missing.schoolFindings.pop();
    expect(() => parseRitualSynthesis(JSON.stringify(missing), stages)).toThrow('RITUAL_AI_INVALID_REPORT');

    const duplicate = validReport(run);
    duplicate.schoolFindings[1].artId = duplicate.schoolFindings[0].artId;
    expect(() => parseRitualSynthesis(JSON.stringify(duplicate), stages)).toThrow('RITUAL_AI_INVALID_REPORT');

    const invented = validReport(run);
    invented.schoolFindings[1].artId = 'qimen';
    expect(() => parseRitualSynthesis(JSON.stringify(invented), stages)).toThrow('RITUAL_AI_INVALID_REPORT');
  });

  it('rejects malformed JSON and underspecified advice', () => {
    const run = completedRun();
    const stages = run;
    expect(() => parseRitualSynthesis('not json', stages)).toThrow('RITUAL_AI_INVALID_REPORT');
    const weak = validReport(run);
    weak.advice = [];
    expect(() => parseRitualSynthesis(JSON.stringify(weak), stages)).toThrow('RITUAL_AI_INVALID_REPORT');
  });

  it('records exact verified citations for every substantive section', () => {
    const run = completedRun();
    const parsed = parseRitualSynthesis(JSON.stringify(validReport(run)), run);
    expect(parsed.verification.scope).toBe('citations_only');
    expect(parsed.verification.overview).toHaveLength(2);
    expect(parsed.verification.agreements[0]).toHaveLength(2);
    expect(parsed.schoolFindings[0].evidence).toEqual(['fact = 真实引擎结果']);
  });

  it('rejects fabricated fields and values, cross-school substitutions and legacy unverified text', () => {
    const run = completedRun();
    for (const mutate of [
      (r: ReturnType<typeof validReport>) => { r.schoolFindings[0].references[0].value = '虚构'; },
      (r: ReturnType<typeof validReport>) => { r.schoolFindings[0].references[0].field = 'nonexistent'; },
      (r: ReturnType<typeof validReport>) => { r.schoolFindings[0].references = r.schoolFindings[1].references; },
      (r: ReturnType<typeof validReport>) => { (r as any).overview = '旧版纯文字'; },
    ]) {
      const r = validReport(run);
      mutate(r);
      expect(() => parseRitualSynthesis(JSON.stringify(r), run)).toThrow('RITUAL_AI_INVALID_REPORT');
    }
  });

  it('requires cross-school comparisons to cite distinct schools and conclusions to cover all schools', () => {
    const run = completedRun();
    const r = validReport(run);
    r.agreements[0].references = r.schoolFindings[0].references;
    expect(() => parseRitualSynthesis(JSON.stringify(r), run)).toThrow('RITUAL_AI_INVALID_REPORT');
    const r2 = validReport(run);
    r2.conclusion.references = r2.schoolFindings[0].references;
    expect(() => parseRitualSynthesis(JSON.stringify(r2), run)).toThrow('RITUAL_AI_INVALID_REPORT');
  });

  it('rejects a single-school report that claims cross-school agreement', () => {
    const run = completedRun();
    run.stages = run.stages.slice(0, 1);
    run.plan.stages = run.plan.stages.slice(0, 1);
    const r = validReport(run);
    expect(() => parseRitualSynthesis(JSON.stringify(r), run)).toThrow('RITUAL_AI_INVALID_REPORT');
    r.agreements = [];
    expect(parseRitualSynthesis(JSON.stringify(r), run).verification.schools).toHaveLength(1);
  });

  it('refuses to verify against incomplete saved stages', () => {
    const run = completedRun();
    const r = validReport(run);
    run.stages[0].status = 'pending';
    expect(() => parseRitualSynthesis(JSON.stringify(r), run)).toThrow('RITUAL_AI_INVALID_REPORT');
  });

});
