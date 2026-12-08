# Guanwei D1-09 Web Crypto PBKDF2 Auth Engine Acceptance Report (2026-12-09)

## 1. 狀態判定與基準資訊

- **驗收狀態**：`PBKDF2_LOCAL_ACCEPTANCE_PASS_PENDING_HOSTED_CPU_VERIFICATION`
- **正式上線判定**：**NOT Production Ready**（本機候選驗收完成，但 Cloudflare Workers Free Plan 10 ms CPU Gate 尚未於 Hosted 環境驗證，且本機 600,000 iterations 實測耗時顯示 Free Plan 仍有高機率超限風險，詳見第 8 節）
- **Repository**：`https://github.com/kevin781130-netizen/guanwei.git`
- **目標分支**：`feat/guanwei-cloudflare-d1-20261208`
- **起點基準 HEAD**：`97970ca6b10007d880b6742a2c486d39d3d13b06`
- **執行環境**：Windows 11、Node.js `24.20.0`、npm `11.19.0`、Wrangler `4.171.1`
- **保護條件遵守確認**：未修改 `main` 或其他分支、未 force push、未觸發 GitHub Actions、未正式部署 Cloudflare、未操作遠端 D1、未建立付費資源、保留 `[limits] cpu_ms = 10`、保留 600,000 iterations 安全強度、保留既有 `scrypt` 與 `djb2` 驗證及 Node / SQLite / Electron 能力。

---

## 2. 原始架構與變更檔案

### 2.1 原始架構問題
- Worker (`server/src/worker/auth.ts`) 與 Node Server (`server/src/routes/users.ts`) 各自實作 `node:crypto.scrypt`（N=16384, r=8, p=1, keylen=64），格式為 `scrypt$<saltHex>$<hashHex>`，並相容舊版 `djb2` (`h<hex>`)。
- `users.pass_hash` 在 SQLite 與 D1 中皆為 `TEXT` 欄位，可採自描述版本字串而不必變更資料表 Schema。
- Node Server 原先的 `setPassHash` 未在 SQL 層檢查舊 `pass_hash`（缺少 CAS 防護）；Worker `userRepository.rotateToken` 已有 `WHERE username=? AND pass_hash=? AND token IS ?` 的原子 CAS 機制。

### 2.2 本次修改與新增檔案
| 檔案 | 變更說明 |
|---|---|
| `server/src/services/passwordEngine.ts` | 新增跨 Node.js 24 與 Cloudflare Workers 共用的 Web Crypto PBKDF2-HMAC-SHA256 密碼引擎（保留舊 `scrypt` 與 `djb2` 驗證與防枚舉等價耗時流程） |
| `server/src/worker/auth.ts` | 切換新註冊、占位帳號升級與舊 Hash 升級改用共用 PBKDF2 引擎，保留原有 `rotateToken` CAS、30 天 Token、Guest 隔離與長度限制 |
| `server/src/services/usersStore.ts` | 新增 `rotateTokenWithPassHashCas`，在 SQLite 層提供 `WHERE username = ? AND pass_hash = ?` 原子 Token 輪換與密碼升級 CAS 保護 |
| `server/src/routes/users.ts` | Node Server 註冊、占位升級與登入改用共用 PBKDF2 引擎，補齊 `MAX_PASSWORD_LENGTH = 256` 拒絕與 CAS 防並發覆蓋 |
| `tests/pbkdf2-auth-engine.test.ts` | 新增完整 18 項安全、格式、上下界、相容性、並發 CAS 與防枚舉測試套件 |
| `tests/d1-worker-http.test.ts` | 更新舊 djb2 升級預期格式由 `scrypt$` 為 `pbkdf2-sha256$600000$` |
| `docs/CLOUDFLARE_D1_09_PBKDF2_ACCEPTANCE_2026-12-09.md` | 本份驗收與基準測試報告 |

---

## 3. Hash 格式、PBKDF2 參數與 OWASP 安全依據

### 3.1 版本化儲存格式
```text
pbkdf2-sha256$<iterations>$<saltHex>$<derivedKeyHex>
```
範例（600,000 iterations、16 bytes salt、32 bytes derived key）：
`pbkdf2-sha256$600000$<32位小寫hex>$<64位小寫hex>`

