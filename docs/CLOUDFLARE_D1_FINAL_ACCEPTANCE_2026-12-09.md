# Guanwei Cloudflare D1 Final Engineering Acceptance Report (2026-12-09)

## 1. 驗收結論與狀態標記

- **本機工程驗收狀態**：`LOCAL_WORKER_ACCEPTANCE_PASS_PENDING_CLOUDFLARE_HOSTED_ACCEPTANCE`
- **正式上線狀態**：**NOT Production Release Ready**（存在 Cloudflare Free Plan CPU Gate 與 Hosted 實測等正式部署阻塞項，詳見第 14 節）
- **Repository**：`https://github.com/kevin781130-netizen/guanwei.git`
- **目標分支**：`feat/guanwei-cloudflare-d1-20261208`（未修改 `main` 或其他分支，未觸發 GitHub Actions）
- **起點基準 HEAD**：`3397f422cb673aabbebfaca2692d5b6e3feb727b`（本機與遠端一致，工作目錄乾淨）
- **執行環境**：Windows 11、Node.js `24.20.0`、npm `11.19.0`、Wrangler `4.171.1`（固定版本）
- **保護條件遵守確認**：零付費 API 呼叫、零付費資源建立、零正式 Cloudflare 部署、零遠端 D1 操作（未使用 `--remote`）、保留 `[limits] cpu_ms = 10` 與 `scrypt` 密碼強度、保留既有 Node / SQLite / Electron / 九術引擎功能。

---

## 2. 修復清單與變更檔案

| 類型 | 檔案 | 說明 |
|---|---|---|
| 安全依賴修補 | `package-lock.json` | 執行非破壞性 `npm audit fix`（未使用 `--force`，未改動 `package.json` 版本範圍），安全修復 18 項已知漏洞（含 1 critical `cross-spawn`、6 high `react-router` / `undici` / `brace-expansion` / `browserslist` / `js-yaml`、11 moderate） |
| 驗收交付報告 | `docs/CLOUDFLARE_D1_FINAL_ACCEPTANCE_2026-12-09.md` | 本份完整工程收斂與真實驗收紀錄 |

> 本次驗收未發現需要修改 Worker / D1 / 九術 / Oracle / 前端原始碼的阻斷性功能缺陷。

---

## 3. Wrangler 工具鏈與依賴安全審計

### 3.1 Wrangler 版本鎖定
- 執行 `npm exec --yes --package=wrangler@4.171.1 -- wrangler --version` → **PASS**，確認版本 `4.171.1` 可正常運作於本機 dry-run bundle、D1 migration 與 local `workerd`。

### 3.2 依賴安全審計（修復前後對照）
- **修復前（`npm audit`）**：20 vulnerabilities（13 moderate, 6 high, 1 critical）。
  - 正式 Runtime 依賴受影響：
    - `react-router@7.18.1` / `react-router-dom@7.18.1`（High，雖宣告於 `devDependencies` 但會打包進前端 SPA Runtime）
    - `i18next@23.16.8` via `iztro@2.6.0`（Moderate，紫微斗數核心套件傳遞依賴，上游無可用修復）
  - 開發 / 測試工具依賴受影響：
    - `cross-spawn@7.0.6` via `eslint`（Critical，Windows 批次檔命令注入）
    - `undici@8.10.0` via `jsdom`（High）
    - `brace-expansion` / `browserslist` / `js-yaml`（High）
    - `@vitest/mocker` / `minimatch` / `postcss-selector-parser` / `baseline-browser-mapping`（Moderate）
