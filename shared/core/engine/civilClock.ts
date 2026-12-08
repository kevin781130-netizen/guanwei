// Fixed UTC+08 standard time, independent of host timezone and DST.
export const STANDARD_CLOCK = 'utc+08' as const;
export type ClockBasis = typeof STANDARD_CLOCK;
const OFFSET_MS = 8 * 3600_000;

export function civilClock(date: Date, basis?: ClockBasis) {
  if (!Number.isFinite(date.getTime())) throw new Error('INVALID_CLOCK');
  const fixed = basis === STANDARD_CLOCK;
  const d = fixed ? new Date(date.getTime() + OFFSET_MS) : date;
  return fixed
    ? { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes(), sec: d.getUTCSeconds(), ms: d.getUTCMilliseconds() }
    : { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), min: d.getMinutes(), sec: d.getSeconds(), ms: d.getMilliseconds() };
}

export function shiftCivilDate(y: number, m: number, d: number, offset: number): [number, number, number] {
  const date = new Date(Date.UTC(y, m - 1, d + offset));
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
}
