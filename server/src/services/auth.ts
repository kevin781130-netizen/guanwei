// 鉴权统一入口：token → 用户（含过期校验）、请求来源判定
//
// 背景（2026-09 安全审查）：
//  - 三处路由各自实现 authedUsername，口径漂移：ai.ts 漏校验 tokenExpires（过期 token 在 AI 链路永久可用）
//  - 旧记录可能没有 tokenExpires 字段（1.3.3 前签发）→ 原逻辑视作「永不过期」；
//    这些 token 已随 npm 1.3.2 包公开泄漏，故一律按失效处理（用户重新登录即可获新 token）
import { getUserByToken, tokenMatches, type UserRow } from './usersStore.js';

export interface TokenUser { username: string; user: UserRow; isDemoGuest?: boolean }

/** 本机开发访客模式专用隔离名号（绝不具 Admin 权限，与正式会员完全隔离） */
export const DEV_GUEST_USERNAME = 'dev_guest';

/** 正式环境公开测试访客（Entry A）专用隔离前缀（每访客独立隔离，短效凭据，绝不具 Admin 或正式会员权限） */
export const DEMO_GUEST_PREFIX = 'demo_guest_';

/** 公开测试访客凭据有效期（默认 24 小时，可用 GUANWEI_DEMO_TTL_MS 调整，下限 60 秒） */
export function demoGuestTokenTtlMs(): number {
  const raw = Number(process.env.GUANWEI_DEMO_TTL_MS || 24 * 60 * 60 * 1000);
  return Number.isFinite(raw) && raw >= 60_000 ? raw : 24 * 60 * 60 * 1000;
}

/** 是否为公开测试访客隔离名号 */
export function isDemoGuestUsername(username: string): boolean {
  return typeof username === 'string' && username.startsWith(DEMO_GUEST_PREFIX);
}

/** 正式环境公开测试访客模式开关（默认开启，可设 GUANWEI_DEMO_GUEST=false 显式关闭） */
export function isDemoGuestEnabled(): boolean {
  return process.env.GUANWEI_DEMO_GUEST !== 'false';
}

/** 开发访客模式总闸门：默认 false；NODE_ENV=production 时强制禁止，绝不可绕过 */
export function isDevAuthBypassEnabled(): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  return process.env.DEV_AUTH_BYPASS === 'true';
}

/** 严格回环来源判定（仅 127.0.0.1 / ::1；拒绝 LAN、公网与伪造 X-Forwarded-For） */
export function isLoopbackOrigin(req: any): boolean {
  const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1';
  const sockRaw = String(req.socket?.remoteAddress || '');
  const sockIp = sockRaw.replace(/^::ffff:/, '');
  if (!isLoopback(sockIp)) return false;
  if (req.ip) {
    const reqIp = String(req.ip).replace(/^::ffff:/, '');
    if (!isLoopback(reqIp)) return false;
  }
  return true;
}

/** 请求携带的 token → 用户（无 token / 不匹配 / 已过期 → null） */
export function resolveTokenUser(req: any): TokenUser | null {
  const tk = String(req.headers['x-guanwei-token'] || '');
  if (!tk) return null;
  try {
    const user = getUserByToken(tk);   // 存储：统一 SQLite（含恒时比较）
    if (!user) return null;
    // 开发访客凭据仅在 DEV_AUTH_BYPASS=true（非 production）且严格 loopback 时生效；
    // 关闭开发模式后立即失效，绝不与正式会员凭据混用
    if (user.username === DEV_GUEST_USERNAME) {
      if (!isDevAuthBypassEnabled() || !isLoopbackOrigin(req)) return null;
    }
    // 公开测试访客（Entry A）：严格校验短效过期时间（即使来自可信内网也绝不免过期）
    if (isDemoGuestUsername(user.username)) {
      if (!isDemoGuestEnabled()) return null;
      if (!user.tokenExpires || !tokenMatches(user, tk, { trustedOrigin: false })) return null;
      return { username: user.username, user, isDemoGuest: true };
    }
    // 过期策略（2026-11-26 修）：
    //   · 正式账号：过期即失效（重新登录换新）
    //   · 占位账号：本机/内网来源下不过期——它没有登录入口，过期会让用户永久卡死；
    //     公网/非可信来源仍按过期失效处理（保留 W38 加固）
    if (!tokenMatches(user, tk, { trustedOrigin: isTrustedOrigin(req) })) return null;
    return { username: user.username, user };
  } catch { return null; }
}

/** 请求来源是否可信内网（回环 / RFC1918 / ULA）：匿名建档与占位账号放行仅限此类来源 */
export function isTrustedOrigin(req: any): boolean {
  const raw = String(req.ip || req.socket?.remoteAddress || '');
  const ip = raw.replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true;   // fc00::/7
  return false;
}

/** 显式放开匿名访问（公网部署且自担风险时设 GUANWEI_ALLOW_ANON=1） */
export function anonAllowed(): boolean {
  return process.env.GUANWEI_ALLOW_ANON === '1';
}

/** 强制所有匿名访问携带 token（公网部署更严；GUANWEI_REQUIRE_TOKEN=1） */
export function requireTokenAlways(): boolean {
  return process.env.GUANWEI_REQUIRE_TOKEN === '1';
}

/** 是否允许「无 token 的匿名操作」（建档/读占位账号） */
export function allowAnonymous(req: any): boolean {
  if (requireTokenAlways()) return false;
  return anonAllowed() || isTrustedOrigin(req);
}