- **修復措施**：執行 `npm audit fix`（無 `--force`，共更新 39 個相容 patch/minor lockfile 項目）：
  - `cross-spawn` `7.0.6 -> 7.1.2`（Critical 已修復）
  - `react-router` / `react-router-dom` `7.18.1 -> 7.18.7`（Frontend Runtime High 已修復）
  - `undici` `8.10.0 -> 8.14.1`、`js-yaml` `4.3.0 -> 4.3.3`、`browserslist` `4.28.5 -> 4.29.6`、`brace-expansion` `1.1.15 -> 1.1.22` & `5.0.7 -> 5.1.4`、`vitest` `4.1.10 -> 4.1.12`、`typescript-eslint` `8.63.0 -> 8.75.0`
- **修復後（`npm audit` 與 `npm audit --omit=dev`）**：**0 critical、0 high、2 moderate**（皆來自 `iztro@2.6.0 -> i18next < 26.3.4`，`No fix available`）。
- **剩餘漏洞評估**：`i18next` GHSA-6jcc-5g8w-32mx（`deepExtend` 原型鏈遞迴 DoS）僅存在於 `iztro` 內部靜態語系資源載入，不接受外部使用者傳入的未受控物件結構至 `i18next`；因上游無安全版本，列為已記錄風險（若上游 `iztro` 更新 `i18next >= 26.3.4` 應立即跟進）。
- **esbuild 執行檔檢查**：
  - `esbuild@0.25.12`（root）：`esbuild.transform('const x: number = 1;', { loader: 'ts' })` → **PASS**（透過 optional dependency `@esbuild/win32-x64` 就緒，無需額外執行 postinstall 腳本）。
  - `esbuild@0.28.2`（`tsx` nested）：`esbuild.transform('const y: number = 2;', { loader: 'ts' })` → **PASS**。

---

## 4. TypeScript、Production Build 與 Worker Dry-Run Bundle

| 檢查項目 | 指令 | 結果 | 關鍵數據 / 備註 |
|---|---|---|---|
| 根目錄 TypeScript Check | `npm run check` (`tsc -b --noEmit`) | **PASS** | 僅涵蓋 `src`、`shared`（0 errors） |
| Server / Worker / Persistence TypeScript Check | `npx tsc -p server/tsconfig.json --noEmit` | **PASS** | 涵蓋 `server/src/**/*`（含 `worker/`、`services/persistence/`）與 `shared/**/*`（0 errors） |
| 前端 Production Build | `npm run build` | **PASS** | `dist/assets/index-*.js`: `2,249.32 kB` (gzip `898.95 kB`)；`index-*.css`: `60.46 kB` (gzip `12.84 kB`) |
| 既有 Node Server Bundle | `npm run build:server` | **PASS** | `server/dist-bundle/server.mjs`: `2741.6 kB` |
| Worker Dry-Run Bundle | `wrangler deploy --dry-run --outdir <isolated> --config wrangler.local.acceptance.example.toml` | **PASS** | **Total Upload: `1588.24 KiB` / gzip: `395.76 KiB`** |

- **Cloudflare Workers Free Plan Bundle 限制對照**：Free Plan 壓縮後上限為 `3 MiB (3072 KiB)`，目前 gzip 僅 `395.76 KiB`（約佔 12.9%），符合限制。
- **Bundle Warnings**：僅 1 條防禦性匯入警告：`shared/core/engine/astrology.ts:8:36`（`Import "default" will always be undefined` on `astronomy-engine`，程式已有 `?? astroNS` fallback）。
- **Node API 相容性與啟動**：啟用 `nodejs_compat` + `nodejs_compat_populate_process_env`，無 ImportError、TypeError、模組缺失或不支援的原生模組。
- **Bindings 驗證**：`DB`、`API_LIMIT (120/60s)`、`AUTH_LIMIT (10/60s)`、`AI_LIMIT (15/60s)`、`NODE_ENV`、`GUANWEI_DEMO_GUEST`、`GUANWEI_ENABLE_AI`、`GUANWEI_ALLOWED_ORIGINS` 全部正確綁定。

---

## 5. 本機真實 D1 Migration 驗收

使用隔離的本機 D1 Persist Directory（位於對話專屬 scratch 目錄，不修改 repo 工作樹）：

