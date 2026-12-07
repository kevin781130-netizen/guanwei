import { Router } from 'express';
import { planRitual } from '../../../shared/core/engine/ritualPlanner.js';

const router = Router();

// POST /api/oracle/plan
// 只回傳術數選擇計畫；不排盤、不抽牌、不起卦、不讀取檔案、不呼叫 AI、不寫入資料庫。
router.post('/plan', (req, res) => {
  const body = req.body;

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      error: 'BAD_BODY',
      message: '請提供 JSON 物件。',
    });
  }

  if (typeof body.question !== 'string' || !body.question.trim()) {
    return res.status(400).json({
      error: 'BAD_QUESTION',
      message: '請提供占問問題。',
    });
  }

  const question = body.question.trim();
  if (question.length > 300) {
    return res.status(400).json({
      error: 'QUESTION_TOO_LONG',
      message: '問題請控制在 300 字以內。',
    });
  }

  if (body.hasBirthProfile !== undefined && typeof body.hasBirthProfile !== 'boolean') {
    return res.status(400).json({
      error: 'BAD_BIRTH_PROFILE_FLAG',
      message: 'hasBirthProfile 必須是布林值。',
    });
  }

  if (
    body.maxStages !== undefined &&
    (!Number.isInteger(body.maxStages) || body.maxStages < 1 || body.maxStages > 3)
  ) {
    return res.status(400).json({
      error: 'BAD_MAX_STAGES',
      message: 'maxStages 必須是 1 至 3 的整數。',
    });
  }

  try {
    // hasBirthProfile 是規劃提示，不是身分驗證或出生資料真實性證明。
    // 正式接入個人檔案時，必須由服務端讀取並驗證檔案，不可直接信任此欄位。
    const plan = planRitual({
      question,
      hasBirthProfile: body.hasBirthProfile === true,
      maxStages: body.maxStages,
    });

    return res.json({
      ok: true,
      plan,
      execution: {
        mode: 'plan-only',
        chartCalculation: false,
        aiInterpretation: false,
        persistence: false,
      },
    });
  } catch (error) {
    console.error('[oracle] plan failed:', error);
    return res.status(400).json({
      error: 'RITUAL_PLAN_FAILED',
      message: '目前無法建立儀式計畫。',
    });
  }
});

export default router;
