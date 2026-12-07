// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Solar, Lunar } from 'lunar-typescript';
import { chartCalc, CHART_ARTS, type ChartArtId } from '../shared/core/engine/chart';
import { ziweiCalc } from '../shared/core/engine/ziwei';
import { planRitual, type RitualPlan } from '../shared/core/engine/ritualPlanner';
import { availableRitualArts, inspectBirthProfile, prepareRitualInputs } from '../server/src/services/ritualInputs';

const clock = new Date('2026-12-07T23:15:00+08:00');
const profile = {
  birthDate: '2000-02-29', birthTime: '08:30', birthHourIndex: 4, gender: '女',
  location: { province: '北京', city: '北京', district: '', lng: 116.4, lat: 39.9 },
};
function single(artId: ChartArtId): RitualPlan {
  const base = planRitual({ question: '我和他会复合吗', maxStages: 1 });
  const natal = ['bazi', 'ziwei', 'astrology'].includes(artId);
  return { ...base, stages: [{ ...base.stages[0], artId, kind: natal ? 'natal' : 'event', role: natal ? 'natal_context' : 'primary' }] };
}

describe('ORACLE TEMPLE input adapters', () => {
  it('prepares all nine supported schools with the existing dispatcher contract', () => {
    for (const art of CHART_ARTS) {
      const inputs = prepareRitualInputs(single(art), profile, clock);
      expect(Object.keys(inputs)).toEqual([art]);
      expect(chartCalc(art, inputs[art])).toBeTruthy();
    }
  });
  it('uses one shared timestamp for all clock-based schools', () => {
    for (const art of ['qimen', 'liuren', 'liuyao'] as const) {
      expect(prepareRitualInputs(single(art), {}, clock)[art]).toEqual({ datetime: clock.toISOString(), clockBasis: 'utc+08' });
    }
    expect(prepareRitualInputs(single('meihua'), {}, clock).meihua).toEqual({ mode: 'time', now: clock.toISOString(), clockBasis: 'utc+08' });
    const lunar = Solar.fromYmd(2026, 12, 7).getLunar();
    expect(prepareRitualInputs(single('xiaoliuren'), {}, clock).xiaoliuren).toEqual({
      mode: 'time', m: Math.abs(lunar.getMonth()), d: lunar.getDay(), h: 0,
    });
  });
  it('converts solar date and uses upstream leap-month rule for ziwei', () => {
    for (const day of [10, 20]) {
      const solar = Lunar.fromYmd(2023, -2, day).getSolar();
      const date = solar.toYmd();
      const result = prepareRitualInputs(single('ziwei'), { ...profile, birthDate: date }, clock).ziwei;
      expect(result).toMatchObject({ month: day > 15 ? 3 : 2, day, ganzhi: '癸卯', solarDate: date.split('-').map(Number), hour: 4 });
    }
  });
  it('passes solarDate to the existing ziwei engine without dropping it', () => {
    const input = prepareRitualInputs(single('ziwei'), profile, clock).ziwei!;
    expect(chartCalc('ziwei', input)).toEqual(ziweiCalc(input as unknown as Parameters<typeof ziweiCalc>[0]));
  });
  it('rejects invalid birth dates and unknown birth time before chart execution', () => {
    for (const p of [{ ...profile, birthDate: '2001-02-29' }, { ...profile, birthTimeUnknown: true }, { ...profile, birthTime: '25:00' }]) {
      expect(inspectBirthProfile(p).ready).toBe(false);
      expect(availableRitualArts(p)).not.toContain('ziwei');
      expect(() => prepareRitualInputs(single('ziwei'), p, clock)).toThrow('RITUAL_ART_NOT_READY:ziwei');
    }
  });
  it('accepts shichen-only legacy records without inventing precise birth time', () => {
    const p = { ...profile, birthTime: '', birthHourIndex: 4 };
    expect(inspectBirthProfile(p).timePrecision).toBe('shichen');
    expect(prepareRitualInputs(single('bazi'), p, clock).bazi).toMatchObject({ hourIndex: 4, time: undefined });
    expect(availableRitualArts(p)).not.toContain('astrology');
    expect(() => prepareRitualInputs(single('astrology'), p, clock)).toThrow('RITUAL_ART_NOT_READY:astrology');
  });
  it('requires valid coordinates for astrology and uses minute precision when present', () => {
    expect(availableRitualArts({ ...profile, location: null })).not.toContain('astrology');
    expect(prepareRitualInputs(single('astrology'), profile, clock).astrology).toEqual({
      y: 2000, m: 2, d: 29, hour: 8, min: 30, lng: 116.4, lat: 39.9,
    });
  });
  it('rejects an invalid ritual clock and invalid explicit liuyao datetime', () => {
    expect(() => prepareRitualInputs(single('tarot'), {}, new Date(NaN))).toThrow('RITUAL_INVALID_TIME');
    expect(() => chartCalc('liuyao', { datetime: 'not-a-date' })).toThrow('LiuyaoInput datetime invalid');
  });
});
