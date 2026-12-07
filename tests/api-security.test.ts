// 安全回归（2026-09 修 W37 报告 P0/P1）：
//  - P0-1 claimToken 不回吐已存在账号（并验证合法认领流程仍可用）
//  - P1-1 限流分桶（/api/divine 写耗尽后 /api/ai 不受影响）
//  - P1-2 过期 token 在 divine 链路同样失效
//  - P2-1 懒建档缺目录时首次起占不再 401（自动 mkdir）
//  - P0-2 开放 API：默认绑本机 + per-IP 限流 + SSE 容量上限
// 自建实例（随机冷门端口 + 临时 db.json / sqlite），不依赖宿主运行中的服务
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import { once } from 'events';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

// node:sqlite 不在 Vite 的内置模块清单中（jsdom 环境下会尝试打包）→ 用 createRequire 运行时加载
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-sec-'));
const USERS_DB = path.join(TMP, 'nested', 'data', 'db.json');   // 旧 JSON 库路径（不存在；新装不应产生）
const SQLITE = path.join(TMP, 'nested', 'data', 'guanwei.db');  // 统一 SQLite（含 users 表）；目录亦不存在 → 覆盖 P2-1
const PORT = 3198;
const BASE = `http://127.0.0.1:${PORT}`;
const API_PORT = 3199;          // 限流实例（RATE_MAX=3）
const API_BASE = `http://127.0.0.1:${API_PORT}`;
const SSE_PORT = 3197;          // SSE 容量实例（限流放宽）
const SSE_BASE = `http://127.0.0.1:${SSE_PORT}`;

const procs: ChildProcess[] = [];

async function waitReady(url: string, ms = 40000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error('服务未就绪: ' + url);
}

beforeAll(async () => {
  procs.push(spawn(process.execPath, [path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/index.ts'], {
    cwd: path.join(process.cwd(), 'server'),
    // 显式指定两个数据文件（短路 dataDir 的「旧路径迁移」）：避免把项目内开发数据复制进临时目录
    env: {
      ...process.env, PORT: String(PORT), HOST: '127.0.0.1',
      LLM_GEMINI_KEY: '', LLM_GROQ_KEY: '', LLM_DEEPSEEK_KEY: '', LLM_QWEN_KEY: '', LLM_CUSTOM_KEY: '',
      GUANWEI_DATA_DIR: path.join(TMP, 'nested', 'data'), GUANWEI_DB_FILE: SQLITE, GUANWEI_USERS_DB: USERS_DB, GUANWEI_RATE_AUTH: '1000',
    },
    stdio: 'ignore',
  }));
  procs.push(spawn(process.execPath, [path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'packages/guanwei-api/src/server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, GUANWEI_API_PORT: String(API_PORT), GUANWEI_API_HOST: '127.0.0.1', GUANWEI_API_RATE_MAX: '3' },
    stdio: 'ignore',
  }));
  procs.push(spawn(process.execPath, [path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'packages/guanwei-api/src/server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, GUANWEI_API_PORT: String(SSE_PORT), GUANWEI_API_HOST: '127.0.0.1', GUANWEI_API_RATE_MAX: '999', GUANWEI_API_MAX_SSE: '1' },
    stdio: 'ignore',
  }));
  await waitReady(BASE + '/api/health');
  await waitReady(API_BASE + '/v1');
  await waitReady(SSE_BASE + '/v1');
}, 90000);

