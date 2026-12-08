// 正式环境全栈收敛验收集：
// 1. 统一 API Base URL 解析（VITE_API_BASE_URL / VITE_API_BASE / 默认 /api）
// 2. 独立后端 Bundle（server/dist-bundle/server.mjs）在 NODE_ENV=production 下直接启动与优雅关闭
// 3. DEV_AUTH_BYPASS 生产硬锁保持生效，同时 Demo Guest（Entry A）安全隔离运行
// 4. 跨网域 CORS 白名单、九术排盘、Oracle Temple、NPC Dialogue（含 AI 未配置诚实响应）、SSE、SQLite 重启持久化
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveApiBase } from '../src/services/apiBase';

const ROOT = path.resolve(__dirname, '..');
const BUNDLE = path.join(ROOT, 'server', 'dist-bundle', 'server.mjs');
const PORT = 3194;
const BASE = `http://127.0.0.1:${PORT}`;
const ALLOWED_ORIGIN = 'https://kevin781130-netizen.github.io';
const DENIED_ORIGIN = 'https://evil.example.com';

async function waitHealth(base: string, timeoutMs = 15000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return await res.json();
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`Bundle server did not become healthy on ${base}`);
}

function startBundleServer(dataDir: string, extraEnv: Record<string, string> = {}): ChildProcess {
  return spawn(process.execPath, [BUNDLE], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(PORT),
      GUANWEI_DATA_DIR: dataDir,
      GUANWEI_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
      GUANWEI_DEMO_GUEST: 'true',
      GUANWEI_REQUIRE_TOKEN: '1',
      DEV_AUTH_BYPASS: 'true', // 故意设为 true 验证 production 硬锁绝不被绕过
      LLM_PROVIDER: '',
      LLM_DEEPSEEK_KEY: '',
      LLM_GEMINI_KEY: '',
      LLM_GROQ_KEY: '',
      LLM_QWEN_KEY: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stopServer(proc: ChildProcess | null): Promise<number | null> {
  if (!proc || proc.exitCode !== null) return proc?.exitCode ?? 0;
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    }, 6000);
    proc.once('exit', code => {
      clearTimeout(timer);
      resolve(code);
    });
    proc.kill('SIGTERM');
  });
}

describe('resolveApiBase (VITE_API_BASE_URL unified client)', () => {
  it('normalizes origin URLs, trailing slashes, and fallbacks', () => {
    expect(resolveApiBase('https://guanwei-api.onrender.com')).toBe('https://guanwei-api.onrender.com/api');
    expect(resolveApiBase('https://guanwei-api.onrender.com/')).toBe('https://guanwei-api.onrender.com/api');
    expect(resolveApiBase('https://guanwei-api.onrender.com/api')).toBe('https://guanwei-api.onrender.com/api');
    expect(resolveApiBase('https://guanwei-api.onrender.com/api/')).toBe('https://guanwei-api.onrender.com/api');
    expect(resolveApiBase('', 'http://127.0.0.1:3018/api')).toBe('http://127.0.0.1:3018/api');
    expect(resolveApiBase('', '')).toBe('/api');
  });
});

