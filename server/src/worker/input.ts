const DANGEROUS_KEYS = ['__proto__', 'constructor', 'prototype'];

function isSafeKey(k: string): boolean { return !DANGEROUS_KEYS.includes(k); }
function cleanString(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
/** 出生档案白名单校验：仅保留已知字段，限制长度/数值范围 */
export function sanitizeProfile(input: any): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const p = input as Record<string, any>;
  const out: Record<string, unknown> = {};
  if (typeof p.birthDate === 'string' && /^\d{4}-\d{1,2}-\d{1,2}$/.test(p.birthDate)) out.birthDate = p.birthDate.slice(0, 10);
  if (typeof p.birthTime === 'string' && /^\d{1,2}:\d{2}$/.test(p.birthTime)) out.birthTime = p.birthTime.slice(0, 5);
  if (Number.isInteger(p.birthHourIndex) && p.birthHourIndex >= -1 && p.birthHourIndex <= 11) out.birthHourIndex = p.birthHourIndex;
  if (typeof p.birthTimeUnknown === 'boolean') out.birthTimeUnknown = p.birthTimeUnknown;
  if (p.gender === '男' || p.gender === '女') out.gender = p.gender;
  if (p.location === null) out.location = null;
  if (p.location && typeof p.location === 'object' && !Array.isArray(p.location)) {
    const l = p.location as Record<string, any>;
    const lng = Number(l.lng), lat = Number(l.lat);
    if (Number.isFinite(lng) && lng >= -180 && lng <= 180 && Number.isFinite(lat) && lat >= -90 && lat <= 90) {
      out.location = { province: cleanString(l.province, 40), city: cleanString(l.city, 40), district: cleanString(l.district, 40), lng, lat };
    }
  }
  if (Array.isArray(p.lifeEvents)) {
    out.lifeEvents = p.lifeEvents.slice(0, 50)
      .filter((e: any) => e && typeof e === 'object' && Number.isInteger(e.year) && e.year >= 1900 && e.year <= 2200)
      .map((e: any) => ({ year: e.year, text: cleanString(e.text, 200) }));
  }
  for (const k of Object.keys(out)) if (!isSafeKey(k)) delete out[k];
  if (JSON.stringify(out).length > 20000) return null;
  return out;
}
/** 记录同步校验：整表覆盖须限条数与单条体积 */
export function sanitizeRecords(input: any): Record<string, unknown>[] | null {
  if (!Array.isArray(input)) return null;
  if (input.length > 2000) return null;
  for (const item of input) {
    if (item && typeof item === 'object' && JSON.stringify(item).length > 20000) return null;
    if (item && typeof item === 'object' && Object.keys(item).some(k => !isSafeKey(k))) return null;
  }
  return input;
}


export const defaultGuestProfile = { birthDate:'1990-06-15', birthTime:'12:00', birthHourIndex:6, gender:'男', location:null };