- `wrangler d1 migrations apply guanwei-d1-local-acceptance --local --config wrangler.local.acceptance.example.toml --persist-to <isolated>`：**PASS**
  - `0001_initial_schema.sql`：11 commands executed ✅
  - `0002_ritual_revision.sql`：2 commands executed ✅
- `wrangler d1 migrations list ...`：**PASS**（`No migrations to apply!`）
- **Schema 與約束實測（透過 `wrangler d1 execute --local` 直接對本機真實 D1 執行）**：
  - 六張核心資料表齊全：`users`, `divinations`, `ai_fail_logs`, `ritual_runs`, `ritual_stages`, `meta`
  - Migration Ledger `d1_migrations` 完整登錄 `0001_initial_schema.sql` (id=1) 與 `0002_ritual_revision.sql` (id=2)
  - `PRAGMA foreign_keys` 返回 `1`；插入不存在使用者的 `ritual_runs` 觸發 `SQLITE_CONSTRAINT_FOREIGNKEY`（exit 1）→ **PASS**
  - 重複插入相同 `(username, request_id)` 觸發 `SQLITE_CONSTRAINT_UNIQUE`（exit 1）→ **PASS**
  - `ritual_runs.revision` 欄位存在（DEFAULT 0），Revision CAS 條件更新第一次成功推進至 `1`、第二次舊 revision 條件為 no-op → **PASS**
  - 重複執行 `migrations apply` 驗證既有資料（`meta` 測試鍵）完整保留、無資料破壞 → **PASS**
  - Transaction Batch 原子性於真實 Worker 運作及 `scripts/test-persistence-adapters.mjs`、`scripts/test-d1-03-repositories.mjs`、`tests/d1-ritual-repository.test.ts` 全部驗證通過 → **PASS**

---

## 6. 真實 Worker Runtime 驗收（`127.0.0.1:8791`）

### 6.1 官方 Smoke Script（`node scripts/d1-worker-http-smoke.mjs`）
- **結果**：**17 PASS / 0 FAIL**（Health、CORS allowlist & 403 rejection、Member register/scrypt login/token rotation/stale token 401、Demo guest isolation、9 術基礎排盤、Oracle plan-only、Oracle run & history、AI unconfigured 503、Deterministic Tarot SSE stream `343,926 bytes`）。

### 6.2 補充實測（涵蓋第 7 節全部缺項）
- **會員註冊 + D1 `scrypt` 格式查驗**：**PASS**（註冊耗時 `40.01–68.99 ms`，直接查 D1 確認 `pass_hash` 符合 `/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/`）
- **舊會員密碼升級（djb2 → scrypt）**：**PASS**（於真實 D1 寫入舊格式 `h2272168d`，透過真實 Worker `/api/users/login` 登入成功，耗時 `39.75 ms`，查 D1 確認自動原子升級為 `scrypt$...`，二次登入 `38.76 ms` 成功）
- **過期 Token 拒絕**：**PASS**（於 D1 將 `token_expires` 設為過去時間，Worker 回傳 HTTP `401 AUTH_REQUIRED`）
- **Profile / Samples / Records CRUD + 持久化**：**PASS**（白名單欄位 `birthDate`/`birthTime`/`birthHourIndex`/`gender`/`location` 更新、Sample 新增與刪除、Records 寫入與讀回皆 200）
- **跨會員越權防護**：**PASS**（Member B 存取 Member A 的 `profile`、`records`、`samples` 皆回 `401`；存取 Member A 的 `divine/:id` 與 `oracle/runs/:id` 皆回 `404`）
- **Rate Limiting（`AUTH_LIMIT`）**：**PASS**（同 IP 連續登入請求，前 10 次回 `401`，第 11 次觸發 HTTP `429 RATE_LIMITED`）

---

## 7. 九術逐項實測（真實 Worker HTTP API + 真實 D1 讀回）