### 3.2 密碼學參數與防護邊界
- **Web Crypto API**：`globalThis.crypto.subtle.importKey('raw', utf8Bytes, 'PBKDF2', false, ['deriveBits'])` + `deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, keyMaterial, 256)`（不依賴 Node 原生密碼模組、不自行實作純 JS PBKDF2）。
- **Iterations**：預設 `600,000`；嚴格限制下界 `600,000`（防止資料庫降級與弱參數）、上界 `2,000,000`（防止異常資料庫參數觸發 CPU DoS）。呼叫端不可透過請求輸入指定迭代次數。
- **Salt**：每個帳號獨立使用 `crypto.getRandomValues(new Uint8Array(16))`（128-bit CSPRNG）；驗證時允許 16–64 bytes 偶數長度小寫 hex。
- **Derived Key**：固定 256-bit（32 bytes / 64 小寫 hex）。
- **恒時比較**：純 `Uint8Array` 位元 XOR 累積比對，無提前短路。
- **帳號枚舉緩解**：當帳號不存在、Hash 為空或格式無效時，執行等價的 600,000 iterations dummy PBKDF2 運算再回傳一致的 `401 BAD_CREDENTIALS`。
- **密碼長度限制**：`8 <= length <= 256`（註冊與登入皆攔截超長密碼）。
- **日誌衛生**：不記錄明文密碼與完整密碼 Hash。

### 3.3 OWASP 安全依據與取捨說明
- **OWASP Password Storage Cheat Sheet**：`600,000` iterations 為 OWASP 在 **FIPS-140 相容或僅能使用 PBKDF2** 情境下針對 `PBKDF2-HMAC-SHA256` 的建議下限。
- **明確安全取捨（不誇大等價性）**：PBKDF2-HMAC-SHA256 **不具備 Argon2id 或 scrypt 的記憶體硬化（memory-hard）特性**，對抗 GPU / ASIC 離線暴力破解的單位成本低於 Argon2id / scrypt，**不得將其宣稱為與 Argon2id 完全等價**。此選型係為追求 Web Crypto 標準跨 Runtime 相容性與評估 Workers 邊緣運算限制下的權衡方案。

---

## 4. 效能基準測試（各項 20 次實測）

> **重要聲明**：以下皆為本機 **Wall Time**（非 Cloudflare Hosted 邊緣 CPU Time），本機 `workerd` **無法證明** Cloudflare Hosted Free Plan 10 ms CPU Gate 通過。

### 4.1 A. Node.js 24 (`v24.20.0`, 600,000 iterations, N=20)
| 測試情境 | 次數 | Avg (ms) | P50 (ms) | P95 (ms) | Max (ms) | 錯誤率 |
|---|---:|---:|---:|---:|---:|---:|
| PBKDF2 600k 純 Hash | 20 | 57.44 | 57.16 | 58.59 | 58.84 | 0% |
| 註冊完整雜湊流程 | 20 | 57.63 | 57.46 | 58.65 | 58.71 | 0% |
| 正確密碼登入 (PBKDF2) | 20 | 57.51 | 56.83 | 58.82 | 58.89 | 0% |
| 錯誤密碼登入 (PBKDF2) | 20 | 57.43 | 56.75 | 58.82 | 58.93 | 0% |
| 未存在帳號登入 (等價 dummy) | 20 | 57.39 | 56.95 | 58.60 | 59.22 | 0% |
| 舊 `djb2` 驗證 + PBKDF2 升級 | 20 | 57.61 | 57.80 | 58.58 | 58.73 | 0% |
| 舊 `scrypt` 驗證 + PBKDF2 升級 | 20 | 78.53 | 78.23 | 80.06 | 80.11 | 0% |

### 4.2 B. Wrangler Local Worker / `workerd` (`4.171.1` + Local D1, `cpu_ms = 10`, N=20)
| 測試情境 | 次數 | Avg (ms) | P50 (ms) | P95 (ms) | Max (ms) | 錯誤率 |
|---|---:|---:|---:|---:|---:|---:|
| 註冊完整流程 (`/api/users/register`) | 20 | 144.36 | 143.81 | 148.06 | 149.26 | 0% |
| 正確密碼登入 (`/api/users/login`) | 20 | 145.35 | 144.72 | 149.21 | 151.16 | 0% |
| 錯誤密碼登入 (401) | 20 | 145.76 | 146.21 | 148.11 | 148.59 | 0% |
| 未存在帳號登入 (401 等價 dummy) | 20 | 142.74 | 141.79 | 146.38 | 148.17 | 0% |
| 舊 `djb2` 升級 (djb2 → PBKDF2) | 20 | 145.28 | 144.61 | 149.83 | 153.85 | 0% |
| 舊 `scrypt` 驗證及升級 (scrypt → PBKDF2) | 20 | 169.94 | 170.19 | 173.20 | 173.53 | 0% |

