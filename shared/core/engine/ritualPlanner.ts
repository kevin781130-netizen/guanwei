// ORACLE TEMPLE 仪式规划器：只负责选择术数，不执行排盘或调用 AI
import type { ChartArtId } from './chart.js';
import { analyzeQuestionFit, artNameOf, detectDomain, type QuestionDomain } from './questionFit.js';
import { analyzeQuestion } from './semanticAnalyzer.js';
import { normalizeQuestionKeywords } from './questionKeywords.js';

export const RITUAL_ART_IDS = [
  'bazi', 'ziwei', 'astrology', 'qimen', 'meihua',
  'liuyao', 'liuren', 'xiaoliuren', 'tarot',
] as const satisfies readonly ChartArtId[];

export type RitualStageRole = 'primary' | 'cross_check' | 'natal_context';
export type RitualStageKind = 'event' | 'natal';

export interface RitualPlannerInput {
  question: string;
  /** 必须是已验证可用于命盘计算的出生档案；未知时辰由后续输入适配器显式处理。 */
  hasBirthProfile?: boolean;
  /** 单场最多启动几种术数；上限固定为 3，避免无节制扩张。 */
  maxStages?: number;
  /** 运行环境实际可用的术数子集；省略时使用全部九术。 */
  availableArts?: readonly ChartArtId[];
}

export interface RitualStage {
  artId: ChartArtId;
  artName: string;
  role: RitualStageRole;
  kind: RitualStageKind;
  suitability: true | 'partial';
  priority: number;
  reason: string;
}

export interface RitualPlan {
  question: string;
  domain: QuestionDomain;
  domainLabel: string;
  scene: string;
  sceneLabel: string;
  semanticConfidence: number;
  maxStages: number;
  stages: RitualStage[];
  warnings: string[];
  /** Optional third-school decision, based on saved symbolic features, not predictive confidence. */
  adaptiveDecision?: { action: 'append' | 'stop'; reason: string; signals: string[]; artId?: ChartArtId; source?: 'ai' | 'rules' | 'recovery'; unresolved?: string; references?: { artId: ChartArtId; field: string; value: string }[] };
}

const EVENT_ART_PREFERENCE: Record<QuestionDomain, readonly ChartArtId[]> = {
  timing: ['qimen', 'xiaoliuren', 'liuyao', 'meihua'],
  direction: ['qimen', 'xiaoliuren', 'meihua', 'liuyao'],
  lost: ['liuyao', 'xiaoliuren', 'liuren', 'meihua'],
  decision: ['liuyao', 'meihua', 'qimen', 'tarot', 'liuren'],
  love: ['tarot', 'liuren', 'meihua', 'liuyao'],
  career: ['liuyao', 'qimen', 'liuren', 'meihua', 'tarot'],
  wealth: ['liuyao', 'qimen', 'meihua', 'liuren', 'tarot'],
  health: ['tarot', 'liuren', 'liuyao', 'meihua'],
  person: ['liuren', 'liuyao', 'meihua', 'tarot'],
  mind: ['tarot', 'meihua', 'liuren'],
  general: ['meihua', 'tarot', 'liuyao'],
};

const NATAL_ART_PREFERENCE: Partial<Record<QuestionDomain, readonly ChartArtId[]>> = {
  decision: ['bazi', 'ziwei', 'astrology'],
  love: ['ziwei', 'bazi', 'astrology'],
  career: ['bazi', 'ziwei', 'astrology'],
  wealth: ['bazi', 'ziwei', 'astrology'],
  health: ['bazi', 'ziwei', 'astrology'],
  person: ['ziwei', 'bazi', 'astrology'],
  mind: ['bazi', 'ziwei', 'astrology'],
  general: ['bazi', 'ziwei', 'astrology'],
};

const NATAL_ARTS = new Set<ChartArtId>(['bazi', 'ziwei', 'astrology']);

function normalizeMaxStages(value?: number): number {
  if (value === undefined || !Number.isFinite(value)) return 3;
  return Math.max(1, Math.min(3, Math.floor(value)));
}

function firstMatching(
  candidates: readonly ChartArtId[],
  available: ReadonlySet<ChartArtId>,
  fits: ReadonlyMap<ChartArtId, ReturnType<typeof analyzeQuestionFit>>,
  accepts: (suitability: boolean | 'partial') => boolean,
  excluded: ReadonlySet<ChartArtId> = new Set(),
): ChartArtId | undefined {
  return candidates.find((artId) => {
    if (!available.has(artId) || excluded.has(artId)) return false;
    const fit = fits.get(artId);
    return !!fit && accepts(fit.suitable);
  });
}

