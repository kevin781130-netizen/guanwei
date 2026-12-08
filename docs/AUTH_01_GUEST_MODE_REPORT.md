# GUANWEI — KNIFE AUTH-01：開發訪客模式（Development Guest Mode）驗收報告

> 日期：2026-12-08（Asia/Taipei）  
> 工作分支：`feat/oracle-temple-final-convergence-20261208`  
> 基準 SHA：`573e65ce547b24d278e75b6da055b109a3a0b1e1`  
> 隔離測試資料目錄：`/tmp/guanwei-auth01-*`、`/tmp/guanwei-sec-20261208`、`/tmp/guanwei-guest-e2e-20261208`（未碰觸 `~/.guanwei/data`）

---

## 1. 實作摘要

保留原有完整會員系統與 `X-Guanwei-Token` / `scrypt` 鑑權中間件，新增安全隔離的本機開發訪客模式（`dev_guest`）：

1. **後端安全閘門**（[server/src/services/auth.ts](file:///Users/ilka/guanwei/server/src/services/auth.ts)）：
   - `DEV_GUEST_USERNAME = 'dev_guest'`（專屬隔離名号，絕不具 Admin 權限）。
   - `isDevAuthBypassEnabled()`：預設 `false`；**`NODE_ENV === 'production'` 時強制回傳 `false`**，即使誤設 `DEV_AUTH_BYPASS=true` 亦絕不可繞過。
   - `isLoopbackOrigin(req)`：嚴格檢查 `req.socket.remoteAddress` 與 `req.ip` 皆必須為 `127.0.0.1` 或 `::1`（拒絕 LAN、公網及偽造 `X-Forwarded-For`）。
   - `resolveTokenUser(req)`：若憑據屬於 `dev_guest`，必須同時滿足 `isDevAuthBypassEnabled() && isLoopbackOrigin(req)`；關閉開發模式或切換 production 後，舊 Guest Token 立即失效。
2. **後端訪客端點與隔離**（[server/src/routes/users.ts](file:///Users/ilka/guanwei/server/src/routes/users.ts)）：
   - 新增 `POST /api/users/dev-guest`：自動建立或恢復唯一 `dev_guest` 帳號、初始化完整預設主檔案（`1990-06-15 12:00 男`）、透過既有 `newToken()`（`crypto.randomBytes(32)`）簽發隨機憑據；重複進入／刷新沿用既有帳號與有效 Token，不重複建帳號、不覆蓋已修改檔案。
   - 正式 `/register` 與 `/login` 拒絕保留名號 `dev_guest`（`403 DEV_GUEST_RESERVED`）；`requireOwner` 對 `dev_guest` 強制複驗 bypass 與 loopback 閘門。
   - [server/.env.example](file:///Users/ilka/guanwei/server/.env.example) 註解記錄 `# DEV_AUTH_BYPASS=false`（無 `VITE_` 暴露、無硬編碼 Secret）。
3. **前端自動訪客引導**（[src/utils/userStore.ts](file:///Users/ilka/guanwei/src/utils/userStore.ts)、[src/App.tsx](file:///Users/ilka/guanwei/src/App.tsx)）：
   - `ensureDevGuestSession()` 在應用啟動時向 `POST /api/users/dev-guest` 取得訪客 Session 並自動初始化主檔案，直接進入首頁且刷新不退出。
   - 若已登入正式會員，絕不覆蓋正式會員 Session；若後端關閉 `DEV_AUTH_BYPASS`（回傳 `403`），自動清除前端殘留的 `dev_guest` Session。
4. **獨立清除工具**（[scripts/clear-dev-guest.mjs](file:///Users/ilka/guanwei/scripts/clear-dev-guest.mjs)）：
   - 僅刪除 SQLite 中 `username = 'dev_guest'` 的 `users`、`divinations`、`ritual_runs`（連帶 `ritual_stages`），絕不影響任何正式會員資料。

---

## 2. 本機開發操作指南

### 啟用開發訪客模式
在 `server/.env`（已 `.gitignore`，勿提交至 Git）加入：

```env
DEV_AUTH_BYPASS=true
```

或啟動後端時以環境變數帶入：

```bash
cd server && DEV_AUTH_BYPASS=true npm run dev
```

啟動前端：

```bash
npm run dev
```

開啟 `http://localhost:5173` 即自動以 `dev_guest` 進入首頁，可直接起占九術與開啟 Oracle Temple，無需註冊或登入。

### 停止與切回正常會員登入
1. 停止前後端程序（`Ctrl+C`）。
2. 將 `server/.env` 中的 `DEV_AUTH_BYPASS=true` 改為 `DEV_AUTH_BYPASS=false` 或刪除該行，重啟後端。
3. 重新開啟頁面後，舊 `dev_guest` Token 即失效且前端自動清除訪客會話，切回完整正式會員註冊／登入流程。

### Guest 資料位置與清除方式
- **資料位置**：與 SQLite 同庫（預設 `~/.guanwei/data/guanwei.db`，或 `GUANWEI_DATA_DIR` 指定目錄），以 `username = 'dev_guest'` 隔離。
- **僅清除 Guest 測試資料（不影響正式會員）**：

```bash
node scripts/clear-dev-guest.mjs
```

---

## 3. 驗收測試結果（PASS / FAIL / SKIP）

| 項目 | 涵蓋範圍 | PASS | FAIL | SKIP | 狀態 |
|---|---|---:|---:|---:|---|
| `tests/dev-guest-mode.test.ts` | 安全回歸 A–J、L（Bypass 開/關、`NODE_ENV=production` 強制禁止、LAN/公網/偽造 XFF 拒絕、非 Admin、跨會員隔離、不重複建帳、SQLite 持久化、無效 Token 拒絕、關閉後失效、清除腳本） | 6 | 0 | 0 | **PASS** |
| `tests/dev-guest-frontend.test.tsx` | 前端自動引導、跨刷新保留、關閉後清除、不覆蓋正式會員（K、L） | 2 | 0 | 0 | **PASS** |
| `tests/auth-online.test.ts` | 正式線上註冊／登入／主檔案保存 | 7 | 0 | 0 | **PASS** |
| `tests/auth-onboarding.test.tsx` | 新帳號首次建檔與未建檔阻擋 | 2 | 0 | 0 | **PASS** |
| `tests/auth-manage.test.tsx` | 檔案管理頁 | 4 | 0 | 0 | **PASS** |
| `tests/profile.test.ts` | 主檔案與示例檔案邏輯 | 6 | 0 | 0 | **PASS** |
| `tests/store-users.test.ts` | SQLite 併發註冊與匯入 | 5 | 0 | 0 | **PASS** |
| `tests/oracle-frontend.test.tsx` | Oracle Temple 與三位 NPC 前端路由／整合 | 13 | 0 | 0 | **PASS** |
| `tests/e2e-pages.test.tsx` | 路由與首頁繁簡整合 | 4 | 0 | 0 | **PASS** |
| `tests/api-security.test.ts` | API 安全與限流（隔離後端，預設 Bypass 關閉） | 29 | 0 | 0 | **PASS** |
| **定向測試小計（10 檔）** | — | **78** | **0** | **0** | **PASS** |
| **Playwright 實機瀏覽器 E2E（Guest 模式）** | 首次開啟自動取得 `dev_guest` → 刷新保留同 Token → 直入紫微／八字／大六壬／塔羅排盤 → Oracle Temple 建立儀式與典藏回看 → `/auth` 顯示檔案與歷史（0 `pageerror`） | 5 | 0 | 0 | **PASS** |
| `npm run check` (`tsc -b --noEmit`) | 前端與共享引擎型別檢查 | — | — | — | **PASS** |
| `npm run build` (`tsc -b && vite build`) | Root Production Build | — | — | — | **PASS** |
| `cd server && npm run build` (`tsc`) | Server Build | — | — | — | **PASS** |
| `node scripts/check-package.mjs` | npm 打包內容守衛（178 檔無資料/密鑰） | — | — | — | **PASS** |

註：本機無配置真實 AI Provider Key，AI Live 推論仍維持 **BLOCKED / NOT VERIFIED**，未以假資料冒充成功。