- **時序一致性觀察**：在 Node 與 workerd 中，正確密碼、錯誤密碼與不存在帳號的平均耗時差異皆在 `0.2–3 ms` 內，防枚舉等價驗證運作良好。

---

## 5. 新舊會員相容性與 `scrypt` 遷移策略

### 5.1 跨 Runtime 與新舊會員實測
- **Node → Worker 相容**：Node.js 24 產生的 `pbkdf2-sha256$600000$...` 寫入 D1，真實 Wrangler `workerd` 登入驗證 **PASS**。
- **Worker → Node 相容**：真實 Wrangler `workerd` 註冊產生的 `pbkdf2-sha256$600000$...`，Node.js 24 `verifyPassword` 驗證 **PASS**；且固定測試向量與 RFC 2898 `node:crypto.pbkdf2Sync` 輸出 100% 位元一致。
- **舊會員自動升級**：20 筆 `djb2` 與 20 筆 `scrypt` 舊會員在真實 `workerd` 登入後，40/40 全數經由 `rotateToken` CAS 原子升級為 `pbkdf2-sha256$600000$...`，並發登入衝突回傳 `409 LOGIN_CONFLICT`，不會發生舊 Hash 覆蓋新 Hash。

### 5.2 舊 `scrypt` 會員於 Free Plan 的遷移策略（不鎖死既有會員）
> **風險提示**：保留舊 `scrypt` 驗證能力**不等同於**已解決舊會員在 Cloudflare Free Plan 10 ms 上限下的登入問題。在 `workerd` 上執行 `scrypt` 驗證 + PBKDF2 升級耗時約 `170 ms`（遠超 10 ms）。

為避免切入 Cloudflare Workers 後鎖死既有 `scrypt` 會員，且**不假設系統已有 Email 驗證能力**，建議採以下分階段遷移路徑：
1. **階段 1（本機／既有 Node 後端預先熱升級）**：在切換至 Cloudflare 之前，維持既有 Node SQLite Server 上線一段過渡期（Node 端已整合本次 PBKDF2 引擎），活躍舊會員登入時將自動無感升級為 PBKDF2。
2. **階段 2（跨切換日殘餘 `scrypt` 帳號的外部驗證端點 / 過渡代理）**：在切流後，若 D1 內仍殘留 `scrypt$` 帳號，不應在 Free Plan Worker 內硬跑 `scrypt` 觸發 Error 1102，而應由獨立的 Node Auth Transition Service（或 Cloudflare Paid Plan 過渡期）承接 `scrypt$` 驗證並寫回升級後的 PBKDF2 Hash。
3. **階段 3（無外部驗證服務時的人工／密碼重設流程）**：若專案完全停用 Node 服務且無 Email 驗證系統，對剩餘未遷移之 `scrypt$` 帳號必須提供**顯式人工核驗＋管理端重設臨時密碼流程**（例如透過管理員離線核驗後簽發一次性重設憑證，使用者重設密碼時直接寫入 PBKDF2），絕不可直接清除既有會員資料或降級密碼驗證強度。

---

## 6. 安全測試與全端回歸結果

