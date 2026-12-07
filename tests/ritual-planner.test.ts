import { describe, expect, it } from 'vitest';
import { planRitual } from '../shared/core/engine/ritualPlanner';

describe('ORACLE TEMPLE Ritual Planner', () => {
  it('感情问题无出生档案：塔罗主占，六壬交叉参照，不启动命盘', () => {
    const plan = planRitual({ question: '我和他会复合吗' });

    expect(plan.domain).toBe('love');
    expect(plan.scene).toBe('love');
    expect(plan.stages.map((stage) => stage.artId)).toEqual(['tarot', 'liuren']);
    expect(plan.stages.map((stage) => stage.role)).toEqual(['primary', 'cross_check']);
    expect(plan.stages.every((stage) => stage.kind === 'event')).toBe(true);
    expect(plan.warnings).toContain('未提供已验证的出生档案，已跳过命盘类术数。');
  });

  it('感情问题有出生档案：追加一个命盘背景术数，不重复启动八字与紫微', () => {
    const plan = planRitual({ question: '我和他会复合吗', hasBirthProfile: true });

    expect(plan.stages.map((stage) => stage.artId)).toEqual(['tarot', 'liuren', 'ziwei']);
    expect(plan.stages[2].role).toBe('natal_context');
    expect(plan.stages[2].kind).toBe('natal');
  });

  it('即时择时只启动奇门与小六壬，不强行加入命盘', () => {
    const plan = planRitual({
      question: '我什么时候出发比较好',
      hasBirthProfile: true,
    });

    expect(plan.domain).toBe('timing');
    expect(plan.stages.map((stage) => stage.artId)).toEqual(['qimen', 'xiaoliuren']);
    expect(plan.stages.every((stage) => stage.kind === 'event')).toBe(true);
  });

  it('寻物问题优先六爻，再以小六壬交叉参照', () => {
    const plan = planRitual({ question: '我的东西丢了能找到吗' });

    expect(plan.domain).toBe('lost');
    expect(plan.stages.map((stage) => stage.artId)).toEqual(['liuyao', 'xiaoliuren']);
  });

  it('只使用运行环境声明可用的术数，不选择不适配引擎', () => {
    const plan = planRitual({
      question: '我和他会复合吗',
      availableArts: ['qimen', 'tarot'],
    });

    expect(plan.stages.map((stage) => stage.artId)).toEqual(['tarot']);
  });

  it('maxStages 可限制数量且最大不超过三种', () => {
    const one = planRitual({ question: '我和他会复合吗', hasBirthProfile: true, maxStages: 1 });
    const capped = planRitual({ question: '我和他会复合吗', hasBirthProfile: true, maxStages: 99 });

    expect(one.stages).toHaveLength(1);
    expect(capped.maxStages).toBe(3);
    expect(capped.stages).toHaveLength(3);
  });

  it('健康问题附带非医疗用途警示', () => {
    const plan = planRitual({ question: '我最近身体健康状况如何' });

    expect(plan.domain).toBe('health');
    expect(plan.warnings.some((warning) => warning.includes('不作医学诊断'))).toBe(true);
  });

  it('空白问题明确拒绝规划', () => {
    expect(() => planRitual({ question: '   ' })).toThrow('RitualPlanner 需要非空问题');
  });

  it('routes Traditional Chinese love questions while retaining the original question', () => {
    const original = '我和他會複合嗎？';
    const plan = planRitual({ question: original, hasBirthProfile: true });
    expect(plan.question).toBe(original);
    expect(plan.domain).toBe('love');
    expect(plan.scene).toBe('love');
    expect(plan.stages.map(s => s.artId)).toEqual(['tarot', 'liuren', 'ziwei']);
  });

  it('keeps Traditional Chinese timing and health routing consistent', () => {
    expect(planRitual({ question: '我什麼時候出發比較好？' }).stages.map(s => s.artId)).toEqual(['qimen', 'xiaoliuren']);
    const health = planRitual({ question: '我的身體健康狀況如何？' });
    expect(health.domain).toBe('health');
    expect(health.warnings.some(w => w.includes('不作医学诊断'))).toBe(true);
  });

});
