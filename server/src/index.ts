import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// 轻量 .env 加载（无第三方依赖；兼容源码运行、dist-bundle 打包运行与项目根目录启动）
// 支持：# 注释行、空行、KEY=value（可带双引号/单引号，内嵌转义 \n \t \" \\ 与注释剥离）
(() => {
  try {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const candidates = Array.from(new Set([
      path.join(__dirname, '..', '.env'),          // server/.env（源码或 dist-bundle）
      path.join(__dirname, '..', '..', '.env'),    // repo root .env
      path.join(process.cwd(), '.env'),            // 当前工作目录 .env
    ]));
    const envFile = candidates.find(p => fs.existsSync(p));
    if (!envFile) return;
    const content = fs.readFileSync(envFile, 'utf-8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;               // 空行 / 注释行
      const eq = line.indexOf('=');
      if (eq <= 0) continue;                                      // 无等号 → 跳过
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;        // 非法键名 → 跳过
      if (process.env[key] !== undefined) continue;               // 环境变量优先，不覆盖
      let val = line.slice(eq + 1).trim();
      // 注：仅支持「整行注释」（行首 #）。不做行内注释剥离——API Key 可能含「 #」，
      // 原实现会把密钥截断且仍报「已配置」，故障延后到运行期 401（2026-09 修 P1-5）
      // 引号包裹 → 整体剥引号 + 处理转义（仅双引号内做转义展开）
      const q = val.startsWith('"') ? '"' : val.startsWith("'") ? "'" : null;
      if (q && val.endsWith(q) && val.length >= 2) {
        val = val.slice(1, -1);
        if (q === '"') {
          val = val.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        }
      } else {
        val = val.trim();
      }
      process.env[key] = val;
    }
    console.log('· 已加载 .env（LLM_PROVIDER=' + (process.env.LLM_PROVIDER || '未配置') + '）');
  } catch { /* 无 .env 时忽略 */ }
})();

import express from 'express';
import cors from 'cors';
import tarotRouter from './routes/tarot.js';
import aiRouter from './routes/ai.js';
import usersRouter from './routes/users.js';
import divineRouter from './routes/divine.js';
import hourRouter from './routes/hour.js';
import oracleRouter from './routes/oracle.js';
import gameRouter from './routes/game.js';
import { DATA_DIR, DIVINE_DB } from './services/dataDir.js';
import { closeDb } from './services/db.js';
import { ensureInit as initUsersStore, userCount, cleanupExpiredDemoGuests } from './services/usersStore.js';
import { DEMO_GUEST_PREFIX, isDemoGuestEnabled } from './services/auth.js';

const app = express();
const PORT = process.env.PORT || 3018;
// 默认只绑本机（个人自托管场景）；容器/局域网部署用 HOST=0.0.0.0 显式放开
const HOST = process.env.HOST || '127.0.0.1';
// 反代（nginx/Docker）后取真实客户端 IP：否则限流键恒为网关地址，退化为全站单桶（2026-09 修 P1-2）
app.set('trust proxy', 'loopback, linklocal, uniquelocal');

// CORS：默认仅同源/本机（原 `cors()` 全开，配合匿名占位账号放行可被任意站点跨源读取，2026-09 修 P2-1）
// 需要放开时设 GUANWEI_ALLOWED_ORIGINS=https://kevin781130-netizen.github.io,https://b.com
const ALLOWED = (process.env.GUANWEI_ALLOWED_ORIGINS || '')
  .split(',')
  .map(x => x.trim().replace(/\/+$/, ''))
  .filter(Boolean);
