// ORACLE TEMPLE：只准备既有 chartCalc 的输入，不进行抽牌、起卦或模型调用。
import { Solar } from 'lunar-typescript';
import { civilClock, STANDARD_CLOCK } from '../../../shared/core/engine/civilClock.js';
import type { ChartArtId } from '../../../shared/core/engine/chart.js';
import { RITUAL_ART_IDS, type RitualPlan } from '../../../shared/core/engine/ritualPlanner.js';
import type { PreparedRitualInputs } from './ritualOrchestrator.js';

export type ProfileReadiness = {
  ready: boolean;
  status: 'ready' | 'incomplete';
  missingFields: string[];
  timePrecision: 'minute' | 'shichen' | null;
  locationAvailable: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isValidBirthDate(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return false;

  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= monthDays[month - 1];
}

function isValidBirthTime(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(value);
  if (!match) return false;
  const hour = Number(match[1]);
  return hour >= 0 && hour <= 23;
}

function hasValidLocation(profile: Record<string, unknown>): boolean {
  const location = profile.location;
  if (!isRecord(location)) return false;
  const lng = location.lng;
  const lat = location.lat;
  return typeof lng === 'number' && Number.isFinite(lng) && lng >= -180 && lng <= 180
    && typeof lat === 'number' && Number.isFinite(lat) && lat >= -90 && lat <= 90;
}

/**
 * 出生档案只从已验证 token 对应的 SQLite 用户记录读取。
 * 不接受请求体传入的 profile / hasBirthProfile 作为可信资料。
 */
export function inspectBirthProfile(value: unknown): ProfileReadiness {
  const profile = isRecord(value) ? value : {};
  const missingFields: string[] = [];

  if (!isValidBirthDate(profile.birthDate)) missingFields.push('birthDate');
  if (profile.gender !== '男' && profile.gender !== '女') missingFields.push('gender');

  let timePrecision: ProfileReadiness['timePrecision'] = null;
  if (profile.birthTimeUnknown !== true) {
    if (isValidBirthTime(profile.birthTime)) {
      timePrecision = 'minute';
    } else {
      const timeEmpty = profile.birthTime === undefined || profile.birthTime === null || profile.birthTime === '';
      const hourIndex = profile.birthHourIndex;
      if (timeEmpty && Number.isInteger(hourIndex) && Number(hourIndex) >= 0 && Number(hourIndex) <= 11) {
        timePrecision = 'shichen';
      }
    }
  }
  if (!timePrecision) missingFields.push('birthTime');

  return {
    ready: missingFields.length === 0,
    status: missingFields.length === 0 ? 'ready' : 'incomplete',
    missingFields,
    timePrecision,
    locationAvailable: hasValidLocation(profile),
  };
}

/** 星盘须精确钟点及坐标；东玄命盘允许只有时辰的旧档案。 */
export function availableRitualArts(value: unknown): ChartArtId[] {
  const context = inspectBirthProfile(value);
  return RITUAL_ART_IDS.filter(id => {
    if (id === 'astrology') return context.ready && context.timePrecision === 'minute' && context.locationAvailable;
    if (id === 'bazi' || id === 'ziwei') return context.ready;
    return true;
  });
}

function hourIndex(hour: number): number {
  return Math.floor(((hour + 1) % 24) / 2);
}

function natalInputs(value: unknown) {
  const context = inspectBirthProfile(value);
  if (!context.ready || !isRecord(value)) throw new Error('RITUAL_BIRTH_PROFILE_INCOMPLETE');
  const [y, m, d] = String(value.birthDate).split('-').map(Number);
  const precise = context.timePrecision === 'minute';
  const [hour, min] = precise ? String(value.birthTime).split(':').map(Number) : [undefined, undefined];
  const index = hour === undefined ? Number(value.birthHourIndex) : hourIndex(hour);
  const time = hour === undefined ? undefined : String(hour).padStart(2, '0') + ':' + String(min).padStart(2, '0');
  const location = context.locationAvailable && isRecord(value.location)
    ? {
        province: typeof value.location.province === 'string' ? value.location.province : '',
        city: typeof value.location.city === 'string' ? value.location.city : '',
        district: typeof value.location.district === 'string' ? value.location.district : '',
        lng: Number(value.location.lng),
        lat: Number(value.location.lat),
      }
    : undefined;
  return { y, m, d, hour, min, index, time, location, gender: value.gender };
}

/**
 * 所有时占共享同一服务端时刻，不取浏览器时区。
 * 新仪式固定 UTC+08:00 标准时；标记随输入保存，不依赖主机时区。
 * 出生时间沿用上游 UTC+8 口径，现有档案没有独立出生时区字段。
 */
export function prepareRitualInputs(plan: RitualPlan, profile: unknown, ritualAt: Date): PreparedRitualInputs {
  if (!(ritualAt instanceof Date) || !Number.isFinite(ritualAt.getTime())) throw new Error('RITUAL_INVALID_TIME');
  const clock = new Date(ritualAt.getTime());
  const datetime = clock.toISOString();
  const civil = civilClock(clock, STANDARD_CLOCK);
  const available = new Set(availableRitualArts(profile));
  const prepared: PreparedRitualInputs = {};

  for (const stage of plan.stages) {
    const art = stage.artId;
    if (!available.has(art)) throw new Error('RITUAL_ART_NOT_READY:' + art);
    switch (art) {
      case 'tarot':
        // 选用已存在的固定牌阵；不依据抽牌结果反复切换牌阵。
        prepared[art] = { spread: 'three' };
        break;
      case 'qimen':
      case 'liuren':
      case 'liuyao':
        prepared[art] = { datetime, clockBasis: STANDARD_CLOCK };
        break;
      case 'meihua':
        prepared[art] = { mode: 'time', now: datetime, clockBasis: STANDARD_CLOCK };
        break;
      case 'xiaoliuren': {
        const lunar = Solar.fromYmd(civil.y, civil.m, civil.d).getLunar();
        prepared[art] = { mode: 'time', m: Math.abs(lunar.getMonth()), d: lunar.getDay(), h: hourIndex(civil.h) };
        break;
      }
      case 'bazi': {
        const n = natalInputs(profile);
        prepared[art] = { y: n.y, m: n.m, d: n.d, hourIndex: n.index, time: n.time, gender: n.gender, location: n.location, referenceAt: datetime };
        break;
      }
      case 'ziwei': {
        const n = natalInputs(profile);
        const lunar = Solar.fromYmd(n.y, n.m, n.d).getLunar();
        const month = lunar.getMonth(), day = lunar.getDay();
        // 与现有 ZiweiPanel 的闰月后半月进一月规则一致。
        prepared[art] = {
          ganzhi: lunar.getYearInGanZhi(), month: Math.abs(month) + (month < 0 && day > 15 ? 1 : 0),
          day, hour: n.index, time: n.time, location: n.location, gender: n.gender,
          birthYear: n.y, solarDate: [n.y, n.m, n.d], referenceAt: datetime,
        };
        break;
      }
      case 'astrology': {
        const n = natalInputs(profile);
        if (n.hour === undefined || n.min === undefined || !n.location) throw new Error('RITUAL_ASTROLOGY_INCOMPLETE');
        prepared[art] = { y: n.y, m: n.m, d: n.d, hour: n.hour, min: n.min, lng: n.location.lng, lat: n.location.lat };
        break;
      }
      default:
        throw new Error('RITUAL_UNKNOWN_ART');
    }
  }
  return prepared;
}
