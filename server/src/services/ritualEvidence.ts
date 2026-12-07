import type { ChartArtId } from '../../../shared/core/engine/chart.js';

export interface RitualEvidenceRef {
  artId: ChartArtId;
  field: string;
  value: string;
}
export interface EvidenceSource {
  artId: ChartArtId;
  resultRaw: unknown;
}

/** Resolve only own JSON scalar properties, never inherited properties or array metadata. */
export function scalarAt(value: unknown, field: string): string | null {
  if (!field || field.length > 180) return null;
  let current = value;
  const parts = field.split('.');
  if (parts.length > 12) return null;
  for (const key of parts) {
    if (!key || ['__proto__', 'prototype', 'constructor'].includes(key)
      || current === null || typeof current !== 'object'
      || (Array.isArray(current) && !/^(0|[1-9]\d*)$/.test(key))
      || !Object.prototype.hasOwnProperty.call(current, key)) return null;
    current = (current as Record<string, unknown>)[key];
  }
  if (typeof current === 'number') return Number.isFinite(current) ? String(current) : null;
  return typeof current === 'string' || typeof current === 'boolean' ? String(current) : null;
}

/** Validate exact value and school; no inference about the meaning of a cited fact. */
export function verifyEvidence(value: unknown, sources: readonly EvidenceSource[], minSchools = 1): RitualEvidenceRef[] {
  const invalid = () => new Error('RITUAL_AI_INVALID_REPORT');
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) throw invalid();
  const seen = new Set<string>();
  const schools = new Set<string>();
  const verified: RitualEvidenceRef[] = [];
  for (const ref of value) {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)
      || typeof ref.artId !== 'string' || typeof ref.field !== 'string'
      || typeof ref.value !== 'string' || !ref.value.trim() || ref.value.length > 500) throw invalid();
    const source = sources.find(s => s.artId === ref.artId);
    const key = ref.artId + ':' + ref.field;
    if (!source || seen.has(key) || scalarAt(source.resultRaw, ref.field) !== ref.value) throw invalid();
    seen.add(key);
    schools.add(source.artId);
    verified.push({ artId: source.artId, field: ref.field, value: ref.value });
  }
  if (schools.size < minSchools) throw invalid();
  return verified;
}
