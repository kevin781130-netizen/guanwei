# Guanwei — Full Stack Production Convergence Acceptance Report

- **日期**：2026-12-08
- **Repository**：`https://github.com/kevin781130-netizen/guanwei.git`
- **Git Branch**：`deploy/guanwei-dual-entry-preview-20261208`
- **基準遠端 SHA**：`779510c24290b708de8fb4da6d0b2c1dfc052a4e`
- **Node.js / npm**：`v24.14.1` / `11.11.0`

---

## 1. 總體驗收矩陣

| 項目 | 結果 | 驗證摘要 |
|---|---|---|
| Frontend Build | **PASS** | `npm run check` (`tsc -b --noEmit`) 與 `npm run build -- --base=/guanwei/` 皆 0 錯誤，產出 `dist/index.html`、`dist/assets/*.css`、`dist/assets/*.js`。 |
| Backend Bundle | **PASS** | `esbuild@^0.25.12` 已正式列入根目錄 `devDependencies`，`npm run build:server` 產出獨立單檔 `server/dist-bundle/server.mjs`（2,748.2 kB，`node:sqlite` external + `createRequire` 墊片），解決 `ERR_MODULE_NOT_FOUND`。 |
| Backend Runtime | **PASS** | `node server/dist-bundle/server.mjs` 在 `NODE_ENV=production` 直接啟動、載入 `.env`、`GUANWEI_DATA_DIR`、`SIGTERM`/`SIGINT` 優雅關閉（`wal_checkpoint(TRUNCATE)` + `db.close()`，exit code `0`）。 |
| API Integration | **PASS** | 新增統一 API 基址解析 `src/services/apiBase.ts`（優先讀取 `VITE_API_BASE_URL`，相容 `VITE_API_BASE`，預設 `/api`），消除 `src/utils/userStore.ts` 與 `src/services/api.ts` 硬編碼相對路徑，全站跨網域 CORS 白名單驗證通過。 |
| SQLite Persistence | **PASS** | `GUANWEI_DATA_DIR` 指向獨立持久化目錄、WAL 模式正常；實測 `SIGTERM` 重啟後正式會員檔案、九術排盤（`divinations`）與神諭儀式（`ritual_runs`/`ritual_stages`）完整保留。 |
| Demo Guest Security | **PASS** | 保留 `DEV_AUTH_BYPASS` 在 `NODE_ENV=production` 硬鎖（實測回 `403`）；另建正式環境安全 `POST /api/users/demo-guest`：每訪客獨立 `demo_guest_<16hex>` 身分、短效 Token（預設 24h，嚴格到期檢查）、獨立限流、定期自動清理過期訪客、與其他訪客及正式會員完全隔離（跨用戶讀取回 `401`/`403`/`404`）、禁止用於註冊/登入（`403`）。 |
| Member Authentication | **PASS** | 正式會員註冊、登入（scrypt + 30 天 Token 輪換）、個人檔案、示例檔案、歷史紀錄與資料隔離全數通過，且 Demo Guest 切入 `/auth` 可無縫切換至獨立正式會員空間。 |
| Oracle Temple | **PASS** | 實機驗證多流派排盤規劃、儀式建立（`/api/oracle/run`）、階段持久化、儀式歷史查詢（`/api/oracle/runs`）與跨帳號隔離。 |
| NPC Dialogue | **PASS** | 實機驗證 `/api/game/v1/oracle/runs/:id/dialogue` 路由、權限校驗、儀式完成態檢查，以及未配置 AI Key 時誠實回傳 `503 AI_UNCONFIGURED`（絕不使用 Mock 假裝成功）。 |
| SSE | **PASS** | 修正 `src/services/api.ts` 既有 `EventSource` 殘留請求，驗證 `/api/ai/interpret/stream` 跨網域 CORS 標頭與前端 SSE 串流接收管線（真實 AI Token 串流受限於無線上 AI Key，見下方 AI Live 項目）。 |
| Browser E2E | **PASS** | 真實 Chromium Playwright 完成全部 11 項跨網域（`http://127.0.0.1:4198/guanwei/` → `http://127.0.0.1:3198/api`）實機驗收：0 `pageerror`、0 CORS 錯誤、0 API 404。 |
| GitHub Pages | **BLOCKED** | `gh api repos/kevin781130-netizen/guanwei/pages` 回傳 `HTTP 404`（儲存庫尚未啟用 GitHub Pages，且遵守規範不執行 GitHub Actions）；靜態建置 `npm run build -- --base=/guanwei/` 已完成驗證。 |
| Render Backend | **BLOCKED** | 本機無 Render CLI / API 憑證，且 **Render Persistent Disk 需要付費方案**（詳見下方費用列明），依規範停止自動建立付費資源；`render.yaml` Blueprint 已完整就緒。 |
| AI Live Inference | **BLOCKED** | `AI LIVE ACCEPTANCE: BLOCKED / NOT VERIFIED` — 目前未提供正式部署環境可用之 AI API Key，不製造假測試結果，亦未開啟本地 RTX 5090 未受保護公開 Tunnel。 |

---

## 2. 關鍵工程變更清單

