// 统一后端 API 基址解析：
// 优先使用 VITE_API_BASE_URL（正式跨网域部署，如 https://guanwei-api.onrender.com），
// 其次兼容旧变量 VITE_API_BASE，未配置时默认同源 /api。
export function resolveApiBase(
  rawUrl?: string,
  legacyBase?: string,
): string {
  const chosen = (rawUrl || legacyBase || '').trim();
  if (!chosen) return '/api';
  const stripped = chosen.replace(/\/+$/, '');
  if (/^https?:\/\//i.test(stripped)) {
    return stripped.endsWith('/api') ? stripped : `${stripped}/api`;
  }
  return stripped.startsWith('/') ? stripped : `/${stripped}`;
}

export const API_BASE = resolveApiBase(
  import.meta.env.VITE_API_BASE_URL as string | undefined,
  import.meta.env.VITE_API_BASE as string | undefined,
);

export function apiUrl(path: string): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${clean}`;
}