describe('Production Bundle + Demo Guest Security + SQLite Restart Persistence', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guanwei-prod-test-'));
  let proc: ChildProcess | null = null;
  let demoAToken = '';
  let demoAUser = '';
  let demoADivineId = '';
  let demoARitualId = '';
  let memberToken = '';
  const memberName = '正式会员甲';
  const memberPass = 'SecurePass2026!';

  beforeAll(async () => {
    expect(fs.existsSync(BUNDLE)).toBe(true);
    proc = startBundleServer(dataDir);
    const health = await waitHealth(BASE);
    expect(health.status).toBe('ok');
    expect(health.store).toBe('sqlite');
    expect(health.demoGuest).toBe(true);
  }, 20000);

  afterAll(async () => {
    await stopServer(proc);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('keeps DEV_AUTH_BYPASS hard-locked in production while allowing exact CORS whitelist', async () => {
    // 1. DEV_AUTH_BYPASS in production MUST return 403
    const devRes = await fetch(`${BASE}/api/users/dev-guest`, { method: 'POST' });
    expect(devRes.status).toBe(403);

    // 2. CORS allowed origin gets Access-Control-Allow-Origin
    const okCors = await fetch(`${BASE}/api/health`, { headers: { Origin: ALLOWED_ORIGIN } });
    expect(okCors.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);

    // 3. Disallowed origin does NOT get Access-Control-Allow-Origin
    const badCors = await fetch(`${BASE}/api/health`, { headers: { Origin: DENIED_ORIGIN } });
    expect(badCors.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('issues isolated Demo Guest sessions, persists Nine Arts + Oracle Temple, and isolates visitors & members', async () => {
    // Visitor A enters Entry A
    const resA = await fetch(`${BASE}/api/users/demo-guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN },
      body: JSON.stringify({
        profile: { birthDate: '1992-08-18', birthTime: '14:00', birthHourIndex: 7, gender: '女' },
      }),
    });
    expect(resA.status).toBe(200);
    const dataA = await resA.json();
    expect(dataA.ok).toBe(true);
    expect(dataA.demoGuest).toBe(true);
    expect(dataA.isAdmin).toBe(false);
    expect(dataA.role).toBe('demo_guest');
    expect(dataA.user.username.startsWith('demo_guest_')).toBe(true);
    demoAToken = dataA.token;
    demoAUser = dataA.user.username;

    // Resuming with existing demo token returns the SAME isolated identity
    const resumeA = await fetch(`${BASE}/api/users/demo-guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Guanwei-Token': demoAToken },
      body: JSON.stringify({}),
    });
    const resumeData = await resumeA.json();
    expect(resumeData.user.username).toBe(demoAUser);

    // Visitor B gets a DIFFERENT isolated identity
    const resB = await fetch(`${BASE}/api/users/demo-guest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const dataB = await resB.json();
    expect(dataB.user.username).not.toBe(demoAUser);

    // Visitor A runs Bazi Nine Arts via real backend
    const divRes = await fetch(`${BASE}/api/divine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Guanwei-Token': demoAToken },
      body: JSON.stringify({
        artId: 'bazi',
        inputs: { y: 1992, m: 8, d: 18, hourIndex: 7, time: '14:00', gender: '女' },
        question: '事业发展方向',
      }),
    });
    expect(divRes.status).toBe(200);
    const divData = await divRes.json();
    expect(divData.ok).toBe(true);
    expect(divData.divineId).toBeTruthy();
    demoADivineId = divData.divineId;

    // Visitor A runs Oracle Temple multi-school ritual
    const ritualRes = await fetch(`${BASE}/api/oracle/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Guanwei-Token': demoAToken },
      body: JSON.stringify({
        question: '未来半年的职业抉择该如何推进？',
        profileId: 'main',
        maxStages: 3,
        requestId: 'req_demo_e2e_001',
      }),
    });
    expect(ritualRes.status).toBe(200);
    const ritualData = await ritualRes.json();
    expect(ritualData.ok).toBe(true);
    expect(ritualData.ritual.status).toBe('completed');
    expect(ritualData.ritual.stages.length).toBeGreaterThanOrEqual(2);
    demoARitualId = ritualData.ritual.id;

    // NPC dialogue route validates auth + ritual + honestly reports AI_UNCONFIGURED (503) when no live key
    const npcRes = await fetch(`${BASE}/api/game/v1/oracle/runs/${encodeURIComponent(demoARitualId)}/dialogue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Guanwei-Token': demoAToken },
      body: JSON.stringify({ npcRole: 'ritual-guide', playerMessage: '请为我指引第一步' }),
    });
    expect(npcRes.status).toBe(503);
    const npcData = await npcRes.json();
    expect(npcData.error).toBe('AI_UNCONFIGURED');

    // Visitor B CANNOT read Visitor A's profile, divination, or ritual
    const crossProf = await fetch(`${BASE}/api/users/${encodeURIComponent(demoAUser)}/profile`, {
      headers: { 'X-Guanwei-Token': dataB.token },
    });
    expect(crossProf.status).toBe(401);
    const crossDiv = await fetch(`${BASE}/api/divine/${encodeURIComponent(demoADivineId)}`, {
      headers: { 'X-Guanwei-Token': dataB.token },
    });
    expect([403, 404]).toContain(crossDiv.status);
    const crossRitual = await fetch(`${BASE}/api/oracle/runs/${encodeURIComponent(demoARitualId)}`, {
      headers: { 'X-Guanwei-Token': dataB.token },
    });
    expect(crossRitual.status).toBe(404);

    // Formal member registration rejects demo_guest_* prefix
    const badReg = await fetch(`${BASE}/api/users/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'demo_guest_hack', password: memberPass }),
    });
    expect(badReg.status).toBe(403);

    // Formal member registers & logs in cleanly
    const regRes = await fetch(`${BASE}/api/users/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: memberName,
        password: memberPass,
        profile: { birthDate: '1985-03-21', birthTime: '09:00', birthHourIndex: 5, gender: '男' },
      }),
    });
    expect(regRes.status).toBe(200);
    const regData = await regRes.json();
    expect(regData.ok).toBe(true);
    memberToken = regData.token;

    // Demo Guest CANNOT read Formal Member profile
    const guestToMember = await fetch(`${BASE}/api/users/${encodeURIComponent(memberName)}/profile`, {
      headers: { 'X-Guanwei-Token': demoAToken },
    });
    expect(guestToMember.status).toBe(401);

    // SSE endpoint responds with proper CORS + honest unconfigured error (not 404/500 crash)
    const sseRes = await fetch(`${BASE}/api/ai/interpret/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ALLOWED_ORIGIN, 'X-Guanwei-Token': demoAToken },
      body: JSON.stringify({ artId: 'bazi', divineId: demoADivineId }),
    });
    expect(sseRes.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect([200, 503]).toContain(sseRes.status);
  });

  it('persists SQLite data across SIGTERM graceful shutdown and restart', async () => {
    const exitCode = await stopServer(proc);
    expect(exitCode).toBe(0);

    // Restart bundle against the SAME GUANWEI_DATA_DIR
    proc = startBundleServer(dataDir);
    const health = await waitHealth(BASE);
    expect(health.status).toBe('ok');
    expect(health.users).toBeGreaterThanOrEqual(3);

    // Demo A's divination & ritual STILL exist after restart
    const divAfter = await fetch(`${BASE}/api/divine/${encodeURIComponent(demoADivineId)}`, {
      headers: { 'X-Guanwei-Token': demoAToken },
    });
    expect(divAfter.status).toBe(200);

    const ritualAfter = await fetch(`${BASE}/api/oracle/runs/${encodeURIComponent(demoARitualId)}`, {
      headers: { 'X-Guanwei-Token': demoAToken },
    });
    expect(ritualAfter.status).toBe(200);

    // Formal member profile STILL exists after restart
    const memberAfter = await fetch(`${BASE}/api/users/${encodeURIComponent(memberName)}/profile`, {
      headers: { 'X-Guanwei-Token': memberToken },
    });
    expect(memberAfter.status).toBe(200);
    const memberProf = await memberAfter.json();
    expect(memberProf.profile.birthDate).toBe('1985-03-21');
  }, 20000);
});