| # | 術數 (`artId`) | HTTP Status | 排盤結果 | D1 寫入 | D1 讀回與一致性 | 跨會員防護 | 寫入耗時 (ms) | 讀回耗時 (ms) | CPU 超限 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 八字 (`bazi`) | 200 | 完整 (`yearGZ`, `dayGan`, `wxCount`, `shishen`...) | PASS | PASS (深度一致) | 404 | 15.62 | 6.61 | 無 |
| 2 | 紫微斗數 (`ziwei`) | 200 | 完整 (`ming`, `shen`, `palaces`, `zwStars`...) | PASS | PASS (深度一致) | 404 | 8.72 | 7.43 | 無 |
| 3 | 西洋占星 (`astrology`) | 200 | 完整 (`planets`, `asc`, `mc`, `aspects`...) | PASS | PASS (深度一致) | 404 | 11.89 | 7.38 | 無 |
| 4 | 奇門遁甲 (`qimen`) | 200 | 完整 (`yin`, `ju`, `jqName`, `xunShou`...) | PASS | PASS (深度一致) | 404 | 10.77 | 7.61 | 無 |
| 5 | 梅花易數 (`meihua`) | 200 | 完整 (`benGua`, `bianGua`, `huGua`, `tiGua`...) | PASS | PASS (深度一致) | 404 | 9.28 | 9.18 | 無 |
| 6 | 六爻 (`liuyao`) | 200 | 完整 (`yao`, `benGua`, `bianGua`, `najia`...) | PASS | PASS (深度一致) | 404 | 10.49 | 7.90 | 無 |
| 7 | 大六壬 (`liuren`) | 200 | 完整 (`dayGZ`, `jiang`, `tianpan`, `ke1`...) | PASS | PASS (深度一致) | 404 | 11.59 | 8.27 | 無 |
| 8 | 小六壬 (`xiaoliuren`) | 200 | 完整 (`a`, `b`, `c`, `name`, `gong`, `detail`) | PASS | PASS (深度一致) | 404 | 11.72 | 8.35 | 無 |
| 9 | 塔羅 (`tarot`) | 200 | 完整 (`spread`, `cards`) | PASS | PASS (深度一致) | 404 | 8.74 | 7.47 | 無 |

- **歷史紀錄分頁 (`GET /api/divine?page=1&pageSize=20`)**：**PASS**（`total: 9`, 全部 9 筆新建 `divineId` 皆可檢索）。

---

## 8. Oracle Temple 完整驗收（真實 Worker + 真實 D1）

