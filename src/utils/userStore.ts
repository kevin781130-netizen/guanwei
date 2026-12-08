// 本地用户体系（演示级）：注册/登录/会话/出生档案
// 注意：仅本地存储（localStorage），密码为演示级哈希，不适用于生产环境
import type { GeoLocation } from '@core/types';
import { claimTokenOf, clearClaimToken } from '../services/api';
import { apiUrl } from '../services/apiBase';

export interface UserProfile {
  birthDate: string;          // YYYY-MM-DD（公历）
  birthTime: string;          // 精确出生时刻 HH:MM（东玄匹配时辰，星盘直接用）
  birthHourIndex: number;     // 0-11 时辰序（兼容旧数据；新数据由 birthTime 派生）
  birthTimeUnknown?: boolean; // 时辰未知（true 时不排时柱，AI 解读仅依年月日三柱）
  gender: '男' | '女';
  location: GeoLocation | null;
  /** 命主已知人生经历（用于 AI 解读校准：报告须呼应该年份事件，不得与其矛盾） */
  lifeEvents?: { year: number; text: string }[];
}

export interface NamedProfile {
  id: string;
  name: string;      // 示例档案名称
  profile: UserProfile;
}

export const DEV_GUEST_USERNAME = 'dev_guest';
export const DEMO_GUEST_PREFIX = 'demo_guest_';

export function isDemoGuestUsername(username: string | undefined | null): boolean {
  return typeof username === 'string' && username.startsWith(DEMO_GUEST_PREFIX);
}

export interface User {
  username: string;
  passHash: string;
  createdAt: number;
  profile: UserProfile;      // 主档案（唯一，默认账号档案）
  samples: NamedProfile[];   // 示例档案（命名保存）
  /** False only when the server has not yet confirmed a complete primary profile. */
  profileSaved?: boolean;
  /** True for backend-issued guest sessions (dev_guest or demo_guest_*). */
  isGuest?: boolean;
  /** True only for production-safe public demo guest session (Entry A). */
  isDemoGuest?: boolean;
}

export function isDemoGuestUser(user: User | null | undefined): boolean {
  return Boolean(user && (user.isDemoGuest || isDemoGuestUsername(user.username)));
}

const USERS_KEY = 'guanwei_users';

// ===== 云同步（前后端联调：后端可用时自动同步，统一走 apiUrl） =====
const API = apiUrl('/users');

async function apiOk(): Promise<boolean> {
  try {
    const res = await fetch(apiUrl('/health'));
    return res.ok;
  } catch { return false; }
}

export async function syncProfileToServer(username: string, profile: UserProfile, samples: NamedProfile[]): Promise<void> {
  if (!(await apiOk())) return;
  try {
    await fetch(API + '/' + encodeURIComponent(username) + '/profile', {
      method: 'PUT',
      headers: syncHeaders(),
      body: JSON.stringify({ profile, samples }),
    });
  } catch { /* 离线忽略 */ }
}

export async function pushRecordsToServer(username: string, records: unknown[]): Promise<void> {
  if (!(await apiOk())) return;
  try {
    await fetch(API + '/' + encodeURIComponent(username) + '/records', {
      method: 'PUT',
      headers: syncHeaders(),
      body: JSON.stringify({ records }),
    });
  } catch { /* 离线忽略 */ }
}

export async function pullRecordsFromServer(username: string): Promise<unknown[] | null> {
  if (!(await apiOk())) return null;
  try {
    const res = await fetch(API + '/' + encodeURIComponent(username) + '/records', { headers: syncHeaders() });
    if (!res.ok) return null;
    const data = await res.json();
    return data.records || null;
  } catch { return null; }
}
const SESSION_KEY = 'guanwei_session';

// 演示级确定性哈希（djb2）
export function hashPassword(pw: string): string {
  let h = 5381;
  const s = 'guanwei::' + pw;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return 'h' + h.toString(16);
}

function loadUsers(): User[] {
  try {
    const users: User[] = JSON.parse(localStorage.getItem(USERS_KEY) || '[]');
    // 数据迁移：旧版本用户无 samples 字段
    return users.map(u => ({
      ...u,
      profile: migrateProfile(u.profile),
      samples: (u.samples || []).map(s => ({ ...s, profile: migrateProfile(s.profile) })),
    }));
  }
  catch { return []; }
}

