import type { ChatMessage } from './llmProvider.js';
import { RitualValidationError } from './ritualEvidence.js';
import { buildRitualSynthesisMessages, parseRitualSynthesis, type RitualSynthesisReport } from './ritualSynthesis.js';
import type { StoredRitual } from './ritualStore.js';

export const MAX_SYNTHESIS_CORRECTIONS = 2;
type Generate = (messages: ChatMessage[]) => Promise<string>;

/** Only bounded, server-generated diagnostics are returned to the model.
 * Failed model text is never replayed; every attempt starts with the same original chart snapshot.
 * No chart calculator, DB writes, retry of network errors, or recursive model call is available here.
 */
export async function generateVerifiedRitualReport(run: StoredRitual, generate: Generate): Promise<RitualSynthesisReport> {
  // Freeze a private JSON snapshot, so every verification uses exactly the same inputs.
  const snapshot: StoredRitual = JSON.parse(JSON.stringify(run));
  const initial = buildRitualSynthesisMessages(snapshot);
  const diagnostics: { section: string; code: string }[] = [];
  for (let attempt = 0; attempt <= MAX_SYNTHESIS_CORRECTIONS; attempt++) {
    const messages = initial.map(message => ({ ...message }));
    if (diagnostics.length) {
      messages[0].content += '\n本次是第 ' + attempt + ' 次修正。之前的报告未通过程序校验。请依据原始盘面重新输出完整 JSON，不要复制失败报告、删减必需区块或修改原始结果。';
      messages[0].content += '\n程序校验失败位置及原因：' + JSON.stringify(diagnostics);
    }
    const raw = await generate(messages);
    try {
      const report = parseRitualSynthesis(raw, snapshot);
      return { ...report, generation: { attempts: attempt + 1, corrections: attempt } };
    } catch (error) {
      if (!(error instanceof RitualValidationError) || error.section === 'snapshot'
        || attempt === MAX_SYNTHESIS_CORRECTIONS) throw error;
      diagnostics.push({ section: error.section, code: error.code });
    }
  }
  throw new Error('RITUAL_AI_INVALID_REPORT');
}
