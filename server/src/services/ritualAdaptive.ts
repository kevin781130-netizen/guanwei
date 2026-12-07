// 仅根据已保存的结构字段触发追加；不把象意当作现实证据、概率或跨术吉凶评分。
import type { RitualPlan, RitualStage } from '../../../shared/core/engine/ritualPlanner.js';
import { planRitual } from '../../../shared/core/engine/ritualPlanner.js';
import { availableRitualArts, prepareRitualInputs } from './ritualInputs.js';
import type { PreparedRitualInputs } from './ritualOrchestrator.js';

export interface AdaptiveCandidate {
  stage: RitualStage;
  inputs: Record<string, unknown>;
}
interface CompletedReading {
  stage: RitualStage;
  status: string;
  resultRaw: unknown;
}
type Decision = NonNullable<RitualPlan['adaptiveDecision']>;
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** 冻结起占时的输入；后续不重新读取或猜测出生档案。基础两术仍按原规划执行。 */
export function prepareAdaptiveRitual(plan: RitualPlan, profile: unknown, ritualAt: Date): {
  plan: RitualPlan; inputs: PreparedRitualInputs; reserve: AdaptiveCandidate[];
} {
  const base = { ...plan, stages: plan.stages.slice(0, 2) };
  const inputs = prepareRitualInputs(base, profile, ritualAt);
  if (plan.maxStages !== 3 || base.stages.length !== 2) return { plan: base, inputs, reserve: [] };

  const used = new Set(base.stages.map(s => s.artId));
  const candidates: RitualStage[] = plan.stages.slice(2, 3);
  const alternative = planRitual({ question: plan.question, maxStages: 1, hasBirthProfile: false,
    availableArts: availableRitualArts(profile).filter(id => !used.has(id) && !candidates.some(s => s.artId === id)),
  }).stages[0];
  if (alternative?.kind === 'event' && alternative.suitability === true) {
    candidates.push({ ...alternative, role: 'cross_check', priority: 3,
      reason: alternative.artName + '可补充本题的另一事件参照。' });
  }
  const reserve = candidates.map(stage => {
    const prepared = prepareRitualInputs({ ...base, stages: [stage] }, profile, ritualAt)[stage.artId];
    if (!prepared) throw new Error('RITUAL_ADAPTIVE_MISSING_INPUTS');
    return { stage, inputs: prepared };
  });
  return { plan: base, inputs, reserve };
}

/** v1: inspect only known native engine fields, never model text or caller-supplied scoring. */
export function chooseAdaptiveStage(readings: readonly CompletedReading[], reserve: readonly AdaptiveCandidate[]): {
  candidate: AdaptiveCandidate | null; decision: Decision;
} {
  if (readings.length !== 2 || readings.some(r => r.status !== 'completed' || r.resultRaw == null)) {
    throw new Error('RITUAL_ADAPTIVE_NOT_READY');
  }
  const signals: string[] = [];
  for (const reading of readings) {
    const raw = record(reading.resultRaw);
    if (!raw) continue;
    if (reading.stage.artId === 'tarot' && Array.isArray(raw.cards)) {
      const cards = raw.cards.map(record);
      if (cards.length >= 2 && cards.every(c => typeof c?.reversed === 'boolean')
        && cards.some(c => c?.reversed === true) && cards.some(c => c?.reversed === false)) {
        signals.push('TAROT_MIXED_ORIENTATION');
      }
    }
    if (reading.stage.artId === 'liuyao' && Array.isArray(raw.dongYao)
      && raw.dongYao.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 6)
      && new Set(raw.dongYao).size >= 3) signals.push('LIUYAO_MULTIPLE_CHANGING_LINES');
    if (reading.stage.artId === 'liuren' && (raw.chuanMethod === '返吟课' || raw.chuanMethod === '伏吟课')) {
      signals.push('LIUREN_REPEAT_PATTERN');
    }
  }
  const used = new Set(readings.map(r => r.stage.artId));
  const eligible = reserve.filter(c => c.stage.priority === 3 && !used.has(c.stage.artId));
  if (!signals.length || !eligible.length) return { candidate: null, decision: {
    action: 'stop', signals, reason: signals.length ? '没有适配的额外术数，保留现有盘面。' : '未触发额外参照规则，结束起占；不代表结论已获验证。',
  }};
  const preferredKind = signals.includes('TAROT_MIXED_ORIENTATION') ? 'natal' : 'event';
  const candidate = eligible.find(c => c.stage.kind === preferredKind) || eligible[0];
  const reason = '已保存盘面出现预设的多重象征或变动特征，追加' + candidate.stage.artName + '作为补充视角；此规则不代表预测准确率或吉凶冲突。';
  return { candidate: { ...candidate, stage: { ...candidate.stage, reason } },
    decision: { action: 'append', signals, reason, artId: candidate.stage.artId } };
}