function saveUsers(users: User[]): void {
  localStorage.setItem(USERS_KEY, JSON.stringify(users));
}

export const DEFAULT_PROFILE: UserProfile = {
  birthDate: '1990-06-15',
  birthTime: '12:00',
  birthHourIndex: 6,
  gender: '男',
  location: null,
}

export interface AuthResult { ok: boolean; message: string; user?: User }

function hasPrimaryProfile(value: unknown): value is UserProfile {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<UserProfile>;
  if (typeof p.birthDate !== 'string' || !/^\d{4}-\d{1,2}-\d{1,2}$/.test(p.birthDate)) return false;
  const [y,m,d] = p.birthDate.split('-').map(Number);
  const date = new Date(Date.UTC(y,m-1,d));
  return y >= 1900 && y <= 2100 && date.getUTCFullYear() === y && date.getUTCMonth() === m-1 && date.getUTCDate() === d
    && (p.gender === '男' || p.gender === '女')
    && (p.birthTimeUnknown === true || (typeof p.birthTime === 'string' && /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(p.birthTime))
      || (Number.isInteger(p.birthHourIndex) && p.birthHourIndex! >= 0 && p.birthHourIndex! <= 11));
}

function formProfile(value: unknown): UserProfile {
  const p = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<UserProfile> : {};
  return migrateProfile({ ...DEFAULT_PROFILE, ...p, location: p.location ?? null,
    birthTime: typeof p.birthTime === 'string' ? p.birthTime : '' } as UserProfile);
}

// Use AbortController rather than AbortSignal.any/timeout for older Safari compatibility.
async function authRequestJson(url: string, init: RequestInit, external?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (external?.aborted) abort();
  external?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 15000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const data = await res.json().catch(() => null);
    if (controller.signal.aborted) throw new Error('AUTH_ABORTED');
    return { res, data };
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', abort);
  }
}

function authMessage(data: any, fallback: string): string {
  return typeof data?.message === 'string' ? data.message : typeof data?.error === 'string' ? data.error : fallback;
}

/** Real application login/register. The server, not the local demo password hash, is authoritative. */
export async function authenticateOnline(mode: 'register' | 'login', username: string, password: string, signal?: AbortSignal): Promise<AuthResult> {
  const name = username.trim();
  if (name.length < 2 || name.length > 24) return { ok: false, message: '名号须为二至二十四字' };
  if (mode === 'register' && password.length < 8) return { ok: false, message: '密语至少八位' };
  if (!password) return { ok: false, message: '请输入密语' };
  const before = localStorage.getItem(SESSION_KEY);
  try {
    const claimToken = mode === 'register' ? claimTokenOf(name) : '';
    const { res, data } = await authRequestJson(API + '/' + mode, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: name, password, ...(claimToken ? { claimToken } : {}) }),
    }, signal);
    if (!res.ok) return { ok: false, message: authMessage(data, '入馆失败，请检查账号或服务状态') };
    if (data?.ok !== true || typeof data.token !== 'string' || !data.token || data.user?.username !== name)
      return { ok: false, message: '服务端未返回有效登录凭据，请重试' };
    if (signal?.aborted || localStorage.getItem(SESSION_KEY) !== before) return { ok: false, message: '会话已变更，请重新登录' };
    const users = loadUsers();
    const old = users.find(x => x.username === name);
    // Retain local-only edits before refreshing from the authoritative server.
    if (old && (old.passHash || (old.profileSaved !== false && JSON.stringify(old.profile) !== JSON.stringify(data.user.profile))
      || (old.samples.length > 0 && JSON.stringify(old.samples) !== JSON.stringify(data.user.samples)))) {
      const backupKey = 'guanwei_legacy_profile_' + encodeURIComponent(name) + ':' + Date.now();
      localStorage.setItem(backupKey, JSON.stringify({ profile: old.profile, samples: old.samples }));
    }
    const rawProfile = data.user.profile;
    const user: User = { username: name, passHash: '', createdAt: old?.createdAt ?? Date.now(),
      profile: formProfile(rawProfile), profileSaved: hasPrimaryProfile(rawProfile),
      samples: (Array.isArray(data.user.samples) ? data.user.samples : []).filter((x: any) =>
        x && typeof x.id === 'string' && typeof x.name === 'string' && hasPrimaryProfile(x.profile))
        .map((x: any) => ({ id: x.id, name: x.name, profile: formProfile(x.profile) })) };
    saveUsers([...users.filter(x => x.username !== name), user]);
    setSession(name, data.token);
    if (mode === 'register' && claimToken) clearClaimToken(name);
    return { ok: true, message: '入馆成功', user };
  } catch {
    return { ok: false, message: '无法连接入馆服务，请确认后端运行后重试' };
  }
}