| 測試項目 | 結果 | 實測證據 |
|---|---|---|
| Plan Only (`POST /api/oracle/plan`) | **PASS** | `mode: "plan-only"`, `chartCalculation: false`, `persistence: false`；D1 `ritual_runs` 筆數未增加（耗時 `6.75 ms`） |
| 單術 (`maxStages=1`) | **PASS** | 完成 1 術 (`liuyao`)，耗時 `24.60 ms` |
| 雙術 (`maxStages=2`) | **PASS** | 完成 2 術 (`liuyao`, `meihua`)，耗時 `24.61 ms` |
| 三術 + Adaptive Stage (`maxStages=3`) | **PASS** | 觸發規則引擎 `adaptiveDecision: { action: "append", signals: ["LIUYAO_MULTIPLE_CHANGING_LINES"], artId: "qimen", source: "rules" }`，完成 3 術，耗時 `31.93 ms` |
| 重複 `requestId` + 並發認領 + 參數衝突 | **PASS** | 3 路並發相同 `requestId` 皆回傳同一 `ritualId` 且 D1 僅 1 筆紀錄；重放相同參數回傳完全一致 stages（無重複抽牌）；修改問題重放回 `409 RITUAL_REQUEST_CONFLICT` |
| History & Detail & 跨會員隔離 | **PASS** | `GET /api/oracle/runs` 回傳歷史列表；Member B 存取 Member A 的 ritual 回 `404` |
| Recover + Revision CAS | **PASS** | 將 stage 置為卡住的 `running` 後，`blocked: true` 並產生 SHA-256 `recovery.revision`；錯誤 revision 被拒 (`409`)；正確 revision 安全關閉中斷 stage 為 `failed` / `CHART_INTERRUPTED_UNKNOWN`（不自動重抽） |
| Resume | **PASS** | 將未完成 stage 置為 `pending` 後，`canResume: true`；`POST /resume` 完成執行並轉為 `completed` |
| 過期 Claim Token 與交易回滾 | **PASS** | 由 `tests/d1-ritual-repository.test.ts` (4/4 PASS) 與 `scripts/test-d1-03-repositories.mjs` (5/5 PASS) 驗證：過期 claim token 更新被拒、CAS 失敗與批次錯誤皆完整回滾 |
| 三位 NPC API 權限與統合神諭狀態機 | **PASS** | `ritual-guide` 與 `school-interpreter` 通過階段檢查後於 AI 未配置時回 `503 AI_UNCONFIGURED`；`synthesis-oracle` 於統合神諭未完成前被狀態機攔截回 `409 RITUAL_SYNTHESIS_NOT_READY`；`/interpret` 回 `503 AI_UNCONFIGURED`；跨會員呼叫 NPC 回 `404` |

---

## 9. AI 與 SSE 驗收（區分受控測試 Provider 與真實 AI 推論）

> **明確標示**：
> - **受控測試 Provider（本機臨時 OpenAI-compatible HTTP Stub，零付費 API）**：**9 PASS / 0 FAIL**
> - **真實 AI Provider 推論（Gemini / Groq / DeepSeek / Qwen / RTX 5090 LM Studio）**：**NOT RUN**（本次未授權付費 API，且無本機實體 LLM 服務上線）

### 9.1 受控測試 Provider 實測項目（於臨時獨立 Worker `127.0.0.1:8792` 執行）
1. **五家 Provider 保留 (`GET /api/ai/providers`)**：**PASS**（`['gemini', 'groq', 'deepseek', 'qwen', 'custom']` 完整保留，支援 OpenAI 相容自訂端點，未寫死模型、URL 或 Key，完整保留未來接入 RTX 5090 LM Studio / Qwen 能力）。
2. **Step 1 → Step 2 JSON Report (`POST /api/ai/interpret`)**：**PASS**（`step1Calls` 與 `step2Calls` 依序觸發，品質達標寫入 D1 `status='ai_done'`, `reportQuality='ok'`）。
3. **Step 1 → Step 2 SSE Stream (`POST /api/ai/interpret/stream`)**：**PASS**（`text/event-stream`，依序送出 `start`、`char`、`done`，`finish_reason='stop'`，`truncated: false`，`quality: 'ok'` 入庫）。
4. **截斷輸出 (`finish_reason='length'`)**：**PASS**（標記 `truncated: true`, `quality: 'poor'`，拒絕寫入正式報告，D1 狀態轉為 `ai_poor` 並記錄失敗）。
5. **報告品質 Gate（不合規 JSON 拒絕入庫）**：**PASS**（非串流回 `502 AI_REPORT_INVALID`，串流回 `quality: 'poor'`，兩者皆拒絕入庫並標記 `ai_poor`）。
6. **六親事實校驗（`verifyRelatives` + `fixFamilyRelatives`）**：**PASS**（紫微命盤刻意寫錯「父母宫在未宫」，自動觸發 `fixRelativesCalls: 1`，修正為正確宮位後入庫；另 `tests/relatives-check.test.ts` 8/8 PASS）。
7. **Client Abort**：**PASS**（客戶端中斷 SSE 讀取後，上游受控測試伺服器實際觀測到連線關閉 `upstreamObservedClose: true`，D1 未殘留不完整報告）。
8. **Upstream Failure (502) 與 Upstream 中途中斷**：**PASS**（重試保護後透過 SSE 送出 `type: "error", code: "AI_HTTP_502"`；中途中斷安全收尾且不入庫；Timeout 保護亦由 `tests/ritual-provider-budget.test.ts` 10/10 PASS 驗證）。
9. **並發串流隔離**：**PASS**（兩路並發 SSE 串流 `[STREAM_A]` 與 `[STREAM_B]` 互不串音）。
10. **Provider 未配置 503**：**PASS**（於主 Worker `127.0.0.1:8791` 驗證 `503 AI_UNCONFIGURED`）。