1. **P0 後端獨立 Bundle 與啟動修復**
   - `package.json` / `package-lock.json`：保留並正式登記 `esbuild@^0.25.12` 為 `devDependencies`，新增 `build:server`、`start:server`、`build:pages` 腳本。
   - `server/package.json`：將 `start` 指向 `node dist-bundle/server.mjs`、`build` 串接 `tsc && node ../scripts/build-server-bundle.mjs`，並保留既有 `start:tsc`（`node dist/server/src/index.js`）不覆蓋。
   - `server/src/index.ts`：強化 `.env` 多路徑探測（支援源碼與 `dist-bundle`）、精確 CORS 白名單（含 `X-Guanwei-Token` / `Retry-After` 標頭）、`/api/users/demo-guest` 專屬限流、過期訪客定期清理，以及既有 `SIGTERM`/`SIGINT` 優雅關閉。
   - `server/src/services/dataDir.ts`：`GUANWEI_DATA_DIR` 改用 `path.resolve(...)` 並相容 `dist-bundle` 相對路徑。

2. **P0 正式環境安全 Demo Guest（入口 A）與會員隔離（入口 B）**
   - `server/src/services/auth.ts`：保持 `DEV_AUTH_BYPASS` 生產硬鎖不動；新增 `DEMO_GUEST_PREFIX`、`isDemoGuestUsername`、`isDemoGuestEnabled`、短效 TTL 嚴格驗證。
   - `server/src/services/usersStore.ts`：新增 `cleanupExpiredDemoGuests`（事務內清理過期 `demo_guest_%` 的 `ritual_runs`、`divinations`、`users`，絕不觸碰正式會員）。
   - `server/src/routes/users.ts`：新增 `POST /api/users/demo-guest`，禁止 `demo_guest_*` 註冊或登入（`403`），強化 `requireOwner` 檢查。

3. **P0 前後端統一 API Client 與雙入口整合**
   - `src/services/apiBase.ts`：統一解析 `VITE_API_BASE_URL` / `VITE_API_BASE` / `/api`。
   - `src/services/api.ts`、`src/utils/userStore.ts`：全面改走 `API_BASE` / `apiUrl()`，新增 `ensureDemoGuestSession()`。
   - `src/pages/DemoPage.tsx`（入口 A）：保留原始 `開 始 體 驗` 按鈕與可編輯/驗證生辰表單，升級為直連真實後端（自動簽發/續用 `demo_guest_*`、`PUT /profile`、`POST /api/divine` 入 SQLite、支援直接進入 `/oracle`、`/history` 與即時 SSE AI 解讀）。
   - `src/pages/AuthPage.tsx`（入口 B）：Demo Guest 進入 `/auth` 時自動顯示正式會員註冊/登入表單並標示資料隔離。
   - `src/pages/HistoryPage.tsx`：同步讀取並顯示後端 SQLite 持久化紀錄（`/api/divine`）與神諭典藏入口。
   - `src/pages/HomePage.tsx`、`src/components/SiteNav.tsx`：清楚呈現「入口 A：公開測試版（免註冊）」與「入口 B：正式會員入馆」。

4. **P1 Render Blueprint 部署準備**
   - `render.yaml`：更新為 Node.js 正式部署設定（分支 `deploy/guanwei-dual-entry-preview-20261208`、`buildCommand: npm ci && npm run build:server`、`startCommand: npm run start:server`、`healthCheckPath: /api/health`、`GUANWEI_ALLOWED_ORIGINS`、`GUANWEI_DEMO_GUEST=true`、`GUANWEI_REQUIRE_TOKEN=1`）。

---

## 3. 測試與實機驗收統計

### A. 單元與整合測試（Vitest — 非 AI 實機 / 契約測試）
- **新增正式全端驗收測試**：`tests/demo-guest-production.test.ts` — **4 / 4 PASS**
- **全庫 Vitest 統計**（`npm test` + 針對重跑驗證）：
  - **81 test files passed，3 skipped，0 failed**
  - **535 tests passed，8 skipped，0 failed**
- 關鍵安全與持久化套件驗證：
  - `tests/demo-guest-production.test.ts` (4/4 PASS)
  - `tests/dev-guest-mode.test.ts` (PASS — 驗證 `DEV_AUTH_BYPASS` 生產硬鎖)
  - `tests/api-security.test.ts` (29/29 PASS)
  - `tests/api-users.test.ts` (6/6 PASS)
  - `tests/token-expiry-policy.test.ts` (4/4 PASS)
  - `tests/db-backup.test.ts` (PASS)
  - `tests/oracle-frontend.test.tsx` (PASS)
  - `tests/e2e-pages.test.tsx` (PASS)
  - `tests/locale-switch.test.tsx` (PASS)
  - `tests/store-users.test.ts` (5/5 PASS)