/** Commit the primary profile only after the authenticated server accepts it. */
export async function savePrimaryProfileOnline(profile: UserProfile): Promise<AuthResult> {
  const user = currentUser();
  const token = sessionToken();
  if (!user || !token) return { ok: false, message: '请先重新登录，取得服务端凭据' };
  if (!hasPrimaryProfile(profile)) return { ok: false, message: '请填写有效的出生日期、时刻及性别' };
  const before = localStorage.getItem(SESSION_KEY);
  try {
    const { res, data } = await authRequestJson(API + '/' + encodeURIComponent(user.username) + '/profile', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Guanwei-Token': token },
      body: JSON.stringify({ profile }),
    });
    if (!res.ok) return { ok: false, message: authMessage(data, '档案保存失败，请重试') };
    if (data?.ok !== true || !hasPrimaryProfile(data.profile)) return { ok: false, message: '服务端未确认完整档案，请重试' };
    if (localStorage.getItem(SESSION_KEY) !== before) return { ok: false, message: '会话已变更，请重新登录' };
    const users = loadUsers();
    const index = users.findIndex(x => x.username === user.username);
    if (index < 0) return { ok: false, message: '会话已变更，请重新登录' };
    const saved = { ...users[index], profile: formProfile(data.profile), profileSaved: true };
    users[index] = saved;
    saveUsers(users);
    return { ok: true, message: '主档案已存', user: saved };
  } catch {
    return { ok: false, message: '档案保存失败，请确认后端运行后重试' };
  }
}

/**
 * 本机开发访客自动引导：向后端 POST /api/users/dev-guest 请求访客凭据。
 * - 后端未开启 DEV_AUTH_BYPASS（或 NODE_ENV=production）时返回 403，前端静默保持正常会员模式；
 * - 若本地残留旧 dev_guest 会话但后端已关闭 bypass，自动清除失效的访客会话；
 * - 若已登录正式会员，绝不覆盖正式会员会话。
 */