app.use(cors({
  origin(origin: string | undefined, cb: (e: Error | null, ok?: boolean) => void) {
    if (!origin) return cb(null, true);                       // 同源/服务端调用
    const normalized = origin.replace(/\/+$/, '');
    if (ALLOWED.length === 0) {
      const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(normalized);
      return cb(null, local);                                  // 未配置 → 仅本机前端
    }
    return cb(null, ALLOWED.includes(normalized));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-Guanwei-Token', 'Authorization'],
  exposedHeaders: ['Retry-After'],
}));
app.use(express.json());

// ─── 限流（防 BYOK Key 被刷爆 / 无限建占刷库）：per-IP + per-路由组 令牌桶 ───
// /api/ai：每分钟 30 次（AI 烧 token，重点防护）
// /api/divine 写：每分钟 60 次（防无限建占刷 SQLite）
// 2026-09 修 P1-1：桶键含路由组——原实现单 Map 仅按 IP 计数，
// 用户连续起占 31 次会把首个 AI 解读请求顶成 429（跨路由互相误伤）
const RATE_ENV = (k: string, d: number) => Number(process.env[k] || d);
const AI_RATE_LIMIT = { windowMs: 60_000, max: RATE_ENV('GUANWEI_RATE_AI', 30) };
const DIVINE_RATE_LIMIT = { windowMs: 60_000, max: RATE_ENV('GUANWEI_RATE_DIVINE', 60) };
const hits = new Map<string, { count: number; resetAt: number }>();
// 定期清理过期桶（防内存泄漏，M-NEW3）
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (now > v.resetAt) hits.delete(k);
}, 10 * 60 * 1000).unref();

function rateLimit(group: string, limit: { windowMs: number; max: number }) {
  return (req: any, res: any, next: any) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = group + ':' + ip;
    const now = Date.now();
    const rec = hits.get(key);
    if (!rec || now > rec.resetAt) {
      hits.set(key, { count: 1, resetAt: now + limit.windowMs });
      return next();
    }
    rec.count++;
    if (rec.count > limit.max) {
      // 与开放 API 同口径：给出可退避的秒数（前端据此退避重试）
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rec.resetAt - now) / 1000))));
      return res.status(429).json({ error: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' });
    }
    next();
  };
}
app.use('/api/ai', rateLimit('ai', AI_RATE_LIMIT));
app.use('/api/divine', (req, res, next) => {
  if (req.method === 'GET') return next();  // 读操作不限制
  return rateLimit('divine', DIVINE_RATE_LIMIT)(req, res, next);
});
// 登录/注册：更严阈值（防口令爆破与脚本化抢注，2026-09 修 P1-3）
const AUTH_RATE_LIMIT = { windowMs: 60_000, max: RATE_ENV('GUANWEI_RATE_AUTH', 10) };
const DEMO_SESSION_RATE_LIMIT = { windowMs: 60_000, max: RATE_ENV('GUANWEI_RATE_DEMO_SESSION', 15) };
const GENERIC_LIMIT = { windowMs: 60_000, max: RATE_ENV('GUANWEI_RATE_GENERIC', 120) };
app.use('/api/users/login', rateLimit('login', AUTH_RATE_LIMIT));
app.use('/api/users/register', rateLimit('register', AUTH_RATE_LIMIT));
app.use('/api/users/demo-guest', rateLimit('demo-guest', DEMO_SESSION_RATE_LIMIT));
app.use('/api/users', rateLimit('users', GENERIC_LIMIT));
// 其余匿名计算端点（原不在任何桶内 → 可被无上限刷，2026-09 修 P0-5/P2-7）
app.use('/api/tarot', rateLimit('tarot', GENERIC_LIMIT));
app.use('/api/hour', rateLimit('hour', GENERIC_LIMIT));
app.use('/api/oracle/runs/:id/interpret', rateLimit('ai', AI_RATE_LIMIT));
app.use('/api/game/v1/oracle/runs/:id/interpret', rateLimit('ai', AI_RATE_LIMIT));
app.use('/api/game/v1/oracle/runs/:id/dialogue', rateLimit('ai', AI_RATE_LIMIT));
app.use('/api/oracle/run', rateLimit('oracle-reasoning', AI_RATE_LIMIT));
app.use('/api/game/v1/oracle/run', rateLimit('oracle-reasoning', AI_RATE_LIMIT));
app.use('/api/oracle/runs/:id/resume', rateLimit('oracle-reasoning', AI_RATE_LIMIT));
app.use('/api/game/v1/oracle/runs/:id/resume', rateLimit('oracle-reasoning', AI_RATE_LIMIT));
app.use('/api/oracle', rateLimit('oracle', GENERIC_LIMIT));
app.use('/api/game', rateLimit('game', GENERIC_LIMIT));

