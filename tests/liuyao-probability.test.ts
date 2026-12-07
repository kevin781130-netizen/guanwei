import { describe, it, expect, vi } from 'vitest';
import { liuyaoCalc, mulberry32 } from '../shared/core/engine/liuyao';

describe('六爻三枚公平铜钱起卦', () => {
  it('exhaustively checks all eight equiprobable coin combinations and line mappings', () => {
    const counts = [0, 0, 0, 0];
    const names = ['老阴', '少阳', '少阴', '老阳'];
    for (let bits = 0; bits < 8; bits++) {
      const expected = (bits & 1) + ((bits >> 1) & 1) + ((bits >> 2) & 1);
      const rng = vi.fn(() => (bits + 0.5) / 8);
      const result = liuyaoCalc(rng);
      expect(rng).toHaveBeenCalledTimes(6);
      expect(result.names).toEqual(Array.from({ length: 6 }, () => ({
        backs: expected, nm: names[expected], v: expected % 2,
      })));
      expect(result.yao).toEqual(Array(6).fill(expected % 2));
      expect(result.dongYao).toEqual(expected === 0 || expected === 3 ? [1, 2, 3, 4, 5, 6] : []);
      counts[result.names[0].backs]++;
    }
    expect(counts).toEqual([1, 3, 3, 1]);
  });

  it('retains line order, moving line positions and the original yin/yang convention', () => {
    const buckets = [0, 1, 3, 7, 4, 6];
    let index = 0;
    const r = liuyaoCalc(() => (buckets[index++] + 0.5) / 8);
    expect(index).toBe(6);
    expect(r.names.map(n => n.backs)).toEqual([0, 1, 2, 3, 1, 2]);
    expect(r.yao).toEqual([0, 1, 0, 1, 1, 0]);
    expect(r.dongYao).toEqual([1, 4]);
    expect(r.benGua.name).not.toBe(r.bianGua.name);
  });

  it('matches the corrected seeded sequence and preserves repeatability', () => {
    const a = liuyaoCalc(mulberry32(123));
    const b = liuyaoCalc(mulberry32(123));
    expect(a.names.map(n => n.backs)).toEqual([2, 1, 2, 1, 2, 2]);
    expect(a.dongYao).toEqual([]);
    expect(a).toEqual(b);
  });

  it('has the expected seeded distribution over 60,000 lines without flaky random sampling', () => {
    const rng = mulberry32(20261207);
    const counts = [0, 0, 0, 0];
    const total = 60000;
    for (let i = 0; i < total / 6; i++) {
      for (const line of liuyaoCalc(rng).names) counts[line.backs]++;
    }
    expect(counts.reduce((a, b) => a + b, 0)).toBe(total);
    const expected = [0.125, 0.375, 0.375, 0.125];
    counts.forEach((n, i) => expect(Math.abs(n / total - expected[i])).toBeLessThan(0.01));
    expect(Math.abs((counts[0] + counts[3]) / total - 0.25)).toBeLessThan(0.01);
  });

  it('keeps established static hexagrams and changes only moving lines', () => {
    const date = { y: 2024, m: 1, d: 15 };
    const yang = liuyaoCalc(() => 1.5 / 8, date);
    const yin = liuyaoCalc(() => 3.5 / 8, date);
    const oldYang = liuyaoCalc(() => 7.5 / 8, date);
    const oldYin = liuyaoCalc(() => 0.5 / 8, date);
    expect(yang.benGua.name).toBe('乾为天');
    expect(yin.benGua.name).toBe('坤为地');
    expect(yang.bianGua).toEqual(yang.benGua);
    expect(yin.bianGua).toEqual(yin.benGua);
    expect(oldYang.bianGua).toEqual(yin.benGua);
    expect(oldYin.bianGua).toEqual(yang.benGua);
    expect(oldYang.najia).toEqual(yang.najia);
    expect(oldYin.najia).toEqual(yin.najia);
  });
});
