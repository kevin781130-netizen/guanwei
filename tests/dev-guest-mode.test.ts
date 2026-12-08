// AUTH-01 Development Guest Mode 后端安全与功能回归测试（覆盖 A–J, L）
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guanwei-auth01-'));
process.env.GUANWEI_DATA_DIR = tmpDir;

const savedEnv = {
  DEV_AUTH_BYPASS: process.env.DEV_AUTH_BYPASS,
  NODE_ENV: process.env.NODE_ENV,
};

let server: http.Server;
let baseUrl = '';
let authMod: typeof import('../server/src/services/auth.js');
let usersStoreMod: typeof import('../server/src/services/usersStore.js');

beforeAll(async () => {
  authMod = await import('../server/src/services/auth.js');
  usersStoreMod = await import('../server/src/services/usersStore.js');
  const usersRouter = (await import('../server/src/routes/users.js')).default;
  const divineRouter = (await import('../server/src/routes/divine.js')).default;
  const oracleRouter = (await import('../server/src/routes/oracle.js')).default;

  const app = express();
  app.use(express.json());
  app.use('/api/users', usersRouter);
  app.use('/api/divine', divineRouter);
  app.use('/api/oracle', oracleRouter);

  server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

beforeEach(() => {
  delete process.env.DEV_AUTH_BYPASS;
  process.env.NODE_ENV = 'test';
});

afterAll(async () => {
  if (savedEnv.DEV_AUTH_BYPASS === undefined) delete process.env.DEV_AUTH_BYPASS;
  else process.env.DEV_AUTH_BYPASS = savedEnv.DEV_AUTH_BYPASS;
  if (savedEnv.NODE_ENV === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedEnv.NODE_ENV;
  await new Promise<void>(resolve => server.close(() => resolve()));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function post(p: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['X-Guanwei-Token'] = token;
  const res = await fetch(baseUrl + p, { method: 'POST', headers, body: body ? JSON.stringify(body) : '{}' });
  return { status: res.status, data: await res.json().catch(() => null) };
}

async function get(p: string, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers['X-Guanwei-Token'] = token;
  const res = await fetch(baseUrl + p, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

async function put(p: string, body: unknown, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['X-Guanwei-Token'] = token;
  const res = await fetch(baseUrl + p, { method: 'PUT', headers, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}

describe('AUTH-01 Development Guest Mode security & lifecycle', () => {
  it('B. DEV_AUTH_BYPASS=false（默认）禁止访客入口，仍要求正常登录', async () => {
    const r = await post('/api/users/dev-guest');
    expect(r.status).toBe(403);
    expect(r.data?.error).toBe('DEV_AUTH_BYPASS_DISABLED');
    const oracle = await get('/api/oracle/runs');
    expect(oracle.status).toBe(401);
  });

  it('C. NODE_ENV=production 时即使设置 DEV_AUTH_BYPASS=true 也强制禁止 Bypass', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DEV_AUTH_BYPASS = 'true';
    expect(authMod.isDevAuthBypassEnabled()).toBe(false);
    const r = await post('/api/users/dev-guest');
    expect(r.status).toBe(403);
    expect(r.data?.error).toBe('DEV_AUTH_BYPASS_DISABLED');
  });

  it('D. 远端 LAN / 公网 / 伪造 X-Forwarded-For 请求被严格拒绝（仅允许 loopback）', () => {
    expect(authMod.isLoopbackOrigin({ socket: { remoteAddress: '127.0.0.1' }, ip: '127.0.0.1' })).toBe(true);
    expect(authMod.isLoopbackOrigin({ socket: { remoteAddress: '::1' }, ip: '::1' })).toBe(true);
    expect(authMod.isLoopbackOrigin({ socket: { remoteAddress: '::ffff:127.0.0.1' }, ip: '::ffff:127.0.0.1' })).toBe(true);
    // LAN IP 拒绝
    expect(authMod.isLoopbackOrigin({ socket: { remoteAddress: '192.168.1.50' }, ip: '192.168.1.50' })).toBe(false);
    expect(authMod.isLoopbackOrigin({ socket: { remoteAddress: '10.0.0.8' }, ip: '10.0.0.8' })).toBe(false);
    // 公网 IP 拒绝
    expect(authMod.isLoopbackOrigin({ socket: { remoteAddress: '203.0.113.10' }, ip: '203.0.113.10' })).toBe(false);
    // 伪造 X-Forwarded-For=127.0.0.1 但实际 socket 非 loopback 拒绝
    expect(authMod.isLoopbackOrigin({ socket: { remoteAddress: '203.0.113.10' }, ip: '127.0.0.1' })).toBe(false);
  });

  it('A/E/G/H. DEV_AUTH_BYPASS=true 时建立非 Admin 的唯一 Guest，支持占卜与持久化且重复调用不建新账号', async () => {
    process.env.DEV_AUTH_BYPASS = 'true';
    const first = await post('/api/users/dev-guest');
    expect(first.status).toBe(200);
    expect(first.data.ok).toBe(true);
    expect(first.data.guest).toBe(true);
    expect(first.data.role).toBe('guest');
    expect(first.data.isAdmin).toBe(false);
    expect(first.data.user.username).toBe('dev_guest');
    expect(first.data.token).toMatch(/^[a-f0-9]{64}$/);
    expect(first.data.user.profile.birthDate).toBe('1990-06-15');

    const countAfterFirst = usersStoreMod.userCount();
    const second = await post('/api/users/dev-guest');
    expect(second.status).toBe(200);
    expect(second.data.token).toBe(first.data.token);
    expect(usersStoreMod.userCount()).toBe(countAfterFirst);

    // Guest 占卜写入 SQLite 并可读回
    const token = first.data.token as string;
    const div = await post('/api/divine', {
      username: 'dev_guest',
      artId: 'tarot',
      inputs: { question: 'Guest 测试问题' },
      question: 'Guest 测试问题',
    }, token);
    expect(div.status).toBe(200);
    expect(div.data.divineId).toBeTruthy();

    const hist = await get('/api/divine?username=dev_guest', token);
    expect(hist.status).toBe(200);
    expect(hist.data.list.some((x: any) => x.divineId === div.data.divineId)).toBe(true);

    // Guest 主档案可更新并在下次恢复时保留
    const upd = await put('/api/users/dev_guest/profile', {
      profile: { birthDate: '1993-05-20', birthTime: '09:30', birthHourIndex: 5, gender: '女', location: null },
    }, token);
    expect(upd.status).toBe(200);

    const third = await post('/api/users/dev-guest');
    expect(third.data.user.profile.birthDate).toBe('1993-05-20');
  });

  it('F/I/J. Guest 与正式会员完全隔离，正常注册/登录不退化，无效 Token 仍被拒绝', async () => {
    process.env.DEV_AUTH_BYPASS = 'true';
    const guest = await post('/api/users/dev-guest');
    const guestToken = guest.data.token as string;

    // 保留名号禁止注册/登录
    const regReserved = await post('/api/users/register', { username: 'dev_guest', password: 'password123' });
    expect(regReserved.status).toBe(403);
    const loginReserved = await post('/api/users/login', { username: 'dev_guest', password: 'password123' });
    expect(loginReserved.status).toBe(403);

    // 正式会员正常注册与登录
    const reg = await post('/api/users/register', { username: 'formal_member', password: 'MemberPass123!' });
    expect(reg.status).toBe(200);
    const memberToken = reg.data.token as string;
    expect(memberToken).not.toBe(guestToken);

    const memberProf = await put('/api/users/formal_member/profile', {
      profile: { birthDate: '1988-08-08', birthTime: '08:08', birthHourIndex: 4, gender: '男', location: null },
    }, memberToken);
    expect(memberProf.status).toBe(200);

    // F. Guest 不可读取或修改正式会员数据
    const stealProfile = await get('/api/users/formal_member/profile', guestToken);
    expect(stealProfile.status).toBe(401);
    const stealRecords = await get('/api/users/formal_member/records', guestToken);
    expect(stealRecords.status).toBe(401);
    const hijackWrite = await put('/api/users/formal_member/profile', {
      profile: { birthDate: '2000-01-01', birthTime: '00:00', birthHourIndex: 0, gender: '女', location: null },
    }, guestToken);
    expect(hijackWrite.status).toBe(401);

    // J. 无效 Token 仍被拒绝
    const badOracle = await get('/api/oracle/runs', 'forged-invalid-token');
    expect(badOracle.status).toBe(401);

    // 正常会员登录不退化
    const login = await post('/api/users/login', { username: 'formal_member', password: 'MemberPass123!' });
    expect(login.status).toBe(200);
    expect(login.data.token).toMatch(/^[a-f0-9]{64}$/);
  });

  it('L. 关闭 DEV_AUTH_BYPASS 后，已签发的 Guest Token 立即失效；清除脚本不影响正式会员', async () => {
    process.env.DEV_AUTH_BYPASS = 'true';
    const guest = await post('/api/users/dev-guest');
    const guestToken = guest.data.token as string;
    expect((await get('/api/users/dev_guest/profile', guestToken)).status).toBe(200);

    // 关闭开发模式
    process.env.DEV_AUTH_BYPASS = 'false';
    expect((await post('/api/users/dev-guest')).status).toBe(403);
    expect((await get('/api/users/dev_guest/profile', guestToken)).status).toBe(401);
    expect((await get('/api/oracle/runs', guestToken)).status).toBe(401);

    // 生产模式同样彻底禁止
    process.env.NODE_ENV = 'production';
    process.env.DEV_AUTH_BYPASS = 'true';
    expect((await get('/api/users/dev_guest/profile', guestToken)).status).toBe(401);
    expect((await get('/api/oracle/runs', guestToken)).status).toBe(401);

    // 清除脚本仅清 dev_guest，保留 formal_member
    execFileSync(process.execPath, [path.resolve('scripts/clear-dev-guest.mjs')], {
      env: { ...process.env, GUANWEI_DATA_DIR: tmpDir },
    });
    expect(usersStoreMod.getUser('dev_guest')).toBeNull();
    expect(usersStoreMod.getUser('formal_member')).not.toBeNull();
  });
});