afterAll(() => {
  for (const p of procs) { try { p.kill(); } catch { /* ignore */ } }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** 直连统一 SQLite 库（与运行中的服务并存，WAL 支持多读者 + 写锁等待） */
function withDb<T>(fn: (db: InstanceType<typeof DatabaseSync>) => T): T {
  const db = new DatabaseSync(SQLITE);
  try { db.exec('PRAGMA busy_timeout = 5000'); } catch { /* ignore */ }
  try { return fn(db); } finally { db.close(); }
}
/** 把某用户 tokenExpires 置为过去（模拟到期/旧签发） */
function expireToken(username: string, token: string): void {
  const changes = withDb(db => Number(db.prepare('UPDATE users SET token_expires = ? WHERE username = ? AND token = ?')
    .run(Date.now() - 1000, username, token).changes || 0));
  expect(changes, '应命中 1 行（用户存在且 token 一致）').toBe(1);
}
/** 读该用户的占位凭据（原测试读 db.json，现读 users 表） */
function tokenOf(username: string): string | null {
  return withDb(db => {
    const row = db.prepare('SELECT token FROM users WHERE username = ?').get(username) as any;
    return row?.token ? String(row.token) : null;
  });
}

describe('安全回归（P0/P1/P2）', () => {
  it('P2-1 干净实例：嵌套目录自动创建、统一 SQLite 建档，首次起占不 401', async () => {
    // 统一存储后启动即建库（原实现依赖首次请求才 mkdirSync，缺目录会 401）
    expect(fs.existsSync(SQLITE)).toBe(true);
    expect(fs.existsSync(USERS_DB)).toBe(false);   // 新装不再产生旧 JSON 库
    const res = await post(BASE + '/api/divine', { username: '首位来客', artId: 'liuyao', inputs: {} });
    expect(res.status).toBe(200);
    expect(tokenOf('首位来客')).toMatch(/^[0-9a-f]{64}$/);   // 账号落在 users 表
  });

  it('P0-1 claimToken 仅新建时下发；已存在账号不回吐、无法被抢占，合法认领仍可用', async () => {
    const name = '占位抢注' + Date.now().toString().slice(-4);
    // ① 首次请求（新建占位账号）→ 必须拿到 claimToken
    let res = await post(BASE + '/api/divine', { username: name, artId: 'liuyao', inputs: {} });
    expect(res.status).toBe(200);
    const first = await res.json();
    expect(typeof first.claimToken).toBe('string');
    expect(first.claimToken).toMatch(/^[0-9a-f]{64}$/);
    // ② 第二个未鉴权请求（同 username）→ 不再回吐 token（修复点）
    res = await post(BASE + '/api/divine', { username: name, artId: 'liuyao', inputs: {} });
    expect(res.status).toBe(200);
    const second = await res.json();
    expect(second.claimToken).toBeUndefined();
    // ③ 只知 username 的攻击者注册 → 409（无法抢占）
    res = await post(BASE + '/api/users/register', { username: name, password: 'hacked123' });
    expect(res.status).toBe(409);
    // ④ 持首次 claimToken 的合法用户仍可升级
    res = await post(BASE + '/api/users/register', { username: name, password: 'honest1234', claimToken: first.claimToken });
    expect(res.status).toBe(200);
    const reg = await res.json();
    expect(reg.upgraded).toBe(true);
    expect(reg.token).toBeTruthy();
  });

  it('W38 收紧：占位账号历史与解读也须凭据（匿名读 → 401，带 claimToken → 200）', async () => {
    const name = '匿名读占位' + Date.now().toString().slice(-4);
    // 起占仍允许匿名（本机来源），并下发 claimToken
    let res = await post(BASE + '/api/divine', { username: name, artId: 'liuyao', inputs: {} });
    expect(res.status).toBe(200);
    const { claimToken } = await res.json();
    expect(typeof claimToken).toBe('string');
    // 无凭据读该占位账号历史 → 401（原实现同内网来源会放行）
    res = await fetch(BASE + '/api/divine?username=' + encodeURIComponent(name));
    expect(res.status).toBe(401);
    // 带起占下发的 claimToken → 200（本地流程不受影响）
    res = await fetch(BASE + '/api/divine?username=' + encodeURIComponent(name), { headers: { 'X-Guanwei-Token': claimToken } });
    expect(res.status).toBe(200);
  });

  it('P1-2 过期 token 在 divine 链路失效（与 users 同口径）', async () => {
    const name = '过期令牌' + Date.now().toString().slice(-4);
    let res = await post(BASE + '/api/users/register', { username: name, password: 'secret123' });
    expect(res.status).toBe(200);
    const { token } = await res.json();
    // 有效期内可读历史
    res = await fetch(BASE + '/api/divine?username=' + encodeURIComponent(name), { headers: { 'X-Guanwei-Token': token } });
    expect(res.status).toBe(200);
    // 把该用户 tokenExpires 改成过去（直接改统一 SQLite 库）→ divine 链路应拒绝
    expireToken(name, token);
    res = await fetch(BASE + '/api/divine?username=' + encodeURIComponent(name), { headers: { 'X-Guanwei-Token': token } });
    expect(res.status).toBe(401);
  });

  it('P1-1 限流分桶：divine 写桶耗尽后 ai 路由不受牵连', async () => {
    const name = '限流测试' + Date.now().toString().slice(-4);
    const codes: number[] = [];
    for (let i = 0; i < 65; i++) {
      const r = await post(BASE + '/api/divine', { username: name, artId: 'liuyao', inputs: {} });
      codes.push(r.status);
      if (r.status === 429) break;
    }
    // divine 写桶（60/分）应已被打满
    expect(codes[codes.length - 1]).toBe(429);
    expect(codes.filter(c => c === 200).length).toBeGreaterThanOrEqual(50); // 桶上限 60/分（前序用例已用掉数次）
    // 关键：AI 路由独立计数 → 不因 divine 超限而 429（修复前此处必 429）
    const ai = await fetch(BASE + '/api/ai/providers');
    expect(ai.status).toBe(200);
  });
});

describe('开放 API 硬化（P0-2）', () => {
  it('per-IP 限流兜底：超过阈值返回 429 + Retry-After', async () => {
    const codes: number[] = [];
    let last: Response | null = null;
    for (let i = 0; i < 4; i++) {
      const r = await post(API_BASE + '/v1/chart', { art: 'liuyao', inputs: {} });
      codes.push(r.status);
      last = r;
    }
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes[3]).toBe(429);
    expect(last!.headers.get('retry-after')).toBeTruthy();
  });

  it('使用计数（水表）：/v1/stats 仅本机可读，且统计排盘调用（无 IP / 无载荷）', async () => {
    const r1 = await post(SSE_BASE + '/v1/chart', { art: 'liuyao', inputs: {} });
    expect(r1.status).toBe(200);
    const res = await fetch(SSE_BASE + '/v1/stats');
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(d.total).toBeGreaterThan(0);
    expect(d.byEndpoint['/v1/chart']).toBeGreaterThan(0);
    expect(JSON.stringify(d)).not.toContain('127.0.0.1');   // 不记录来源
  });

  it('SSE 连接数上限：超出返回 503', async () => {
    // 占用唯一一个 SSE 连接（不消费响应体，保持打开）
    const req = http.get({ host: '127.0.0.1', port: SSE_PORT, path: '/mcp' });
    await once(req, 'response');
    const second = await fetch(SSE_BASE + '/mcp');
    expect(second.status).toBe(503);
    req.destroy();
  });
});



describe('ORACLE TEMPLE planning API', () => {
  async function registerOracleUser(profile?: Record<string, unknown>) {
    const username = 'oracle_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    const res = await post(BASE + '/api/users/register', {
      username,
      password: 'oracle-secret-123',
      ...(profile ? { profile } : {}),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    return { username, token: data.token as string };
  }

  const authHeaders = (token: string) => ({ 'X-Guanwei-Token': token });

  it('requires a valid user token before reading any birth profile', async () => {
    const res = await post(BASE + '/api/oracle/plan', { question: '我和他会复合吗' });
    expect(res.status).toBe(401);
  });

  it('uses the authenticated SQLite primary profile to add a natal-context school', async () => {
    const user = await registerOracleUser({
      birthDate: '1990-06-15',
      birthTime: '12:00',
      birthHourIndex: 6,
      gender: '男',
    });

    const res = await post(BASE + '/api/oracle/plan', {
      question: '我和他会复合吗',
      profileId: 'main',
    }, authHeaders(user.token));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.plan.domain).toBe('love');
    expect(body.plan.stages.map((stage: any) => stage.artId)).toEqual(['tarot', 'liuren', 'ziwei']);
    expect(body.plan.stages[2].role).toBe('natal_context');
    expect(body.profileContext).toEqual({
      profileId: 'main',
      status: 'ready',
      missingFields: [],
      timePrecision: 'minute',
      locationAvailable: false,
    });
    expect(body.execution).toEqual({
      mode: 'plan-only',
      profileRead: true,
      chartCalculation: false,
      aiInterpretation: false,
      persistence: false,
    });
  });

  it('can select a saved sample profile belonging to the authenticated user', async () => {
    const user = await registerOracleUser();
    const sampleRes = await post(
      BASE + '/api/users/' + encodeURIComponent(user.username) + '/samples',
      {
        name: '1995 生辰',
        profile: {
          birthDate: '1995-08-08',
          birthTime: '08:30',
          birthHourIndex: 4,
          gender: '女',
        },
      },
      authHeaders(user.token),
    );
    expect(sampleRes.status).toBe(200);
    const sampleData = await sampleRes.json();
    const sampleId = sampleData.samples[0].id;

    const res = await post(BASE + '/api/oracle/plan', {
      question: '我和他会复合吗',
      profileId: sampleId,
    }, authHeaders(user.token));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.profileContext.profileId).toBe(sampleId);
    expect(body.profileContext.status).toBe('ready');
    expect(body.plan.stages.map((stage: any) => stage.artId)).toEqual(['tarot', 'liuren', 'ziwei']);
  });

  it('ignores forged profile data and the old hasBirthProfile client hint', async () => {
    const user = await registerOracleUser();
    const res = await post(BASE + '/api/oracle/plan', {
      question: '我和他会复合吗',
      hasBirthProfile: true,
      profile: {
        birthDate: '1990-06-15',
        birthTime: '12:00',
        birthHourIndex: 6,
        gender: '男',
      },
    }, authHeaders(user.token));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.profileContext.status).toBe('incomplete');
    expect(body.profileContext.missingFields).toContain('birthDate');
    expect(body.plan.stages.map((stage: any) => stage.artId)).toEqual(['tarot', 'liuren']);
  });

  it('rejects impossible calendar dates as an incomplete birth profile', async () => {
    const user = await registerOracleUser({
      birthDate: '2001-02-30',
      birthTime: '08:30',
      birthHourIndex: 4,
      gender: '女',
    });
    const res = await post(BASE + '/api/oracle/plan', {
      question: '我的事业方向如何',
    }, authHeaders(user.token));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.profileContext.status).toBe('incomplete');
    expect(body.profileContext.missingFields).toContain('birthDate');
    expect(body.plan.stages.some((stage: any) => stage.role === 'natal_context')).toBe(false);
  });

  it('does not add natal schools when birth time is explicitly unknown', async () => {
    const user = await registerOracleUser({
      birthDate: '1990-06-15',
      birthTime: '12:00',
      birthHourIndex: 6,
      birthTimeUnknown: true,
      gender: '男',
    });
    const res = await post(BASE + '/api/oracle/plan', {
      question: '我的事业方向如何',
    }, authHeaders(user.token));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.profileContext.missingFields).toContain('birthTime');
    expect(body.profileContext.timePrecision).toBeNull();
    expect(body.plan.stages.some((stage: any) => stage.role === 'natal_context')).toBe(false);
  });

  it('rejects an unknown sample id and invalid stage limits', async () => {
    const user = await registerOracleUser();
    expect((await post(BASE + '/api/oracle/plan', {
      question: '我和他会复合吗',
      profileId: 'not-my-profile',
    }, authHeaders(user.token))).status).toBe(404);

    expect((await post(BASE + '/api/oracle/plan', {
      question: '我和他会复合吗',
      maxStages: 4,
    }, authHeaders(user.token))).status).toBe(400);
  });

  it('rejects missing, blank, and overlong questions', async () => {
    const user = await registerOracleUser();
    const headers = authHeaders(user.token);
    expect((await post(BASE + '/api/oracle/plan', {}, headers)).status).toBe(400);
    expect((await post(BASE + '/api/oracle/plan', { question: '   ' }, headers)).status).toBe(400);
    expect((await post(BASE + '/api/oracle/plan', { question: '问'.repeat(301) }, headers)).status).toBe(400);
  });
});