// 请求日志（联调排查用）
app.use((req, res, next) => {
  res.on('finish', () => {
    console.log('[' + new Date().toLocaleTimeString() + '] ' + req.method + ' ' + req.originalUrl + ' → ' + res.statusCode);
  });
  next();
});

// /api 根信息（便于浏览器直接访问确认后端）
app.get('/api', (_req, res) => {
  res.json({
    name: '观微后端',
    status: 'ok',
    endpoints: ['/api/health', '/api/ai/providers', '/api/ai/interpret', '/api/ai/interpret/stream', '/api/users/*', '/api/divine', '/api/oracle/plan', '/api/oracle/run', '/api/oracle/runs', '/api/oracle/runs/:id', '/api/oracle/runs/:id/resume', '/api/oracle/runs/:id/recover', '/api/oracle/runs/:id/interpret', '/api/game/v1/manifest', '/api/game/v1/oracle/*', '/api/game/v1/oracle/runs/:id/dialogue'],
    time: Date.now(),
  });
});

app.get('/api/health', (_req, res) => {
  // 轻量自检：数据目录可写 + LLM 配置状态（不含敏感值）
  let dataDirOk = true;
  try { fs.accessSync(DATA_DIR, fs.constants.W_OK); } catch { dataDirOk = false; }
  // 只报账号数量与存储类型，不泄露账号名（隐私口径）
  let users: number | null = null;
  try { users = userCount(); } catch { /* 库不可读时保持 null */ }
  res.json({
    status: dataDirOk ? 'ok' : 'degraded',
    dataDir: dataDirOk ? 'ok' : 'readonly',
    store: 'sqlite',
    users,
    demoGuest: isDemoGuestEnabled(),
    timestamp: Date.now(),
  });
});

app.use('/api/tarot', tarotRouter);
app.use('/api/ai', aiRouter);
app.use('/api/users', usersRouter);
app.use('/api/divine', divineRouter);
app.use('/api', hourRouter);
app.use('/api/oracle', oracleRouter);
app.use('/api/game', gameRouter);
// Versioned game facade reuses the same authenticated Oracle handlers and SQLite records.
app.use('/api/game/v1/oracle', oracleRouter);

// API 路由优先于静态文件与 SPA fallback：未匹配的 /api/* 一律返回 JSON 404，绝不回退到 index.html
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API_NOT_FOUND', message: '接口不存在' });
});