---

## 10. 免費方案 CPU Gate 評估（10 ms 上限）

- **配置保留**：`wrangler.local.acceptance.example.toml` 保留 `[limits] cpu_ms = 10`；密碼雜湊保留 `node:crypto.scrypt`（N=16384, r=8, p=1, keylen=64），未降低密碼安全強度。
- **本機 workerd 實測耗時（Wall Time）**：
  - `scrypt` 會員註冊：`40.01–68.99 ms`
  - `scrypt` 會員登入：`38.12–41.08 ms`
  - 舊密碼升級（djb2 → scrypt）：`39.75 ms`
  - 九術排盤（含 D1 寫入）：`8.72–15.62 ms`
  - Oracle 單/雙/三術（含多次 D1 batch）：`24.60–31.93 ms`
  - AI JSON / SSE 處理（受控測試）：`26.53–56.08 ms`
- **CPU Gate 判定**：**BLOCKED / NOT VERIFIED FOR CLOUDFLARE FREE PLAN**
  - 本機 `workerd` 在執行 `40–69 ms` 的 `scrypt` 請求時並未觸發 `Exceeded CPU Limit` 中斷，**無法確認本機 workerd 強制執行生產環境的 `cpu_ms = 10` 硬限制**，因此**不得宣告 Cloudflare Free CPU Gate 通過**。
  - 在正式 Cloudflare Workers Free Plan（每請求 10 ms CPU 硬上限）下，`scrypt(N=16384, r=8, p=1)` 極高機率觸發 Error 1102 (`Exceeded CPU Limit`)。
- **不降低安全強度、最小改動的可行替代方案（供後續決策，本次未擅自更動）**：
  1. **原生 Web Crypto PBKDF2 評估**：於 Cloudflare Hosted Free Plan 實測 `crypto.subtle.deriveBits('PBKDF2', SHA-256, 100000+ iterations)` 的實際計量 CPU 時間（BoringSSL 原生實作通常比 JS/Node polyfill 快，但仍須以 Hosted 實測為準並符合 OWASP 最低安全強度）。
  2. **外部 Auth 委派**：保留現有 D1 業務 Worker 於 Free Plan，僅將 `scrypt` / `Argon2id` 密碼驗證委派給外部 Auth Service（或既有 Node 後端 Auth 端點），Worker 僅做高速 HMAC/JWT 或 Token 查表。
  3. **人工評估 Paid Plan**：若業務要求 Worker 內建原生 `scrypt`，可由專案負責人評估升級 Cloudflare Workers Paid Plan（CPU 上限最高可設至 30s / 300s），本次嚴格遵守規範不擅自升級。

---

## 11. D1 跨重啟持久化驗收

1. 正常停止主 Worker（port `8791`）。
2. 使用相同 Persist Directory 重啟主 Worker（port `8791`）。
3. 執行 `GUANWEI_SMOKE_RESUME=1 node scripts/d1-worker-http-smoke.mjs` → **1 PASS / 0 FAIL**（`existing member token remained valid after Worker restart`）。
4. 直接查詢重啟後本機 D1：`users=15`, `divinations=36`, `ritual_runs=16`, `ritual_stages=30`，確認資料完整持久化於磁碟而非僅存記憶體。