describe('ORACLE TEMPLE execution API', () => {
  const url = BASE + '/api/oracle';
  let ownerToken: string, outsiderToken: string;
  let ownerName: string;
  const headers = (token: string) => ({ 'X-Guanwei-Token': token });
  const payload = { question: '我和他会复合吗', maxStages: 1, requestId: 'execution-original' };
  let ritualId: string;
  let firstResult: unknown;

  beforeAll(async () => {
    ownerName = 'oracle_exec_' + Date.now().toString(36);
    const owner = await post(BASE + '/api/users/register', { username: ownerName, password: 'oracle-secret-123' });
    const outsider = await post(BASE + '/api/users/register', { username: ownerName + '_b', password: 'oracle-secret-123' });
    expect(owner.status).toBe(200);
    expect(outsider.status).toBe(200);
    ownerToken = (await owner.json()).token;
    outsiderToken = (await outsider.json()).token;
  });

  it('rejects unauthenticated execution and invalid request IDs', async () => {
    expect((await post(url + '/run', payload)).status).toBe(401);
    expect((await post(url + '/run', { ...payload, requestId: '' }, headers(ownerToken))).status).toBe(400);
    expect((await post(url + '/run', { ...payload, requestId: 'bad id' }, headers(ownerToken))).status).toBe(400);
  });

  it('calculates and persists a real tarot reading using server inputs only', async () => {
    const res = await post(url + '/run', { ...payload, inputs: { tarot: { spread: 'one' } }, username: 'spoof', hasBirthProfile: true }, headers(ownerToken));
    expect(res.status).toBe(200);
    const { ritual } = await res.json();
    ritualId = ritual.id;
    firstResult = ritual.stages[0].resultRaw;
    expect(ritual.status).toBe('completed');
    expect(ritual.stages).toHaveLength(1);
    expect(ritual.stages[0].stage.artId).toBe('tarot');
    expect(ritual.stages[0].resultRaw.cards).toHaveLength(3);
    expect(ritual.stages[0].inputs).toBeUndefined();
    expect(ritual.aiInterpretation).toEqual({ status: 'pending', report: null, failureCode: null });
    expect(ritual.canResume).toBe(false);
  });

  it('returns the same reading on duplicate submission and rejects key conflicts', async () => {
    const res = await post(url + '/run', payload, headers(ownerToken));
    expect(res.status).toBe(200);
    const { ritual } = await res.json();
    expect(ritual.id).toBe(ritualId);
    expect(ritual.stages[0].resultRaw).toEqual(firstResult);
    expect((await post(url + '/run', { ...payload, question: '另一个问题' }, headers(ownerToken))).status).toBe(409);
    expect((await post(url + '/run', { ...payload, maxStages: 2 }, headers(ownerToken))).status).toBe(409);
  });

  it('isolates read and resume by owner, and never redraws completed stages', async () => {
    const path = url + '/runs/' + ritualId;
    expect((await fetch(path)).status).toBe(401);
    expect((await fetch(path, { headers: headers(outsiderToken) })).status).toBe(404);
    expect((await post(path + '/resume', {}, headers(outsiderToken))).status).toBe(404);
    const read = await fetch(path, { headers: headers(ownerToken) });
    expect(read.status).toBe(200);
    expect((await read.json()).ritual.stages[0].resultRaw).toEqual(firstResult);
    const resume = await post(path + '/resume', {}, headers(ownerToken));
    expect(resume.status).toBe(200);
    expect((await resume.json()).ritual.stages[0].resultRaw).toEqual(firstResult);
  });

  it('deduplicates concurrent submissions with the same request ID', async () => {
    const input = { ...payload, requestId: 'execution-concurrent' };
    const responses = await Promise.all(Array.from({ length: 3 }, () => post(url + '/run', input, headers(ownerToken))));
    expect(responses.map(r => r.status)).toEqual([200, 200, 200]);
    const results = await Promise.all(responses.map(r => r.json()));
    expect(new Set(results.map(r => r.ritual.id)).size).toBe(1);
    expect(results.every(r => JSON.stringify(r.ritual.stages[0].resultRaw) === JSON.stringify(results[0].ritual.stages[0].resultRaw))).toBe(true);
  });

  it('returns a blocked state without redrawing a previously claimed stage', async () => {
    // Simulate a crash after durable claim, before result commit.
    withDb(db => {
      const existing = db.prepare('SELECT id, plan_json, ritual_at FROM ritual_runs WHERE id = ?').get(ritualId) as any;
      db.prepare('INSERT INTO ritual_runs (id, username, request_id, profile_id, plan_json, ritual_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('r_test_blocked', ownerName, 'execution-blocked', 'main', existing.plan_json, existing.ritual_at, Date.now());
      db.prepare("INSERT INTO ritual_stages (ritual_id, priority, art_id, stage_json, inputs_json, status, claim_token, updated_at) SELECT ?, priority, art_id, stage_json, inputs_json, 'running', ?, ? FROM ritual_stages WHERE ritual_id = ?")
        .run('r_test_blocked', 'internal-claim', Date.now(), ritualId);
    });
    const res = await post(url + '/run', { ...payload, requestId: 'execution-blocked' }, headers(ownerToken));
    expect(res.status).toBe(200);
    const { ritual } = await res.json();
    expect(ritual.status).toBe('running');
    expect(ritual.blocked).toBe(true);
    expect(ritual.stages[0].resultRaw).toBeNull();
    expect(JSON.stringify(ritual)).not.toContain('internal-claim');
  });

  it('requires owner authentication before requesting multi-school interpretation', async () => {
    const path = url + '/runs/' + ritualId + '/interpret';
    expect((await post(path, {})).status).toBe(401);
    expect((await post(path, {}, headers(outsiderToken))).status).toBe(404);
  });


  it('lists only authenticated owner history without chart snapshots or model calls', async () => {
    expect((await fetch(url + '/runs')).status).toBe(401);
    expect((await fetch(url + '/runs?page=0', { headers: headers(ownerToken) })).status).toBe(400);
    const outsider = await fetch(url + '/runs?username=' + encodeURIComponent(ownerName), { headers: headers(outsiderToken) });
    expect(outsider.status).toBe(200);
    expect((await outsider.json()).items).toEqual([]);
    const own = await fetch(url + '/runs', { headers: headers(ownerToken) });
    expect(own.status).toBe(200);
    expect(own.headers.get('cache-control')).toBe('no-store');
    const list = await own.json();
    expect(list.items.find((item: any) => item.id === ritualId)).toMatchObject({ status: 'completed', aiStatus: 'pending' });
    expect(JSON.stringify(list)).not.toMatch(/resultRaw|inputs_json|claim_token|ai_report_json/);
    const saved = await fetch(url + '/runs/' + ritualId, { headers: headers(ownerToken) });
    expect((await saved.json()).ritual.stages[0].resultRaw).toEqual(firstResult);
  });


  it('requires owner confirmation and matching recovery revision before closing an uncertain claim', async () => {
    const path = url + '/runs/r_test_blocked';
    const read = await fetch(path, { headers: headers(ownerToken) });
    const { ritual } = await read.json();
    expect(ritual.recovery.kind).toBe('chart');
    expect(JSON.stringify(ritual.recovery)).not.toContain('internal-claim');
    const body = { ...ritual.recovery, confirm: true };
    expect((await post(path + '/recover', body)).status).toBe(401);
    expect((await post(path + '/recover', body, headers(outsiderToken))).status).toBe(404);
    expect((await post(path + '/recover', { ...body, confirm: false }, headers(ownerToken))).status).toBe(400);
    expect((await post(path + '/recover', { ...body, revision: '0'.repeat(64) }, headers(ownerToken))).status).toBe(409);
    const res = await post(path + '/recover', body, headers(ownerToken));
    expect(res.status).toBe(200);
    const closed = (await res.json()).ritual;
    expect(closed).toMatchObject({ status: 'failed', blocked: false, canResume: false, recovery: null });
    expect(closed.stages[0]).toMatchObject({ status: 'failed', resultRaw: null, failureCode: 'CHART_INTERRUPTED_UNKNOWN' });
    expect((await post(path + '/recover', body, headers(ownerToken))).status).toBe(409);
    const resumed = await post(path + '/resume', {}, headers(ownerToken));
    expect((await resumed.json()).ritual.stages[0].resultRaw).toBeNull();
  });

});


describe('Game Integration Gateway v1', () => {
  const root = BASE + '/api/game/v1';
  let ownerToken: string, outsiderToken: string, ritualId: string;
  const headers = (token: string) => ({ 'X-Guanwei-Token': token });

  beforeAll(async () => {
    const suffix = Date.now().toString(36);
    const owner = await post(BASE + '/api/users/register', { username: 'game_owner_' + suffix, password: 'game-secret-123' });
    const outsider = await post(BASE + '/api/users/register', { username: 'game_outsider_' + suffix, password: 'game-secret-123' });
    expect(owner.status).toBe(200);
    expect(outsider.status).toBe(200);
    ownerToken = (await owner.json()).token;
    outsiderToken = (await outsider.json()).token;
  });

  it('publishes a versioned manifest without provider credentials', async () => {
    const res = await fetch(root + '/manifest');
    expect(res.status).toBe(200);
    const manifest = await res.json();
    expect(manifest).toMatchObject({
      api: 'guanwei-game-gateway',
      version: 'v1',
      auth: { header: 'X-Guanwei-Token', mode: 'player-session' },
      providerCredentials: 'server-only',
    });
    expect(manifest.npcRoles.map((role: any) => role.id)).toEqual(['ritual-guide', 'school-interpreter', 'synthesis-oracle']);
    expect(JSON.stringify(manifest)).not.toMatch(/LLM_.*KEY|api[_-]?key|secret/i);
  });

  it('requires a player token and rejects cross-player reads', async () => {
    const payload = { question: '我的冒險方向', requestId: 'game-ritual-' + Date.now().toString(36), maxStages: 1 };
    expect((await post(root + '/oracle/run', payload)).status).toBe(401);
    const created = await post(root + '/oracle/run', payload, headers(ownerToken));
    expect(created.status).toBe(200);
    const first = (await created.json()).ritual;
    ritualId = first.id;
    expect(first.status).toBe('completed');
    expect(first.stages).toHaveLength(1);
    expect(first.stages[0].inputs).toBeUndefined();

    const duplicate = await post(root + '/oracle/run', payload, headers(ownerToken));
    expect(duplicate.status).toBe(200);
    expect((await duplicate.json()).ritual.id).toBe(ritualId);
    expect((await fetch(root + '/oracle/runs/' + ritualId)).status).toBe(401);
    expect((await fetch(root + '/oracle/runs/' + ritualId, { headers: headers(outsiderToken) })).status).toBe(404);
    expect((await fetch(root + '/oracle/runs/' + ritualId, { headers: headers(ownerToken) })).status).toBe(200);
  });

  it('rejects a request ID reused with a different question', async () => {
    const requestId = 'game-conflict-' + Date.now().toString(36);
    const payload = { question: '第一次問題', requestId, maxStages: 1 };
    expect((await post(root + '/oracle/run', payload, headers(ownerToken))).status).toBe(200);
    expect((await post(root + '/oracle/run', { ...payload, question: '不同問題' }, headers(ownerToken))).status).toBe(409);
  });

  it('protects NPC dialogue by player token and validates the school before provider dispatch', async () => {
    const path = root + '/oracle/runs/' + ritualId + '/dialogue';
    const payload = { npcRole: 'school-interpreter', playerMessage: '請解釋這次的結果。' };
    expect((await post(path, payload)).status).toBe(401);
    const invalid = await post(path, payload, headers(ownerToken));
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toBe('NPC_DIALOGUE_INVALID');
    // The isolated test server has no provider keys; no secret or mock provider is assumed.
    const saved = await fetch(root + '/oracle/runs/' + ritualId, { headers: headers(ownerToken) });
    const savedRun = await saved.json();
    const unavailable = await post(path, {
      ...payload, artId: savedRun.ritual.stages[0].stage.artId,
    }, headers(ownerToken));
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json()).error).toBe('AI_UNCONFIGURED');
  });
});
