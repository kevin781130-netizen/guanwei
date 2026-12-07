// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { scalarAt, verifyEvidence } from '../server/src/services/ritualEvidence';
import type { EvidenceSource } from '../server/src/services/ritualEvidence';

const raw = { cards: [{ name: '愚者', reversed: false }], number: 0, obj: { a: '甲' } };
const sources: EvidenceSource[] = [{ artId: 'tarot', resultRaw: raw }, { artId: 'bazi', resultRaw: { pillars: [{ gan: '甲', zhi: '子' }] } }];
const card = { artId: 'tarot', field: 'cards.0.name', value: '愚者' };
const pillar = { artId: 'bazi', field: 'pillars.0.gan', value: '甲' };

describe('Ritual evidence verifier', () => {
  it('resolves exact nested strings, booleans and zero values', () => {
    expect(scalarAt(raw, 'cards.0.name')).toBe('愚者');
    expect(scalarAt(raw, 'cards.0.reversed')).toBe('false');
    expect(scalarAt(raw, 'number')).toBe('0');
  });
  it('rejects inherited fields, objects, array metadata and invalid paths', () => {
    for (const field of ['constructor.name', '__proto__.toString', 'cards.length', 'cards.00.name', 'cards.8.name', 'obj', 'obj..a']) {
      expect(scalarAt(raw, field)).toBeNull();
    }
    expect(scalarAt({ n: Infinity }, 'n')).toBeNull();
  });
  it('checks each reference against its own school and rejects duplicate paths', () => {
    expect(verifyEvidence([card, pillar], sources, 2)).toEqual([card, pillar]);
    for (const refs of [[card, card], [{ ...card, artId: 'bazi' }], [{ ...card, value: '月亮' }], [{ ...card, field: 'cards.0.reversed', value: false }]]) {
      expect(() => verifyEvidence(refs, sources)).toThrow('RITUAL_AI_INVALID_REPORT');
    }
    expect(() => verifyEvidence([card], sources, 2)).toThrow('RITUAL_AI_INVALID_REPORT');
  });
});