export async function ensureDevGuestSession(signal?: AbortSignal): Promise<User | null> {
  const existing = currentUser();
  const existingToken = sessionToken();
  if (existing && existingToken && existing.username !== DEV_GUEST_USERNAME && !existing.isGuest) {
    return existing;
  }
  const before = localStorage.getItem(SESSION_KEY);
  try {
    const { res, data } = await authRequestJson(API + '/dev-guest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }, signal);
    if (!res.ok) {
      if (existing && (existing.username === DEV_GUEST_USERNAME || existing.isGuest) && localStorage.getItem(SESSION_KEY) === before) {
        logout();
      }
      return null;
    }
    if (data?.ok !== true || data?.guest !== true || typeof data.token !== 'string' || !data.token || data.user?.username !== DEV_GUEST_USERNAME) {
      return null;
    }
    if (signal?.aborted || localStorage.getItem(SESSION_KEY) !== before) return null;
    const users = loadUsers();
    const old = users.find(x => x.username === DEV_GUEST_USERNAME);
    const rawProfile = data.user.profile;
    const user: User = {
      username: DEV_GUEST_USERNAME,
      passHash: '',
      createdAt: old?.createdAt ?? Date.now(),
      profile: formProfile(rawProfile),
      profileSaved: hasPrimaryProfile(rawProfile),
      isGuest: true,
      samples: (Array.isArray(data.user.samples) ? data.user.samples : []).filter((x: any) =>
        x && typeof x.id === 'string' && typeof x.name === 'string' && hasPrimaryProfile(x.profile))
        .map((x: any) => ({ id: x.id, name: x.name, profile: formProfile(x.profile) })),
    };
    saveUsers([...users.filter(x => x.username !== DEV_GUEST_USERNAME), user]);
    setSession(DEV_GUEST_USERNAME, data.token);
    return user;
  } catch {
    return null;
  }
}

/**
 * 正式环境公开测试访客会话（Entry A）：向后端 POST /api/users/demo-guest 请求或续用短效隔离凭据。
 * - 若当前已是正式会员且未传 force=true，则绝不覆盖正式会员会话；
 * - 若当前已是 demo_guest_*，则携带既有 token 续用同一隔离身份（刷新页面不丢资料与历史）。
 */
export async function ensureDemoGuestSession(opts: {
  profile?: Partial<UserProfile>;
  force?: boolean;
  signal?: AbortSignal;
} = {}): Promise<{ ok: boolean; user?: User; token?: string; message?: string }> {
  const existing = currentUser();
  const existingToken = sessionToken();
  if (!opts.force && existing && existingToken && !existing.isGuest && !isDemoGuestUser(existing)) {
    return { ok: true, user: existing, token: existingToken };
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (existing && existingToken && isDemoGuestUser(existing)) {
    headers['X-Guanwei-Token'] = existingToken;
  }
  try {
    const { res, data } = await authRequestJson(API + '/demo-guest', {
      method: 'POST',
      headers,
      body: JSON.stringify(opts.profile ? { profile: opts.profile } : {}),
    }, opts.signal);
    if (!res.ok) {
      if (existing && isDemoGuestUser(existing)) logout();
      return { ok: false, message: authMessage(data, '无法建立公开测试会话，请确认后端服务已启动') };
    }
    const uname = typeof data?.user?.username === 'string' ? data.user.username : '';
    if (data?.ok !== true || data?.demoGuest !== true || typeof data.token !== 'string' || !data.token || !isDemoGuestUsername(uname)) {
      return { ok: false, message: '公开测试会话响应异常' };
    }
    if (opts.signal?.aborted) return { ok: false, message: '已取消' };
    const users = loadUsers();
    const old = users.find(x => x.username === uname);
    const rawProfile = data.user.profile;
    const user: User = {
      username: uname,
      passHash: '',
      createdAt: old?.createdAt ?? Date.now(),
      profile: formProfile(rawProfile),
      profileSaved: hasPrimaryProfile(rawProfile),
      isGuest: true,
      isDemoGuest: true,
      samples: (Array.isArray(data.user.samples) ? data.user.samples : []).filter((x: any) =>
        x && typeof x.id === 'string' && typeof x.name === 'string' && hasPrimaryProfile(x.profile))
        .map((x: any) => ({ id: x.id, name: x.name, profile: formProfile(x.profile) })),
    };
    saveUsers([...users.filter(x => x.username !== uname), user]);
    setSession(uname, data.token);
    return { ok: true, user, token: data.token };
  } catch {
    return { ok: false, message: '无法连接后端服务（公开测试会话未建立）' };
  }
}

export function register(username: string, password: string, profile: UserProfile = DEFAULT_PROFILE): AuthResult {
  const name = username.trim();
  if (name.length < 2) return { ok: false, message: '名号至少二字' };
  if (password.length < 4) return { ok: false, message: '密语至少四位' };
  const users = loadUsers();
  if (users.some(u => u.username === name)) return { ok: false, message: '此名号已有人用' };
  const user: User = { username: name, passHash: hashPassword(password), createdAt: Date.now(), profile, samples: [] };
  users.push(user);
  saveUsers(users);
  setSession(name);
  // 后端在线时换取云同步 token（离线纯本地也能用）
  fetchServerToken(name, password);
  return { ok: true, message: '入馆成功', user };
}

export function login(username: string, password: string): AuthResult {
  const users = loadUsers();
  const user = users.find(u => u.username === username.trim());
  if (!user || user.passHash !== hashPassword(password)) return { ok: false, message: '名号或密语未合' };
  setSession(user.username);
  // 后端在线时换取云同步 token
  fetchServerToken(user.username, password);
  return { ok: true, message: '入馆成功', user };
}

// 向后端登录/注册换取云同步 token（失败静默——离线纯本地场景不受影响）
// 前端注册/登录是本地体系；后端用户库（SQLite users 表）无此用户时自动注册（同密码）以获取 token
async function fetchServerToken(username: string, password: string): Promise<void> {
  const before = localStorage.getItem(SESSION_KEY);
  try {
    let res = await fetch(API + '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      // 后端无此用户 → 注册；若该名号已被「起占自动建档」占位，须携带建档时下发的 claimToken 方可升级
      // （claimToken 由起占响应下发并由 services/api 落地本地，见 L-NEW1 闭环）
      const claimToken = claimTokenOf(username);
      res = await fetch(API + '/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, ...(claimToken ? { claimToken } : {}) }),
      });
      if (!res.ok) return;
      clearClaimToken(username);   // 一次性凭据，成功升级后即弃
    }
    const data = await res.json();
    if (data.token && before && localStorage.getItem(SESSION_KEY) === before) {
      const sess = JSON.parse(before);
      if (sess.username !== username) return;
      sess.token = data.token;
      localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
    }
  } catch { /* 离线忽略 */ }
}

export function logout(): void {
  localStorage.removeItem(SESSION_KEY);
}

function setSession(username: string, token?: string): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ username, token: token || '', loginAt: Date.now() }));
}