---

## 12. 前端雙入口瀏覽器驗收（Chromium / Playwright + Production Build + 真實 Worker）

使用獨立建置的 Production Build（注入 `VITE_API_BASE_URL=http://127.0.0.1:8794`）與真實本機 Worker + D1，以真實 Headless Chrome 執行 **8 項端到端驗收 → 8 PASS / 0 FAIL**：

| 驗收項目 | 結果 | 實測證據 |
|---|---|---|
| 入口 A：免登入測試版自動簽發訪客 + CORS + API Base | **PASS** | `POST /api/users/demo-guest` 200，`Access-Control-Allow-Origin: http://127.0.0.1:4173`，簽發 `demo_guest_3879199e9b41eb75` |
| 入口 A：獨立訪客身分隔離 | **PASS** | 第二個獨立 BrowserContext 取得不同身分 `demo_guest_ff3de682719ea439` |
| 入口 A：九術排盤入庫 + AI 未配置提示 + 重整 Session 恢復 | **PASS** | 點擊「開 始 體 驗」呼叫 `POST /api/divine` 200 寫入 D1；點擊 AI 解讀收到預期 503 並友善提示；`page.reload()` 後成功續用同一訪客身分 `demo_guest_3879199e9b41eb75` |
| 入口 B：正式會員註冊 (`/#/auth`) | **PASS** | 填寫表單送出 `POST /api/users/register` 200，進入會員檔案頁 |
| 入口 B：九術模組 UI (`/#/art/tarot`) + 決定性 SSE | **PASS** | 塔羅頁正常渲染，瀏覽器端跨來源呼叫 `/api/tarot/interpret/stream` 200 (`text/event-stream`, `294,467 bytes`, 含 `data: [DONE]`) |
| 入口 B：Oracle Temple 完整流程 + 三位 NPC + 重整恢復 | **PASS** | 送出 `POST /api/oracle/run` 200，自動跳轉詳情頁並優雅處理 AI 未配置 503；NPC 區塊正常顯示；`page.reload()` 後儀式內容完整恢復 |
| 入口 B：歷史紀錄 (`/#/oracle/history` & `/#/history`) | **PASS** | 儀式典藏正確列出方才建立的儀式問題，歷史頁正常渲染 |
| 零非預期錯誤檢查 | **PASS** | `pageErrors: 0`、`unexpectedHttpErrors (404/500): 0`（僅 2 筆預期中的 `503 AI_UNCONFIGURED`） |

---

## 13. 定向回歸測試結果總表

| 測試腳本 / 套件 | 結果 | 統計 | 備註 |
|---|---|---|---|
| `scripts/test-persistence-adapters.mjs` | **PASS** | 4 PASS / 0 FAIL | SQLite & D1 adapter contract |
| `scripts/test-d1-03-repositories.mjs` | **PASS** | 5 PASS / 0 FAIL | Concurrency, cascade cleanup, rollback |
| `tests/d1-ritual-repository.test.ts` | **PASS** | 4 PASS / 0 FAIL | D1 ritual CAS, stale claim, recovery |
| `tests/d1-worker-http.test.ts` | **PASS** | 7 PASS / 0 FAIL | Worker HTTP, auth upgrade, AI SSE & abort |
| `tests/ai-report.test.ts` | **PASS** | 2 PASS / 0 FAIL | Report parser & quality gate |
| `tests/chart-calc.test.ts` | **PASS** | 5 PASS / 0 FAIL | Chart calculation contracts |
| `tests/ritual-provider-budget.test.ts` | **PASS** | 10 PASS / 0 FAIL | Budget, timeout, no hidden retries |
| `tests/ritual-store.test.ts` | **PASS** | 22 PASS / 0 FAIL | 既有 Node SQLite ritual store 回歸 |
| `tests/relatives-check.test.ts` | **PASS** | 8 PASS / 0 FAIL | 六親事實校驗 |
| `tests/demo-guest-production.test.ts` | **PARTIAL FAIL (Windows 平台差異)** | 3 PASS / 1 FAIL | 前 3 項（`resolveApiBase`, `DEV_AUTH_BYPASS` 硬鎖與 CORS, Demo Guest + 九術 + Oracle + 隔離）皆 PASS；第 4 項因 Windows Node `child.kill('SIGTERM')` 直接終止行程回傳 `exitCode=null` 而非 POSIX `0` 導致失敗（未放寬斷言，如實記錄） |
| 既有桌面測試（`desktop-d01-backend.test.ts`, `desktop-runtime-and-models.test.ts`, `db-backup.test.ts`, `token-expiry-policy.test.ts`） | **ENVIRONMENT LIMITED** | 8 PASS / 3 FAIL / 7 SKIPPED | 於 Windows sandbox 內因 POSIX 路徑分隔符、無 `.cmd` 的 `spawn npx` 與 sandbox loopback 限制未全過，與 D1 改動無關 |

