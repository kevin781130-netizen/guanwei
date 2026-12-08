# GUANWEI — 最終工程收斂驗收報告

> 日期：2026-12-08（Asia/Taipei）  
> 工作分支：`feat/oracle-temple-final-convergence-20261208`  
> 執行環境：macOS · Node `v24.14.1` · npm `11.11.0`  
> 隔離測試資料目錄：`/tmp/guanwei-*-20261208`（未碰觸 `~/.guanwei/data`）

---

## 1. Git 基準與同步狀態

| 項目 | 狀態 |
|---|---|
| Repository | `https://github.com/kevin781130-netizen/guanwei.git` |
| 工作分支 | `feat/oracle-temple-final-convergence-20261208` |
| 遠端追蹤分支 | `origin/feat/oracle-temple-final-convergence-20261208` |
| 原始基準 SHA | `3e0f7438502e77c902889a0d8d42ff5ba72e50ca` |
| 最終 Commit SHA | 本報告所屬提交（見交付摘要與 `git rev-parse HEAD`） |
| 保護規則核對 | 未修改 `main`、未合併原始分支、未刪除 `feat/oracle-temple-multi-school-20261207`、未動 Draft PR #1、未使用 force push、未觸發 GitHub Actions、未開啟公開 Tunnel |

---

## 2. 功能盤點矩陣

| 分類 | 項目 | 狀態 |
|---|---|---|
| **已實作且已驗證** | 九術排盤核心引擎（八字／紫微／星盤／奇門／梅花／六爻／大六壬／小六壬／塔羅） | PASS（含 `iztro`、`lunar-typescript`、`qimen-dunjia`、古籍原案交叉驗證） |
| **已實作且已驗證** | 線上帳號註冊／登入／Token 驗證／主檔案儲存與未建檔阻擋 | PASS（單元測試 + 整合測試 + Playwright 實機瀏覽器） |
| **已實作且已驗證** | 繁簡切換（預設 `zh-TW`、即時切換 `zh-CN`、`localStorage` 持久化、保留抽牌與輸入、台灣術數用詞修正） | PASS（單元測試 + Playwright 實機瀏覽器） |
| **已實作且已驗證** | 跨術數切換穩定性（完成起占後直接切換至紫微／八字不觸發首幀 `TypeError`） | PASS（已修復並新增回歸測試 + Playwright 驗證） |
| **已實作且已驗證** | Oracle Temple 多流派規劃、自動連續占卜、SQLite 持久化、自適應規則備援、中斷恢復、證據引用驗證、報告 Schema、歷史回看、三位 NPC 介面與 API 錯誤邊界 | PASS（定向單元／整合測試 + Playwright 實機瀏覽器） |
| **已實作且已驗證** | API 安全邊界（Token 歸屬、scrypt 密碼、限流分桶、輸入白名單、Origin 檢查） | PASS（`api-security.test.ts` 29/29） |
| **已實作且已驗證** | SQLite 儲存與備份還原（`divineStoreSmoke.ts`、`db-backup.test.ts`、`store-users.test.ts`） | PASS |
| **已實作且已驗證** | 生產依賴安全（Root / Server production Critical & High 漏洞清零） | PASS（Root: 0 Critical / 0 High；Server: 0 Vulnerabilities） |
| **已實作但未驗證** | 真實 AI 深度解讀（九術 AI 報告）、三位 NPC 真實 LLM 對話、AI 統合神諭報告 | **BLOCKED / NOT VERIFIED**（無已配置 AI API Key） |
| **已實作但未驗證** | Swiss Ephemeris (`pyswisseph`) 外部星曆對照測試（8 項） | **SKIP**（本機未安裝 `pyswisseph`，CI Linux 環境可跑） |
| **尚未實作** | 雲端持久化部署（Render Workspace 服務上限／尚未建立服務） | NOT IMPLEMENTED |
| **已知 Bug / 歷史遺留** | `npm run lint` 全倉 471 errors / 5 warnings（多為既有 `@typescript-eslint/no-explicit-any` 371 處） | **FAIL**（CI 未納入 eslint；屬歷史技術債，未於收斂階段做無關大改） |
| **已知 Bug / 歷史遺留** | `node scripts/check-boundary.mjs` 檢出 `docs/*.md`（含既有交接文件與本報告） | **FAIL**（守衛規則要求 `docs/` 僅放對外素材，交接／驗收文件位於 `docs/` 依指示保留） |
| **安全阻塞** | 生產依賴 Critical / High 阻塞已解除；Root 尚餘 2 個 Moderate（`iztro@2.6.0` -> `i18next`，上游無可用修補） | **LOW / NON-BLOCKING FOR LOCAL**（公開部署前仍須完成閘道限流、CORS 與反向代理驗收） |
| **外部服務阻塞** | 無可用 AI Provider Key（DeepSeek / Gemini / Groq / Qwen / Custom 皆 `configured: false`） | **BLOCKED** |

