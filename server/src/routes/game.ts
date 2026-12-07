import { Router } from 'express';

const router = Router();

// Public metadata only. Player data and Oracle results remain behind the existing session token.
router.get('/v1/manifest', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  return res.json({
    api: 'guanwei-game-gateway',
    version: 'v1',
    auth: { header: 'X-Guanwei-Token', mode: 'player-session' },
    providerCredentials: 'server-only',
    endpoints: {
      plan: 'POST /api/game/v1/oracle/plan',
      create: 'POST /api/game/v1/oracle/run',
      read: 'GET /api/game/v1/oracle/runs/:id',
      history: 'GET /api/game/v1/oracle/runs',
      resume: 'POST /api/game/v1/oracle/runs/:id/resume',
      interpret: 'POST /api/game/v1/oracle/runs/:id/interpret',
      dialogue: 'POST /api/game/v1/oracle/runs/:id/dialogue',
      recover: 'POST /api/game/v1/oracle/runs/:id/recover',
    },
    npcRoles: [
      { id: 'ritual-guide', source: 'ritual.plan', purpose: '導引玩家進入占卜流程' },
      { id: 'school-interpreter', source: 'ritual.stages[].stage.artId', purpose: '依流派呈現各自的占卜結果' },
      { id: 'synthesis-oracle', source: 'ritual.aiInterpretation.report', purpose: '呈現多流派統合解讀' },
    ],
    ritualStatuses: ['pending', 'running', 'completed', 'failed', 'no_stages'],
    interpretationStatuses: ['pending', 'running', 'completed', 'failed'],
  });
});

export default router;