| 測試項目 | 結果 | 詳情 |
|---|---|---|
| `tests/pbkdf2-auth-engine.test.ts` | **PASS** | 12 tests / 涵蓋全部 18 項安全要求（正確/錯誤密碼、UTF-8、獨立 Salt、畸形 Hash、iterations 上下界、不支援演算法、跨 Runtime 向量、註冊/登入/輪換、舊 scrypt/djb2 升級、Guest 隔離、跨會員越權、並發 CAS 409、未知帳號不洩漏、超長密碼拒絕、Rate Limit 429） |
| `tests/d1-worker-http.test.ts` | **PASS** | 7/7 PASS |
| `tests/d1-ritual-repository.test.ts` | **PASS** | 4/4 PASS |
| `tests/ai-report.test.ts` | **PASS** | 2/2 PASS |
| `tests/chart-calc.test.ts` | **PASS** | 5/5 PASS |
| `tests/ritual-provider-budget.test.ts` | **PASS** | 10/10 PASS |
| `tests/ritual-store.test.ts` | **PASS** | 22/22 PASS |
| `scripts/test-persistence-adapters.mjs` | **PASS** | 4/4 PASS |
| `scripts/test-d1-03-repositories.mjs` | **PASS** | 5/5 PASS |
| `scripts/d1-worker-http-smoke.mjs` (真實本機 D1 Worker) | **PASS** | 17/17 PASS（九術 9/9、Oracle Temple、D1、Member、Guest、Tarot SSE 皆通過） |
| `npm run check` | **PASS** | 0 errors |
| `npx tsc -p server/tsconfig.json --noEmit` | **PASS** | 0 errors |
| `npm run build` | **PASS** | Vite production build 通過 |
| `npm run build:server` | **PASS** | `server/dist-bundle/server.mjs` (`2747.1 kB`) 通過 |
| Wrangler Dry-Run Bundle | **PASS** | `Total Upload: 1593.47 KiB / gzip: 396.98 KiB`（Free Plan 上限 3 MiB gzip） |
| `tests/demo-guest-production.test.ts` | **PARTIAL FAIL (Windows SIGTERM 差異)** | 前 3 項（`resolveApiBase`、Production `DEV_AUTH_BYPASS` 硬鎖與 CORS、Demo Guest + 正式會員 PBKDF2 註冊登入 + 九術 + Oracle + 隔離）全數 PASS；第 4 項因 Windows Node `SIGTERM` 結束碼為 `null` 而非 POSIX `0` 失敗（非本次改動導致） |

---

## 7. Free Plan 10 ms CPU Gate 判定與正式部署阻塞

### 7.1 CPU Gate 判定
- **設定保留**：`wrangler.local.acceptance.example.toml` 保留 `[limits] cpu_ms = 10`；PBKDF2 保留 `600,000` iterations，未做任何安全妥協。
- **關鍵判定**：
  1. 本機 `workerd` 執行 600,000 iterations PBKDF2 平均耗時 `144.36 ms`（Node 24 約 `57.5 ms`），且本機 `workerd` 未觸發 CPU 超限中斷，**無法在本地確認 Cloudflare Hosted Free Plan 10 ms CPU Gate 通過**。
  2. 以目前的實測數據研判：**600,000 iterations PBKDF2-HMAC-SHA256 在 Cloudflare Workers Free Plan（10 ms CPU 硬限，且歷史上 Workers Web Crypto PBKDF2 亦曾受限於較低迭代上限）上極高機率無法通過**。
  3. **後續架構決策（若 Hosted Staging 實測確認無法通過 10 ms）**：
     - **嚴禁**降低 iterations（低於 600,000）或改用無加鹽／單次 SHA-256。
     - 應二選一：**（A）改用外部 Auth Service 委派密碼雜湊驗證**（保留 Free Plan Worker 跑業務與 Token 驗簽），或 **（B）由專案負責人評估升級 Cloudflare Workers Paid Plan**（CPU 上限可調至 30s+，並可支援強 KDF）。

### 7.2 未驗證項目與正式部署阻塞（Release Blockers）
1. **[BLOCKER-1] Cloudflare Hosted Staging 真實 CPU 計量驗證**：須於真實 Cloudflare 託管環境實測 `PBKDF2-HMAC-SHA256 (600,000 iterations)` 是否支援且位於 Free Plan `10 ms` CPU 限制內；若超限則須切換至外部 Auth 或 Paid Plan。
2. **[BLOCKER-2] 既有 `scrypt` 會員線上遷移方案落地**：需決定採用 Node 過渡期預先升級、外部 Auth 代理，或人工重設流程。
3. **[BLOCKER-3] Hosted D1 / 真實 AI Provider 驗收**：承接前次報告，尚未於 Cloudflare Hosted 環境及實體 LLM Provider（或本機 RTX 5090 LM Studio / Qwen）完成端到端驗收。