---

## 3. 修復檔案清單

本次僅進行最小必要修復（共 10 個檔案，含本報告）：

1. [package-lock.json](file:///Users/ilka/guanwei/package-lock.json) — 透過 `npm update` 最小相容修補 8 個生產／相依套件版本，解除 Root 全部 Critical / High 生產漏洞，保留 `opencc-js@1.4.2`（已通過 npm registry integrity 與 `npm ci` 實測）。
2. [server/package-lock.json](file:///Users/ilka/guanwei/server/package-lock.json) — 同步 root package 名稱 `mystic-server` → `guanwei-server`，最小更新 `express` 相關 4 個套件，Server 漏洞清零並通過 `npm ci`。
3. [vite.config.ts](file:///Users/ilka/guanwei/vite.config.ts) — 補齊 `resolve.alias`（`@`、`@core`），修復 `jsxImportSource: '@/i18n'` 在 `tests/*.tsx` 中因 `tsconfig.json` 未包含 `tests/` 而無法解析 `@/i18n/jsx-dev-runtime` 導致全部 TSX 測試套件載入失敗的問題。
4. [src/pages/ModulePage.tsx](file:///Users/ilka/guanwei/src/pages/ModulePage.tsx) — 新增 `artSwitched = prevArtRef.current !== artId` 首幀同步保護（`viewStatus` / `viewResult`），防止完成任一術數（如塔羅／奇門）後直接切換至紫微／八字時，在 `useEffect` 重置前把舊盤面 `result` 傳給 `ZiweiResult` / `BaziResult` 觸發 `TypeError: Cannot convert undefined or null to object`。
5. [src/i18n/locale.ts](file:///Users/ilka/guanwei/src/i18n/locale.ts) — 修正 OpenCC `cn -> twp` 對台灣術數專有用詞的誤轉（如 `梅開永珍` → `梅開萬象`、`一念啟佔` → `一念啟占`、`起佔／佔問／佔時／主佔／此佔／問佔／即佔／三佔` → `占`、`年幹／月幹／時幹／藏幹／暗幹` → `干`、`地支醜／醜宮／子醜` → `丑`），並修正 `twp -> cn` 切回簡體時將 `观微知著` 誤轉為 `观微知着` 的反向轉換缺陷。
6. [tests/art-switch.test.tsx](file:///Users/ilka/guanwei/tests/art-switch.test.tsx) — 新增已登入完整起局後直接切換至紫微與八字之回歸測試（未刪除原測試）。
7. [tests/locale-switch.test.tsx](file:///Users/ilka/guanwei/tests/locale-switch.test.tsx) — 新增台灣術數專有用詞不誤轉回歸測試（未刪除原測試）。
8. [tests/e2e-pages.test.tsx](file:///Users/ilka/guanwei/tests/e2e-pages.test.tsx) — 同步首頁預設繁體中文（`zh-TW`）斷言並保留切換至簡體中文（`zh-CN`）後對 `观微知著`、`今日黄历` 的完整驗證。
9. [tests/liuren-golden.test.ts](file:///Users/ilka/guanwei/tests/liuren-golden.test.ts) — 為 720 課窮舉測試顯式設定 20s timeout，消除全量並行測試下偶發 5s 逾時（未改動任何斷言）。
10. [docs/FINAL_CONVERGENCE_REPORT_2026-12-08.md](file:///Users/ilka/guanwei/docs/FINAL_CONVERGENCE_REPORT_2026-12-08.md) — 本最終驗收報告。

---

## 4. Lockfile 變更摘要

- **Root `npm ci`**：Exit Code `0`，`opencc-js@1.4.2` 透過真實 npm registry 驗證 integrity 通過。
- **Server `npm ci`**：Exit Code `0`，`server/package-lock.json` 名稱已與 `server/package.json` 一致（`guanwei-server`）。
- **版本異動（無 `--force`、無 `overrides`、未更動 `package.json` 依賴範圍）**：
  - Root (`package-lock.json`)：`body-parser` `1.20.6 → 1.20.9`、`express` `4.22.2 → 4.22.3`、`nanoid` `3.3.15 → 3.3.20`、`postcss` `8.5.16 → 8.5.34`、`proxy-addr` `2.0.7 → 2.0.8`、`qs` `6.15.3 → 6.16.2`、`source-map-js` `1.2.1 → 1.3.0`、`vite` `6.4.3 → 6.4.6`。
  - Server (`server/package-lock.json`)：`name` `mystic-server → guanwei-server`、`body-parser` `1.20.5 → 1.20.9`、`express` `4.22.2 → 4.22.3`、`proxy-addr` `2.0.7 → 2.0.8`、`qs` `6.15.3 → 6.16.2`。

---

## 5. 安全漏洞修復結果（Production Audit）

| 範圍 | 修復前 (`npm audit --omit=dev`) | 修復後 (`npm audit --omit=dev`) | 說明 |
|---|---|---|---|
| **Server 生產依賴** | 1 Critical (`proxy-addr`)、1 High (`body-parser`)、1 Moderate (`qs`) | **0 Critical、0 High、0 Moderate、0 Low** | 全部清零 |
| **Root 生產依賴** | 1 Critical (`proxy-addr`)、5 High (`body-parser`, `nanoid`, `postcss`, `source-map-js`, `vite`)、3 Moderate (`qs`, `i18next`, `iztro`) | **0 Critical、0 High、2 Moderate** | 7 項 Critical/High 與 `qs` 全部修復；餘 2 Moderate 源自固定版本 `iztro@2.6.0` 相依之 `i18next`（上游無修補版本，為保持紫微交叉驗證零差異而保留） |

註：Root 含 devDependencies 之全量 `npm audit` 仍顯示 20 個開發工具鏈漏洞（13 Moderate、6 High、1 Critical），不進入生產執行期，本次依原則不全面升級 dev 依賴樹。

---

## 6. 定向測試結果

執行環境：`TZ=Asia/Shanghai`，隔離後端 `127.0.0.1:3018`（`GUANWEI_DATA_DIR=/tmp/guanwei-test-data-20261208`）。

| 測試檔 | PASS | FAIL | SKIP | 狀態 |
|---|---:|---:|---:|---|
| `tests/auth-online.test.ts` | 7 | 0 | 0 | PASS |
| `tests/auth-onboarding.test.tsx` | 2 | 0 | 0 | PASS |
| `tests/auth-manage.test.tsx` | 4 | 0 | 0 | PASS |
| `tests/locale-switch.test.tsx` | 5 | 0 | 0 | PASS |
| `tests/art-switch.test.tsx` | 2 | 0 | 0 | PASS |
| `tests/oracle-frontend.test.tsx` | 13 | 0 | 0 | PASS |
| `tests/npc-dialogue.test.ts` | 7 | 0 | 0 | PASS |
| `tests/oracle-npc-dialogue-api.test.ts` | 4 | 0 | 0 | PASS |
| `tests/api-security.test.ts` | 29 | 0 | 0 | PASS |
| `tests/ritual-planner.test.ts` | 10 | 0 | 0 | PASS |
| `tests/ritual-orchestrator.test.ts` | 8 | 0 | 0 | PASS |
| `tests/ritual-store.test.ts` | 22 | 0 | 0 | PASS |
| `tests/ritual-reasoning.test.ts` | 5 | 0 | 0 | PASS |
| `tests/ritual-synthesis.test.ts` | 15 | 0 | 0 | PASS |
| `tests/ritual-evidence.test.ts` | 3 | 0 | 0 | PASS |
| **合計（15 個測試檔）** | **136** | **0** | **0** | **PASS** |

---

## 7. 全量測試、靜態檢查與冒煙結果

| 檢查項目 | 結果 | 詳細統計 / 說明 |
|---|---|---|
| `npm test` (`TZ=Asia/Shanghai`) | **PASS** | 79 檔：76 passed / 0 failed / 3 skipped；522 tests：**514 PASS / 0 FAIL / 8 SKIP**（Exit Code 0；8 SKIP 為本機未安裝 `pyswisseph` 之 Swiss Ephemeris 選用對照組）。 |
| `npm run check` (`tsc -b --noEmit`) | **PASS** | 0 errors |
| `npm run lint` (`eslint .`) | **FAIL** | 既有全倉 471 errors、5 warnings（103 檔，主要為 `@typescript-eslint/no-explicit-any` 371 處；CI 未納入 eslint） |
| `node scripts/check-package.mjs` | **PASS** | 178 個打包檔案乾淨，無執行期資料或密鑰 |
| `node scripts/check-boundary.mjs` | **FAIL** | 指出 `docs/GAME_INTEGRATION.md`、`docs/LOCALE_AUTH_HANDOFF_2026-12-08.md`、`docs/SESSION_HANDOFF_2026-12-08.md` 位於 `docs/`（守衛僅預期對外素材） |
| Server SQLite Smoke (`divineStoreSmoke.ts`) | **PASS** | 5/5 PASS，0 FAIL（隔離資料目錄） |

---

## 8. Root Build 與 Server Build 結果

- **Root Build (`npm run build` = `tsc -b && vite build`)**：**PASS**（`vite v6.4.6`，5.39s，產出 `dist/index.html`、`dist/assets/index-*.css` 60.46 kB、`dist/assets/index-*.js` 2,245.00 kB / gzip 899.24 kB）。
  - 既有非阻塞警告：`shared/core/engine/astrology.ts` default import、`src/utils/userStore.ts` 同時靜態與動態匯入、單一 chunk > 500 kB（因引入 `opencc-js` 詞庫）。
- **Server Build (`cd server && npm run build` = `tsc`)**：**PASS**（0 errors）。

---

## 9. 實機瀏覽器驗收（Playwright Chromium）

透過 `vite preview`（`127.0.0.1:4173`）代理至隔離後端（`127.0.0.1:3018`，`GUANWEI_DATA_DIR=/tmp/guanwei-e2e-20261208`），執行 7 項真實瀏覽器端到端檢查，**7/7 PASS，0 `pageerror`**：

1. **首頁預設繁體中文**：`document.documentElement.lang === 'zh-TW'`，顯示「觀微知著」「梅開萬象」（已無「梅開永珍」誤轉）。
2. **新帳號註冊**：成功取得 64 字元伺服器 Token，`profileSaved === false`。
3. **未建檔保護**：直接進入 `/art/ziwei`、`/art/bazi`、`/art/astrology` 均顯示「請先完成主檔案」，未觸發 ErrorBoundary 或 `TypeError`。
4. **主檔案線上儲存**：點選「存 檔 完 成」經 `PUT /api/users/:username/profile` 成功，`profileSaved === true`。
5. **紫微排盤 + 跨術直切八字**：紫微十二宮正常渲染，直接切換 `/art/bazi` 無首幀 `TypeError`，八字排盤成功。
6. **塔羅抽牌 + 即時繁簡切換**：輸入自訂問題並抽牌後切換 `zh-TW` → `zh-CN`，已抽牌面未重抽、輸入框原文保留、重載後 `localStorage.guanwei_locale === 'zh-CN'` 持久生效。
7. **Oracle Temple 多流派與典藏**：建立多流派儀式、寫入 SQLite、導向詳情頁顯示階段與 NPC 介面、`/oracle/history` 成功回讀剛建立之儀式 ID。

---

## 10. NPC 與 AI Provider 實際驗收狀態

- **Provider 架構與安全邊界**：已核對 DeepSeek / Gemini / Groq / Qwen / Custom OpenAI-compatible 5 家 Provider；API Key 僅讀自後端 `process.env`，以 HTTP Header 傳遞，前端與 Git 均無任何 Key 或 `.env`。
- **`GET /api/ai/providers` 實測**：5 家皆回報 `configured: false`，`active: null`。
- **未配置錯誤處理**：已驗證回傳 `AI_UNCONFIGURED` 及可操作設定引導。
- **三位 NPC 即時 AI 對話與統合神諭報告生成**：**BLOCKED / NOT VERIFIED**（無可用 AI API Key；未以 Mock 測試充當真實 AI 驗收）。

---

## 11. 未完成事項與阻塞原因

1. **外部服務阻塞（P0）**：尚未配置任何真實 AI Provider API Key，無法執行即時 AI 解讀、三位 NPC 實機對話及 AI 統合神諭報告驗收。
2. **部署與公開安全驗收（P1）**：尚未完成雲端持久化部署（Render 或 VPS）及公開閘道驗收（反向代理認證、`GUANWEI_ALLOWED_ORIGINS`、公網 SSE 串流與 Rate Limit 壓測）。
3. **技術債（P2）**：`npm run lint` 471 項既有錯誤、`check-boundary.mjs` 對 `docs/` 交接文件的規則、前端 bundle 體積（2.24 MB，可後續對 OpenCC 做動態載入或拆包）。

---

## 12. 交付等級判定

| 里程碑 | 判定 | 依據 |
|---|---|---|
| **ENGINEERING PASS** | **PASS（ENGINEERING CONVERGED — 非 AI 範圍）** | 全量 `npm test` **514 PASS / 0 FAIL / 8 SKIP**（76/76 可執行測試檔全過）、定向 15 檔 136/136 PASS、Root/Server `npm ci` & Build PASS、`tsc` PASS、SQLite Smoke 5/5 PASS、Package Guard PASS、生產依賴 Critical/High 清零。（註：`eslint` 既有 471 errors 與 `check-boundary` `docs/` 規則屬歷史技術債，未納入無關重構。） |
| **LOCAL ACCEPTANCE PASS** | **PASS（不含真實 AI）** | Playwright 真實瀏覽器 7/7 流程全過（註冊、未建檔阻擋、存檔、紫微/八字/跨術切換、塔羅繁簡切換不重抽、Oracle Temple 儀式與歷史），0 `pageerror`。 |
| **AI LIVE ACCEPTANCE PASS** | **BLOCKED / NOT VERIFIED** | 無真實 AI API Key，無法驗證實機 LLM 解讀與 NPC 生成對話。 |
| **PUBLIC PREVIEW READY** | **NO（未就緒）** | 尚缺真實 AI 驗收、公開部署環境與閘道 CORS/Rate Limit/SSE 實測。 |
| **PRODUCTION READY** | **NO（未就緒）** | 同上，另須解決持久化資料庫部署、全倉 Lint/邊界守衛收斂與上線監控。 |