/** 当前会话的云同步 token（登录/注册时后端签发） */
export function sessionToken(): string {
  try {
    const sess = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return sess?.token || '';
  } catch { return ''; }
}

/** 云同步请求头：带 token 则后端校验归属（写他人档案会被拒） */
function syncHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  const tk = sessionToken();
  if (tk) h['X-Guanwei-Token'] = tk;
  return h;
}

export function currentUser(): User | null {
  try {
    const sess = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!sess?.username) return null;
    return loadUsers().find(u => u.username === sess.username) || null;
  } catch { return null; }
}

export function updateProfile(profile: Partial<UserProfile>): User | null {
  const user = currentUser();
  if (!user) return null;
  const users = loadUsers();
  const idx = users.findIndex(u => u.username === user.username);
  if (idx < 0) return null;
  users[idx] = { ...users[idx], profile: { ...users[idx].profile, ...profile } };
  saveUsers(users);
  return users[idx];
}

// ===== 示例档案管理 =====

// 追加示例档案（命名保存）
export function addSampleProfile(name: string, profile: UserProfile): User | null {
  const user = currentUser();
  if (!user) return null;
  const users = loadUsers();
  const idx = users.findIndex(u => u.username === user.username);
  if (idx < 0) return null;
  users[idx] = {
    ...users[idx],
    samples: [...users[idx].samples, { id: 's' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), name: name.trim() || '未名档案', profile }],
  };
  saveUsers(users);
  return users[idx];
}

// 编辑示例档案
export function updateSampleProfile(id: string, profile: UserProfile): User | null {
  const user = currentUser();
  if (!user) return null;
  const users = loadUsers();
  const idx = users.findIndex(u => u.username === user.username);
  if (idx < 0) return null;
  users[idx] = {
    ...users[idx],
    samples: users[idx].samples.map(s => s.id === id ? { ...s, profile: { ...s.profile, ...profile } } : s),
  };
  saveUsers(users);
  return users[idx];
}

// 删除示例档案
export function removeSampleProfile(id: string): User | null {
  const user = currentUser();
  if (!user) return null;
  const users = loadUsers();
  const idx = users.findIndex(u => u.username === user.username);
  if (idx < 0) return null;
  users[idx] = { ...users[idx], samples: users[idx].samples.filter(s => s.id !== id) };
  saveUsers(users);
  return users[idx];
}

// 示例档案设为主档案（原主档案转为示例档案）
export function promoteSampleProfile(id: string): User | null {
  const user = currentUser();
  if (!user) return null;
  const users = loadUsers();
  const idx = users.findIndex(u => u.username === user.username);
  if (idx < 0) return null;
  const sample = users[idx].samples.find(s => s.id === id);
  if (!sample) return null;
  const oldPrimary = users[idx].profile;
  users[idx] = {
    ...users[idx],
    profile: sample.profile,
    samples: [
      ...users[idx].samples.filter(s => s.id !== id),
      { id: 's' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), name: '旧主档案', profile: oldPrimary },
    ],
  };
  saveUsers(users);
  return users[idx];
}

// 记录隔离 key（未登录 → guest）
export function recordsKey(): string {
  return 'guanwei_records_' + (currentUser()?.username || 'guest');
}
// 旧档案迁移：无 birthTime 时由时辰序推算（取时辰中点）
function migrateProfile(p: UserProfile): UserProfile {
  if (!p) return DEFAULT_PROFILE;
  if (p.birthTimeUnknown === true || p.birthTime) return { ...p, location: p.location ?? null };
  const hour = ((p.birthHourIndex ?? 4) * 2) % 24;
  return { ...p, location: p.location ?? null, birthTime: String(hour).padStart(2, '0') + ':00' };
}