function makeStage(
  artId: ChartArtId,
  role: RitualStageRole,
  priority: number,
  domainLabel: string,
  fits: ReadonlyMap<ChartArtId, ReturnType<typeof analyzeQuestionFit>>,
): RitualStage {
  const fit = fits.get(artId);
  if (!fit || fit.suitable === false) throw new Error('RITUAL_UNSUITABLE_STAGE');
  const kind: RitualStageKind = NATAL_ARTS.has(artId) ? 'natal' : 'event';
  const fitLabel = fit.suitable === true ? '高度适配' : '部分适配';
  const roleLabel = role === 'primary'
    ? '主占'
    : role === 'cross_check' ? '交叉参照' : '命盘背景';
  return {
    artId,
    artName: artNameOf(artId),
    role,
    kind,
    suitability: fit.suitable,
    priority,
    reason: '问题归类为「' + domainLabel + '」；' + artNameOf(artId) + '对此领域' + fitLabel + '，作为' + roleLabel + '。',
  };
}

/**
 * 纯函数：依据问题适配矩阵规划一场仪式。
 * 不抽牌、不起卦、不访问数据库、不调用 LLM；同一输入始终得到同一顺序。
 */
export function planRitual(input: RitualPlannerInput): RitualPlan {
  const question = input.question.trim();
  if (!question) throw new Error('RitualPlanner 需要非空问题');

  const maxStages = normalizeMaxStages(input.maxStages);
  const available = new Set<ChartArtId>(
    (input.availableArts ?? RITUAL_ART_IDS).filter((id) => (RITUAL_ART_IDS as readonly string[]).includes(id)),
  );
  const detected = detectDomain(question);
  const semantic = analyzeQuestion(normalizeQuestionKeywords(question));
  const fits = new Map<ChartArtId, ReturnType<typeof analyzeQuestionFit>>(
    RITUAL_ART_IDS.map((artId) => [artId, analyzeQuestionFit(artId, question)]),
  );
  const stages: RitualStage[] = [];
  const warnings: string[] = [];
  const eventPreference = EVENT_ART_PREFERENCE[detected.domain];

  // 主占优先取完全适配术数；没有完全适配项时才退到部分适配。
  const primary = firstMatching(eventPreference, available, fits, (s) => s === true)
    ?? firstMatching(eventPreference, available, fits, (s) => s === 'partial')
    ?? firstMatching(
      RITUAL_ART_IDS.filter((id) => !NATAL_ARTS.has(id)),
      available,
      fits,
      (s) => s === true,
    )
    ?? firstMatching(
      RITUAL_ART_IDS.filter((id) => !NATAL_ARTS.has(id)),
      available,
      fits,
      (s) => s === 'partial',
    );

  if (primary) stages.push(makeStage(primary, 'primary', 1, detected.label, fits));

  // 第二术只选择完全适配且与主占不同的事件术数，避免为了凑数加入弱匹配。
  if (stages.length < maxStages && primary) {
    const crossCheck = firstMatching(
      eventPreference,
      available,
      fits,
      (s) => s === true,
      new Set([primary]),
    );
    if (crossCheck) stages.push(makeStage(crossCheck, 'cross_check', stages.length + 1, detected.label, fits));
  }

  // 命盘只作为长期背景；寻物、择时、方位等即时问题不强行加入命盘。
  const natalPreference = NATAL_ART_PREFERENCE[detected.domain] ?? [];
  if (stages.length < maxStages && input.hasBirthProfile === true && natalPreference.length) {
    const natal = firstMatching(natalPreference, available, fits, (s) => s === true)
      ?? firstMatching(natalPreference, available, fits, (s) => s === 'partial');
    if (natal) stages.push(makeStage(natal, 'natal_context', stages.length + 1, detected.label, fits));
  }

  if (input.hasBirthProfile !== true && natalPreference.length) {
    warnings.push('未提供已验证的出生档案，已跳过命盘类术数。');
  }
  if (detected.domain === 'health') {
    warnings.push('健康相关内容仅作自我观照，不作医学诊断、治疗或急救决策依据。');
  }
  if (stages.length === 0) {
    warnings.push('当前可用术数中没有适配此问题的引擎；未启动任何排盘。');
  }

  return {
    question,
    domain: detected.domain,
    domainLabel: detected.label,
    scene: semantic.scene,
    sceneLabel: semantic.sceneLabel,
    semanticConfidence: semantic.confidence,
    maxStages,
    stages,
    warnings,
  };
}
