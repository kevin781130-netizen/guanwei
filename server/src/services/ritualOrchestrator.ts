// ORACLE TEMPLE 跨術执行核心：只调度既有 chartCalc，不自行推演或解读。
import { chartCalc, type ChartArtId } from '../../../shared/core/engine/chart.js';
import { RITUAL_ART_IDS, type RitualPlan, type RitualStage } from '../../../shared/core/engine/ritualPlanner.js';

export type PreparedRitualInputs = Partial<Record<ChartArtId, Record<string, unknown>>>;
export type RitualCalculator = (artId: ChartArtId, inputs: Record<string, unknown>) => unknown;

export interface RitualStageSnapshot {
  stage: RitualStage;
  inputs: Record<string, unknown>;
  resultRaw: unknown;
}

export type RitualExecutionResult =
  | { status: 'completed' | 'no_stages'; completed: RitualStageSnapshot[] }
  | { status: 'failed'; completed: RitualStageSnapshot[]; failure: { artId: ChartArtId; code: 'CHART_FAILED' }; notRun: ChartArtId[] };

const NATAL_ARTS = new Set<ChartArtId>(['bazi', 'ziwei', 'astrology']);
const ALLOWED_ARTS = new Set<ChartArtId>(RITUAL_ART_IDS);

// 先检查整个计划及准备好的输入；任何结构错误均在首次抽牌前拒绝。
// 这是内部服务契约，不接收 HTTP 客户端自行提交的 plan 或 inputs。
export function prepareStages(plan: RitualPlan, inputs: PreparedRitualInputs) {
  if (!Number.isInteger(plan.maxStages) || plan.maxStages < 1 || plan.maxStages > 3
    || !Array.isArray(plan.stages) || plan.stages.length > plan.maxStages) {
    throw new Error('RITUAL_INVALID_STAGE_COUNT');
  }
  const seen = new Set<ChartArtId>();
  return plan.stages.map((stage, index) => {
    if (!ALLOWED_ARTS.has(stage.artId) || seen.has(stage.artId) || stage.priority !== index + 1
      || stage.kind !== (NATAL_ARTS.has(stage.artId) ? 'natal' : 'event')
      || (stage.suitability !== true && stage.suitability !== 'partial')) {
      throw new Error('RITUAL_INVALID_STAGE');
    }
    seen.add(stage.artId);
    const prepared = Object.prototype.hasOwnProperty.call(inputs, stage.artId) ? inputs[stage.artId] : undefined;
    if (!prepared || typeof prepared !== 'object' || Array.isArray(prepared)) {
      throw new Error('RITUAL_MISSING_INPUTS:' + stage.artId);
    }
    return { stage: structuredClone(stage), inputs: structuredClone(prepared) };
  });
}

/** 唯一单阶段调用入口，内存执行与持久化执行共同使用。 */
export function calculateStageSnapshot(stage: RitualStage, inputs: Record<string, unknown>, calculate: RitualCalculator = chartCalc): RitualStageSnapshot {
  const raw = calculate(stage.artId, structuredClone(inputs));
  if (raw == null) throw new Error('RITUAL_EMPTY_CHART');
  return { stage: structuredClone(stage), inputs: structuredClone(inputs), resultRaw: structuredClone(raw) };
}

/**
 * 按计划顺序执行，每一术最多调用一次。
 * preparedInputs 由可信的服务端输入适配器提供，负责术数专属字段的校验及转换。
 * 成功结果以独立快照保存于返回对象；出错立即停止，保留先前结果。
 * 不自动重试，不调用模型，不写库。跨进程保存/恢复须由后续持久化层实现。
 */
export function executeRitual(
  plan: RitualPlan,
  preparedInputs: PreparedRitualInputs,
  calculate: RitualCalculator = chartCalc,
): RitualExecutionResult {
  const prepared = prepareStages(plan, preparedInputs);
  const completed: RitualStageSnapshot[] = [];
  if (prepared.length === 0) return { status: 'no_stages', completed };

  for (const [index, item] of prepared.entries()) {
    try {
      completed.push(calculateStageSnapshot(item.stage, item.inputs, calculate));
    } catch {
      return {
        status: 'failed',
        completed,
        failure: { artId: item.stage.artId, code: 'CHART_FAILED' },
        notRun: prepared.slice(index + 1).map((next) => next.stage.artId),
      };
    }
  }

  return { status: 'completed', completed };
}