### B. 真實瀏覽器 Playwright E2E（Chromium，跨網域實機）
- **測試架構**：前端 `vite build --base=/guanwei/`（`VITE_API_BASE_URL=http://127.0.0.1:3198`）託管於 `http://127.0.0.1:4198/guanwei/`；後端正式 Bundle `node server/dist-bundle/server.mjs`（`NODE_ENV=production`、`GUANWEI_ALLOWED_ORIGINS=http://127.0.0.1:4198`）運行於 `http://127.0.0.1:3198`。
- **11 項驗收步驟全數 PASS**：
  1. 開啟公開測試入口（`#/demo`）— 無需註冊、自動建立隔離 `demo_guest_*` 會話。
  2. 完成出生資料輸入（`1991/9/12`、`15` 時、`男`）。
  3. 執行九術排盤（四柱八字）— 呼叫真實 `POST /api/divine`。
  4. 檢視排盤結果並確認寫入 SQLite（實測 `divineId: d_1796725122070_79f7ce0d-cec8-4dc5-9f86-ee2ca2e6db80`）。
  5. 前往 Oracle Temple（`#/oracle`）建立多流派儀式（實測 `ritualId: r_1638c74d-1480-44d2-bcfd-c0d2f1e0d589`）。
  6. 測試 NPC 對話互動（後端正確校驗並於無 AI Key 時誠實回傳 `503 AI_UNCONFIGURED`）。
  7. 驗證歷史紀錄（`#/history` 顯示 SQLite 持久化排盤編號）。
  8. 刷新頁面（`page.reload()`）。
  9. 驗證重整後登入態與 SQLite 歷史資料持續存在。
  10. 開啟正式會員入口（`#/auth`）並註冊新正式會員。
  11. 驗證會員登入成功，且正式會員歷史紀錄中**完全看不到** Demo Guest 的資料（隔離驗證通過）。
- **瀏覽器健康統計**：`pageErrors: 0`、`corsErrors: 0`、`api404s: 0`。

### C. AI 真實推論驗收（與 Mock/契約測試分開報告）
- **狀態**：`AI LIVE ACCEPTANCE: BLOCKED / NOT VERIFIED`
- **原因**：目前環境未設定正式可用的雲端 AI Provider API Key（DeepSeek / Gemini / Groq / Qwen / Custom）。所有 AI Provider 接線、超時、重試、Token 預算與 SSE 管線代碼皆保留完整，待人工於 Render 填入 API Key 後即可實測。

---

## 4. 部署網址與待辦清單

### 目標正式網址（待完成外部託管啟用後生效）
- **入口 A（公開測試版）**：`https://kevin781130-netizen.github.io/guanwei/#/demo`（目前 **BLOCKED**：GitHub Pages 尚未於 Repo Settings 啟用）
- **入口 B（正式會員版）**：`https://kevin781130-netizen.github.io/guanwei/#/auth`（目前 **BLOCKED**：同上）
- **Backend API 網址**：`https://<your-render-service>.onrender.com/api`（目前 **BLOCKED**：待連接 Render 帳號與確認磁碟方案）
- **Health Check 網址**：`https://<your-render-service>.onrender.com/api/health`（目前 **BLOCKED**：同上）

### 付費資源費用列明（未擅自建立）
- **Render Web Service（支援 Persistent Disk 的最低方案）**：Starter Plan **$7 / 月**
- **Render Persistent Disk（SQLite 持久化）**：1 GB 約 **$0.25 / 月**（掛載路徑 `/var/data/guanwei`）
- *註：Render Free Plan 不支援 Persistent Disk，容器重啟會清空本機磁碟，故正式 SQLite 持久化必須確認上述付費預算後方可建立。*

### 需要人工設定的環境變數

**Render 後端環境變數：**
- `NODE_ENV=production`
- `HOST=0.0.0.0`
- `GUANWEI_DATA_DIR=/var/data/guanwei`（掛載 Persistent Disk 路徑）
- `GUANWEI_ALLOWED_ORIGINS=https://kevin781130-netizen.github.io`
- `GUANWEI_DEMO_GUEST=true`
- `GUANWEI_REQUIRE_TOKEN=1`
- `LLM_PROVIDER`（`deepseek` / `gemini` / `groq` / `qwen` / `custom`）
- 對應金鑰：`LLM_DEEPSEEK_KEY` / `LLM_GEMINI_KEY` / `LLM_GROQ_KEY` / `LLM_QWEN_KEY`（或 `LLM_CUSTOM_URL` + `LLM_CUSTOM_KEY` + `LLM_CUSTOM_MODEL`）

**前端靜態發布建置環境變數：**
- `VITE_API_BASE_URL=https://<your-render-service>.onrender.com`
- 建置指令：`VITE_API_BASE_URL=https://<your-render-service>.onrender.com npm run build -- --base=/guanwei/`（不使用 GitHub Actions，發布至 GitHub Pages 指定靜態分支或目錄）

---

## 5. Production Ready 判定

- **程式碼、安全隔離、SQLite 持久化、獨立 Bundle 與本機跨網域全端 E2E**：**READY (PASS)**
- **線上正式託管（GitHub Pages + Render Persistent Disk）與真實 AI 推論**：**NOT YET LIVE (BLOCKED)** — 待人工啟用 GitHub Pages、授權 Render 帳號與付費磁碟預算、並配置正式 AI API Key 後，即可完成最終上線驗收。
