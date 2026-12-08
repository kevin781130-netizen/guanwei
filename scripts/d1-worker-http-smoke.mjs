import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.env.GUANWEI_WORKER_URL || 'http://127.0.0.1:8791').replace(/\/$/, '');
const ORIGIN = 'https://kevin781130-netizen.github.io';
const STATE = process.env.GUANWEI_SMOKE_STATE_FILE || join(tmpdir(), 'guanwei-d1-worker-smoke-state.json');
const USERNAME = 'd1_runtime_acceptance';
const PASSWORD = 'D1-Worker-Only-Password-2026!';
const results = [];

async function request(path, method = 'GET', body, token, origin = ORIGIN) {
  const headers = { Origin: origin, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Guanwei-Token'] = token;
  const response = await fetch(BASE + path, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* preserve raw body */ }
  return { status: response.status, headers: response.headers, text, data };
}
function status(result, expected, label) {
  assert.equal(result.status, expected, label + ': expected HTTP ' + expected + ', got ' + result.status + '; ' + result.text.slice(0, 500));
}
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', ...(detail === undefined ? {} : { detail }) });
  } catch (error) {
    results.push({ name, status: 'FAIL', error: error instanceof Error ? error.message : String(error) });
  }
}
async function finish() {
  const passed = results.filter(x => x.status === 'PASS').length;
  const failed = results.filter(x => x.status === 'FAIL').length;
  console.log(JSON.stringify({
    baseUrl: BASE,
    runtime: 'Wrangler local workerd + local D1; not a hosted Cloudflare measurement',
    configuredCpuCapMs: 10,
    mode: process.env.GUANWEI_SMOKE_RESUME === '1' ? 'persistence-resume' : 'full-http-smoke',
    totals: { passed, failed }, results, stateFile: STATE,
  }, null, 2));
  if (failed) process.exitCode = 1;
}

