// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { parseReport, parseSections } from '../server/src/services/aiReport';
const valid = {
  title: '观微解读报告',
  overview: '这是一段足够完整的总览内容，用来说明报告核心判断。',
  rawReading: { summary: '这是依据实际盘面生成的原始解读摘要，包含关键事实。', keyPoints: ['盘面事实一'] },
  situation: '当前处境存在多重因素交织，需要先辨明事实再作选择。',
  trend: '近期宜整理资源，中期观察变化，远期再决定长期方向。',
  timing: '时机判断应结合实际条件，不宜将单一日期视为必然结果。',
  advice: '建议先核实信息，再逐步执行，并保留调整空间。',
  conclusion: '以上内容仅供参考，不构成现实决策依据。',
  disclaimer: '凡占问所得，仅供修身养性、怡情遣兴之用，不构成决策依据。',
};
describe('portable AI report parser', () => {
  it('normalizes a complete divination report and derives sections', () => {
    const report = parseReport(JSON.stringify(valid), 'zhanwen');
    expect(report.quality).toBe('ok');
    expect(report.situation).toContain('当前处境');
    expect(parseSections(JSON.stringify(valid)).length).toBeGreaterThan(3);
  });
  it('does not mark incomplete or malformed model output as accepted', () => {
    expect(parseReport('not-json', 'zhanwen').quality).not.toBe('ok');
    expect(parseReport(JSON.stringify({ overview: '只有總覽內容，其他欄位缺失。' }), 'zhanwen').quality).toBe('poor');
  });
});