// 桌面模式同源静态资源服务（仅在设置 GUANWEI_STATIC_DIR 时启用，不影响原有纯 API Web Server 模式）
const rawStaticDir = (process.env.GUANWEI_STATIC_DIR || '').trim();
if (rawStaticDir) {
  const staticRoot = path.resolve(rawStaticDir);
  if (fs.existsSync(staticRoot) && fs.statSync(staticRoot).isDirectory()) {
    // 严格路径穿越防护：拦截空字节、编码/明文 .. 及越界解析
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const rawPath = (req.url || '/').split('?')[0];
      if (rawPath.includes('\0') || rawPath.includes('\\')) {
        return res.status(400).json({ error: 'BAD_PATH', message: '非法资源路径' });
      }
      let decoded = '';
      try { decoded = decodeURIComponent(rawPath); } catch {
        return res.status(400).json({ error: 'BAD_PATH', message: '非法资源路径编码' });
      }
      if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').some(seg => seg === '..')) {
        return res.status(403).json({ error: 'PATH_TRAVERSAL_BLOCKED', message: '禁止越界访问' });
      }
      const resolved = path.resolve(staticRoot, '.' + (decoded.startsWith('/') ? decoded : '/' + decoded));
      if (resolved !== staticRoot && !resolved.startsWith(staticRoot + path.sep)) {
        return res.status(403).json({ error: 'PATH_TRAVERSAL_BLOCKED', message: '禁止越界访问' });
      }
      next();
    });

    app.use(express.static(staticRoot, {
      dotfiles: 'deny',
      index: 'index.html',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-store');
        }
      },
    }));

    // SPA fallback（仅对非 /api 路径回退至 index.html；带静态扩展名的缺失资源返回 404）
    const indexHtml = path.join(staticRoot, 'index.html');
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      if (path.extname(req.path)) return res.status(404).end();
      if (!fs.existsSync(indexHtml)) return res.status(404).end();
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(indexHtml);
    });
    console.log(`[static] 已挂载桌面静态资源目录: ${staticRoot}`);
  } else {
    console.warn(`[static] GUANWEI_STATIC_DIR 不存在或非目录，忽略: ${staticRoot}`);
  }
}

// 统一错误处理（2026-09 修 P1-1）：JSON 解析失败/未捕获异常一律返回 JSON，
// 且不把堆栈与绝对路径回给客户端（原实现由 Express 默认处理器返回 HTML 堆栈页）
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err?.status || err?.statusCode || 500;
  const isJsonErr = err?.type === 'entity.parse.failed';
  if (status >= 500) console.error('[server] 未处理异常:', err?.message || err);
  res.status(status).json({
    error: isJsonErr ? 'BAD_JSON' : (err?.code || 'INTERNAL'),
    message: isJsonErr ? '请求体不是合法 JSON' : (status >= 500 ? '服务暂时不可用' : (err?.message || '请求有误')),
  });
});

// 启动即初始化统一存储：建表 + 旧 db.json 一次性导入 + 清理过期公开测试访客（幂等；失败不阻塞启动）
try {
  initUsersStore();
  const pruned = cleanupExpiredDemoGuests(DEMO_GUEST_PREFIX);
  if (pruned > 0) console.log(`[store] 已清理过期公开测试访客: ${pruned} 个`);
  console.log(`[store] SQLite: ${DIVINE_DB}（账号 ${userCount()} 个）`);
} catch (e: any) {
  console.error('[store] 初始化失败:', e?.message || e);
}
// 定期清理过期公开测试访客（每小时一次，绝不影响正式会员）
setInterval(() => {
  try {
    const pruned = cleanupExpiredDemoGuests(DEMO_GUEST_PREFIX);
    if (pruned > 0) console.log(`[store] 定期清理过期公开测试访客: ${pruned} 个`);
  } catch { /* ignore */ }
}, 60 * 60 * 1000).unref();

const httpServer = app.listen(Number(PORT), HOST, () => {
  const addr = httpServer.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : Number(PORT);
  console.log(`
  🎴 观微后端服务已启动
  
  地址: http://${HOST}:${boundPort}
  健康检查: http://${HOST}:${boundPort}/api/health
  塔罗API: http://${HOST}:${boundPort}/api/tarot
  `);
});

// 优雅关闭（SIGTERM / SIGINT）：停止接收新连接 → 断开空闲连接 → SQLite WAL 落盘关闭 → 干净退出
let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] 收到 ${signal}，开始优雅关闭…`);
  const forceTimer = setTimeout(() => {
    try { closeDb(); } catch { /* ignore */ }
    process.exit(0);
  }, 5000);
  forceTimer.unref();
  httpServer.close(() => {
    try { closeDb(); } catch { /* ignore */ }
    console.log('[server] HTTP 与 SQLite 已安全关闭');
    process.exit(0);
  });
  httpServer.closeIdleConnections?.();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

export default app;