if (process.env.GUANWEI_SMOKE_RESUME === '1') {
  await check('D1 data survives Worker restart', async () => {
    const saved = JSON.parse(await readFile(STATE, 'utf8'));
    assert.equal(saved.username, USERNAME);
    const profile = await request('/api/users/' + encodeURIComponent(USERNAME) + '/profile', 'GET', undefined, saved.token);
    status(profile, 200, 'persisted member profile');
    assert.ok(profile.data && profile.data.profile);
    return 'existing member token remained valid after Worker restart';
  });
  await finish();
} else {
  await check('health uses migrated D1 binding', async () => {
    const r = await request('/api/health');
    status(r, 200, 'health');
    assert.equal(r.data?.status, 'ok');
    assert.equal(r.data?.store, 'd1');
    return r.data;
  });

  await check('CORS allowlist and rejection', async () => {
    const allowed = await request('/api/health');
    assert.equal(allowed.headers.get('access-control-allow-origin'), ORIGIN);
    const blocked = await request('/api/health', 'GET', undefined, undefined, 'https://not-allowed.invalid');
    status(blocked, 403, 'disallowed origin');
  });

  let memberToken;
  await check('member registration, scrypt login and token rotation', async () => {
    const registered = await request('/api/users/register', 'POST', { username: USERNAME, password: PASSWORD });
    status(registered, 200, 'register');
    assert.ok(registered.data?.token);
    memberToken = registered.data.token;
    await writeFile(STATE, JSON.stringify({ username: USERNAME, token: memberToken }), { mode: 0o600 });
    const login = await request('/api/users/login', 'POST', { username: USERNAME, password: PASSWORD });
    status(login, 200, 'login');
    assert.ok(login.data?.token);
    assert.notEqual(login.data.token, memberToken);
    const stale = await request('/api/users/' + USERNAME + '/profile', 'GET', undefined, memberToken);
    status(stale, 401, 'stale token');
    memberToken = login.data.token;
    await writeFile(STATE, JSON.stringify({ username: USERNAME, token: memberToken }), { mode: 0o600 });
    const current = await request('/api/users/' + USERNAME + '/profile', 'GET', undefined, memberToken);
    status(current, 200, 'rotated token');
    return 'registration and login both completed inside the configured local CPU cap';
  });

  let guestToken;
  await check('independent demo guest sessions', async () => {
    const a = await request('/api/users/demo-guest', 'POST', {});
    const b = await request('/api/users/demo-guest', 'POST', {});
    status(a, 200, 'guest A');
    status(b, 200, 'guest B');
    assert.ok(a.data?.token && b.data?.token);
    assert.notEqual(a.data.user.username, b.data.user.username);
    guestToken = a.data.token;
    const cross = await request('/api/users/' + encodeURIComponent(a.data.user.username) + '/profile', 'GET', undefined, b.data.token);
    status(cross, 401, 'cross-guest access');
    return 'two isolated guest identities';
  });

  await check('all nine chart engines through real Worker + local D1', async () => {
    assert.ok(guestToken, 'guest session unavailable');
    const charts = [
      ['bazi', { y: 1993, m: 1, d: 23, hourIndex: 1, gender: '男' }],
      ['ziwei', { ganzhi: '壬申', month: 1, day: 1, hour: 1, time: '02:00', gender: '男', location: null, birthYear: 1993, solarDate: [1993, 1, 23] }],
      ['astrology', { y: 1993, m: 1, d: 23, hour: 2, min: 0, lng: 116.4, lat: 39.9 }],
      ['qimen', { datetime: '2026-08-29T12:00:00' }],
      ['meihua', { mode: 'number', n1: 3, n2: 5, n3: 7 }],
      ['liuyao', {}],
      ['liuren', { datetime: '2026-08-29T12:00:00' }],
      ['xiaoliuren', { mode: 'time', m: 8, d: 29, h: 6 }],
      ['tarot', { n: 3 }],
    ];
    const passed = [];
    for (const [artId, inputs] of charts) {
      const r = await request('/api/divine', 'POST', { artId, inputs, question: 'D1 local runtime acceptance fixture' }, guestToken);
      status(r, 200, artId);
      assert.ok(r.data?.divineId, artId + ': missing persisted divination id');
      assert.ok(r.data?.resultRaw !== undefined, artId + ': missing chart result');
      passed.push(artId);
    }
    return passed;
  });

  await check('Oracle plan-only API', async () => {
    assert.ok(guestToken, 'guest session unavailable');
    const r = await request('/api/oracle/plan', 'POST', { question: '我和他會復合嗎？', profileId: 'main', maxStages: 1 }, guestToken);
    status(r, 200, 'Oracle plan');
    assert.equal(r.data?.execution?.mode, 'plan-only');
    assert.equal(r.data?.execution?.chartCalculation, false);
    return { stages: r.data?.plan?.stages?.length ?? null, execution: r.data?.execution };
  });

  await check('Oracle run and persisted history', async () => {
    assert.ok(guestToken, 'guest session unavailable');
    const requestId = 'd1runtime_' + randomBytes(6).toString('hex');
    const r = await request('/api/oracle/run', 'POST', { question: '我和他會復合嗎？', profileId: 'main', maxStages: 1, requestId }, guestToken);
    status(r, 200, 'Oracle run');
    const id = r.data?.ritual?.id;
    assert.ok(id, 'Oracle run did not return an id');
    assert.equal(r.data.ritual.status, 'completed');
    const detail = await request('/api/oracle/runs/' + encodeURIComponent(id), 'GET', undefined, guestToken);
    status(detail, 200, 'Oracle run detail');
    assert.equal(detail.data?.ritual?.id, id);
    const history = await request('/api/oracle/runs', 'GET', undefined, guestToken);
    status(history, 200, 'Oracle history');
    return { id, status: detail.data.ritual.status };
  });

  await check('AI remains safely disabled without provider credentials', async () => {
    assert.ok(guestToken, 'guest session unavailable');
    const r = await request('/api/ai/interpret/stream', 'POST', {}, guestToken);
    status(r, 503, 'AI disabled');
    assert.equal(r.data?.error, 'AI_UNCONFIGURED');
  });

  await check('deterministic Tarot SSE stream', async () => {
    const spreads = await request('/api/tarot/spreads');
    status(spreads, 200, 'Tarot spreads');
    const spread = spreads.data?.spreads?.find(x => x.id === 'three') ?? spreads.data?.spreads?.[0];
    assert.ok(spread?.id, 'no Tarot spread available');
    const draw = await request('/api/tarot/draw', 'POST', { spreadId: spread.id });
    status(draw, 200, 'Tarot draw');
    const stream = await request('/api/tarot/interpret/stream', 'POST', {
      cards: draw.data.cards, spread: draw.data.spread, question: 'D1 local stream acceptance',
    });
    status(stream, 200, 'Tarot stream');
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/i);
    assert.match(stream.text, /data: \[DONE\]/);
    return { bytes: Buffer.byteLength(stream.text), contentType: stream.headers.get('content-type') };
  });

  await finish();
}
