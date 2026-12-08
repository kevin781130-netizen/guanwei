import type { OracleRun } from '@/services/api';

type Stage = OracleRun['stages'][number];
const glyphs: Record<string,string> = { bazi:'四柱',ziwei:'✺',astrology:'☉',qimen:'九宫',meihua:'☷',liuyao:'☰',liuren:'✧',xiaoliuren:'六宫' };
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
export default function OracleStageReveal({ item, animate, stageIndex }: { item: Stage; animate: boolean; stageIndex: number }) {
  if (item.status !== 'completed' || item.resultRaw == null) return null;
  if (item.stage.artId !== 'tarot') return <div className="oracle-stage-symbol">
    <span aria-hidden="true">{glyphs[item.stage.artId] || '✦'}</span><small>{item.stage.artName} · 盘面已保存</small>
  </div>;
  const raw = record(item.resultRaw);
  if (!raw || !Array.isArray(raw.cards)) return null;
  const spread = record(raw.spread);
  const positions: unknown[] = Array.isArray(spread?.positions) ? spread.positions : [];
  return <div className="oracle-cards" aria-label="已保存的塔罗牌面">{raw.cards.map((value, i) => {
    const card = record(value);
    if (!card || typeof card.name !== 'string' || typeof card.reversed !== 'boolean') return null;
    const pos = record(positions[i]);
    return <div key={i} className={'oracle-card' + (card.reversed ? ' is-reversed' : '') + (animate ? ' oracle-flip' : '')}
      style={{ animationDelay: animate ? (stageIndex * 750 + i * 160) + 'ms' : undefined }}>
      <small>{typeof pos?.name === 'string' ? pos.name : '第 ' + (i + 1) + ' 张'}</small>
      <span className="oracle-card-glyph" aria-hidden="true">✦</span>
      <strong>{card.name}</strong><small>{card.reversed ? '逆位' : '正位'}</small>
    </div>;
  })}</div>;
}
