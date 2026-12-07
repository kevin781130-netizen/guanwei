// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { civilClock, STANDARD_CLOCK, shiftCivilDate } from '../shared/core/engine/civilClock';
import { getJieQiTableExact, currentJieqiNameExact, isAfterJie } from '../shared/core/engine/calendar';
import { chartCalc } from '../shared/core/engine/chart';
import { trueSolarTime } from '../shared/core/engine/trueSolarTime';
import { planRitual } from '../shared/core/engine/ritualPlanner';
import { prepareRitualInputs } from '../server/src/services/ritualInputs';

describe('Ritual fixed standard-time clock', () => {
  it('uses a fixed +08 civil clock across midnight and leap days', () => {
    expect(civilClock(new Date('2024-02-28T16:00:01.123Z'), STANDARD_CLOCK)).toEqual({ y: 2024, m: 2, d: 29, h: 0, min: 0, sec: 1, ms: 123 });
    expect(shiftCivilDate(2024, 2, 29, 1)).toEqual([2024, 3, 1]);
    expect(shiftCivilDate(2026, 12, 31, 1)).toEqual([2027, 1, 1]);
    expect(() => civilClock(new Date(NaN), STANDARD_CLOCK)).toThrow('INVALID_CLOCK');
  });

  it('preserves prepared inputs and deterministic chart outputs under different host timezones', () => {
    const old = process.env.TZ;
    const instant = new Date('2026-12-07T15:30:00Z');
    const base = planRitual({ question: '我什么时候出发比较好', maxStages: 1 });
    const snapshots: unknown[] = [];
    try {
      for (const tz of ['UTC', 'Asia/Taipei', 'America/Los_Angeles']) {
        process.env.TZ = tz;
        const values = ['qimen', 'liuren', 'meihua', 'xiaoliuren', 'liuyao', 'bazi', 'ziwei'] as const;
        const profile = { birthDate: '2000-02-29', birthTime: '08:30', gender: '女', location: { lng: 116.4, lat: 39.9 } };
        const outputs = values.map(artId => {
          const plan = { ...base, stages: [{ ...base.stages[0], artId }] };
          const input = prepareRitualInputs(plan, profile, instant)[artId];
          const random = vi.spyOn(Math, 'random').mockReturnValue(0.4);
          try { return { input, result: chartCalc(artId, input) }; }
          finally { random.mockRestore(); }
        });
        snapshots.push({ outputs, solar: trueSolarTime(2024, 7, 1, 12, 0, 116.4) });
      }
      expect(snapshots[1]).toEqual(snapshots[0]);
      expect(snapshots[2]).toEqual(snapshots[0]);
    } finally { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
  });

  it('uses the actual second of a solar term rather than rounding to the hour', () => {
    const cross = getJieQiTableExact(2024).find(j => j.name === '立春' && civilClock(j.time, STANDARD_CLOCK).y === 2024)!;
    expect(cross).toBeTruthy();
    for (const delta of [-1000, 1000]) {
      const datetime = new Date(cross.time.getTime() + delta).toISOString();
      const c = civilClock(new Date(datetime), STANDARD_CLOCK);
      const name = currentJieqiNameExact(c.y, c.m, c.d, c.h, c.min, c.sec, c.ms);
      const q = chartCalc('qimen', { datetime, clockBasis: STANDARD_CLOCK }) as { jqName: string };
      expect(q.jqName).toBe(name);
      expect(name === '立春').toBe(delta > 0);
    }
    expect(isAfterJie(2024, 1, 1, 0, 0, '立春')).toBe(false);
    expect(isAfterJie(2024, 3, 1, 0, 0, '立春')).toBe(true);
  });

  it('preserves the existing night-Zi day-pillar rule across year rollover', () => {
    const read = (datetime: string) => chartCalc('qimen', { datetime, clockBasis: STANDARD_CLOCK }) as { dayGZ: string; hourGZ: string };
    const before = read('2026-12-31T22:59:00+08:00');
    const zi = read('2026-12-31T23:00:00+08:00');
    const midnight = read('2027-01-01T00:00:00+08:00');
    expect(zi.dayGZ).not.toBe(before.dayGZ);
    expect(zi.dayGZ).toBe(midnight.dayGZ);
    expect(zi.hourGZ).toBe(midnight.hourGZ);
  });

  it('keeps the solar-term instant on the original birth date when longitude shifts the civil day', () => {
    const input = { y: 2000, m: 2, d: 4, hourIndex: 0, time: '00:05', gender: '男', referenceAt: '2026-12-07T15:00:00Z' };
    const plain = chartCalc('bazi', input) as any;
    const west = chartCalc('bazi', { ...input, location: { lng: 75, lat: 39 } }) as any;
    expect(west.trueSolar.dateOffset).toBe(-1);
    expect(west.liunian.year).toBe(plain.liunian.year);
    expect(west.yearGZ).toBe(plain.yearGZ);
    expect(west.monthGZ).toBe(plain.monthGZ);
  });

  it('freezes natal year context at the saved ritual instant rather than execution date', () => {
    const b = { y: 2000, m: 2, d: 29, hourIndex: 4, time: '08:30', gender: '女', referenceAt: '2024-12-31T16:00:00Z' };
    const first = chartCalc('bazi', b) as any;
    expect(first.liunian.year).toBe(2024);
    expect((chartCalc('bazi', { ...b, referenceAt: '2025-03-01T00:00:00Z' }) as any).liunian.year).toBe(2025);
    const zi = { ganzhi: '庚辰', month: 1, day: 25, hour: 4, gender: '女', birthYear: 2000, referenceAt: b.referenceAt };
    expect((chartCalc('ziwei', zi) as any).nominalAge).toBe(26);
  });
});