---

## 14. 總結矩陣（PASS / FAIL / SKIPPED / NOT RUN）與正式部署阻塞

### 14.1 狀態總覽
- **PASS**：Git 基準核對、Wrangler `4.171.1`、非破壞性依賴安全修復（0 critical / 0 high）、esbuild 雙版本執行檔、Root & Server TypeScript、Production Build、Worker Dry-Run Bundle (`395.76 KiB` gzip)、本機真實 D1 Migration 與約束、真實 Worker Runtime (17/17 + 6/6)、九術逐項 (9/9)、Oracle Temple 完整流程、受控測試 Provider AI/SSE (9/9)、D1 重啟持久化、前端雙入口 Chromium/Playwright 驗收 (8/8)、核心 D1/AI/Chart/Ritual 回歸套件 (67/67)。
- **FAIL（已知平台差異，非 D1 缺陷）**：`tests/demo-guest-production.test.ts` 第 4 項 Windows `SIGTERM` exitCode=null 差異。
- **NOT RUN / UNVERIFIED**：
  1. Cloudflare Hosted Workers 真實邊緣環境部署與實測（依規範禁止正式部署）。
  2. Cloudflare Hosted 真實遠端 D1（依規範禁止 `--remote`）。
  3. 真實付費 AI Provider 或本機 RTX 5090 LM Studio / Qwen 實體模型推論驗收。
  4. Cloudflare Workers Free Plan 實際 CPU 10 ms 邊緣計量驗證。

### 14.2 正式部署阻塞項（Release Blockers）
1. **[BLOCKER-1] Cloudflare Free Plan 10 ms CPU Gate 未通過**：`node:crypto.scrypt` 於本機耗時 `38–69 ms` 且本機 `workerd` 未確認強制執行 10 ms CPU 硬限；直接部署至 Free Plan 極高機率在註冊／登入／舊密碼升級時觸發 Error 1102 (`Exceeded CPU Limit`)。必須先於 Cloudflare Hosted 環境實測，或採行第 10 節所列最小改動方案（Web Crypto PBKDF2 實測 / 外部 Auth 委派 / 人工決定 Paid Plan）。
2. **[BLOCKER-2] 尚未執行 Cloudflare Hosted Staging 驗收**：需在實際 Cloudflare 帳戶下完成 Hosted D1 Migration、真實 `CF-Connecting-IP` Rate Limit、CORS 與 Scheduled Demo Guest 清理驗證。
3. **[BLOCKER-3] 尚未執行真實 LLM Provider 端到端驗收**：需在取得正式授權 Key 或接通本機 RTX 5090 LM Studio / Qwen 後，完成真實模型推論與品質 Gate 實測。
4. **[TRACKED-RISK] `iztro@2.6.0 -> i18next < 26.3.4`（2 moderate）**：上游尚無安全修補版本，須持續追蹤上游更新。
