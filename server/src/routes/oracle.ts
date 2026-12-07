import { Router } from 'express';
import { planRitual } from '../../../shared/core/engine/ritualPlanner.js';
import { resolveTokenUser } from '../services/auth.js';

const router = Router();

type ProfileReadiness = {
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
function inspectBirthProfile(value: unknown): ProfileReadiness {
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

// POST /api/oracle/plan
// 读取本人已存档案并规划流派；不排盘、不抽牌、不起卦、不调用 AI、不写入数据库。
router.post('/plan', (req, res) => {
  const body = req.body;

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'BAD_BODY', message: '请提供 JSON 物件。' });
  }

  if (typeof body.question !== 'string' || !body.question.trim()) {
    return res.status(400).json({ error: 'BAD_QUESTION', message: '请提供占问问题。' });
  }

  const question = body.question.trim();
  if (question.length > 300) {
    return res.status(400).json({ error: 'QUESTION_TOO_LONG', message: '问题请控制在 300 字以内。' });
  }

  if (
    body.maxStages !== undefined &&
    (!Number.isInteger(body.maxStages) || body.maxStages < 1 || body.maxStages > 3)
  ) {
    return res.status(400).json({ error: 'BAD_MAX_STAGES', message: 'maxStages 必须是 1 至 3 的整数。' });
  }

  const profileId = body.profileId === undefined ? 'main' : body.profileId;
  if (typeof profileId !== 'string' || !profileId.trim() || profileId.length > 100) {
    return res.status(400).json({ error: 'BAD_PROFILE_ID', message: 'profileId 格式不正确。' });
  }

  const auth = resolveTokenUser(req);
  if (!auth) {
    return res.status(401).json({ error: 'AUTH_REQUIRED', message: '请先登录，再进行多流派占卜规划。' });
  }

  let selectedProfile: unknown;
  if (profileId === 'main') {
    selectedProfile = auth.user.profile;
  } else {
    const sample = Array.isArray(auth.user.samples)
      ? auth.user.samples.find((item) => item && item.id === profileId)
      : undefined;
    if (!sample) {
      return res.status(404).json({ error: 'PROFILE_NOT_FOUND', message: '本人档案中找不到指定的出生档案。' });
    }
    selectedProfile = sample.profile;
  }

  const profileContext = inspectBirthProfile(selectedProfile);

  try {
    // hasBirthProfile 只由服务端验证后的 SQLite 档案决定；客户端同名字段一律忽略。
    const plan = planRitual({
      question,
      hasBirthProfile: profileContext.ready,
      maxStages: body.maxStages,
    });

    return res.json({
      ok: true,
      plan,
      profileContext: {
        profileId,
        status: profileContext.status,
        missingFields: profileContext.missingFields,
        timePrecision: profileContext.timePrecision,
        locationAvailable: profileContext.locationAvailable,
      },
      execution: {
        mode: 'plan-only',
        profileRead: true,
        chartCalculation: false,
        aiInterpretation: false,
        persistence: false,
      },
    });
  } catch (error) {
    console.error('[oracle] plan failed:', error);
    return res.status(400).json({
      error: 'RITUAL_PLAN_FAILED',
      message: '目前无法建立仪式计划。',
    });
  }
});

export default router;
