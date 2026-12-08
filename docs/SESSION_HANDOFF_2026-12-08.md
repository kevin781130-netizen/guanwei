# GUANWEI 開發進度與接續紀錄

> 更新日期：2026-12-08（Asia/Taipei）  
> 用途：下次開發時直接從本文件接續，不必重新盤點已完成工作。  
> 證據原則：本文件中的本機啟動與功能驗收結果，來自本次工作階段提供的 AGY 實機報告；本次寫入 GitHub 時只核對遠端 Git 分支與 PR，沒有重新啟動 Windows 服務或重跑測試。

## 1. 專案與 Git 基準

| 項目 | 狀態 |
|---|---|
| Repository | https://github.com/kevin781130-netizen/guanwei |
| 工作分支 | `feat/oracle-temple-multi-school-20261207` |
| 本次紀錄前 HEAD | `316a1ba59635a85c13d1ee870713649de53c23e2` |
| MAIN（本次核對） | `33d0b539791ca5cb2d9e0b176cb24e3684c4f47f` |
| PR #1 | [Open Draft PR](https://github.com/kevin781130-netizen/guanwei/pull/1) |
| PR 狀態 | Open / Draft，尚未合併 |
| MAIN 保護 | 本次沒有修改 MAIN |
| 本機工作區 | AGY 回報為乾淨；本次沒有本機工作區存取權，未重新檢查 |

本次只新增本文件，提交到上述功能分支；不合併 PR、不修改 MAIN、不使用 force push。

## 2. 已完成的工程驗收

### 2.1 NPC／Oracle 功能分支

最後一次工程驗收報告（AGY 提供）：

- 定向測試：4 個測試檔，53/53 PASS，0 FAIL，0 SKIP。
- NPC Dialogue Engine：7/7 PASS。
- Oracle NPC Dialogue API Client：4/4 PASS。
- Oracle 前端整合：13/13 PASS。
- API Security：29/29 PASS。
- `npm run build`：PASS。
- 當時驗收 Commit：`b96390b6452e44942432a69f4a6b8f032ccd95b3`。
- 其後新增 Render 免費 Preview 設定，功能分支前進至本文件第 1 節所列的 `316a1ba`。

注意：53/53 是先前指定的定向驗收結果，不代表本次重新執行測試，也不代表公開部署或雲端實機驗收已完成。

### 2.2 前端與後端本機啟動

AGY 在 Windows 本機完成以下工作：

- Root `npm ci`：Exit Code 0。
- Root `npm run build`：PASS，產生 `dist/`。
- Server 獨立 `npm ci`：PASS。
- Server Build：PASS。
- Backend：`http://127.0.0.1:3018`。
- Frontend Vite Preview：`http://127.0.0.1:4173`。
- Vite Preview 的 `/api/*` 代理至 Backend `127.0.0.1:3018)：PASS。
- 首頁 HTTP 200。
- `GET /api/health`（後端直連及前端代理）：HTTP 200。
- `GET /api/tarot/cards`：HTTP 200。
- `GET /api/game/v1/manifest`：HTTP 200。
- `POST /api/divine`：塔羅抽牌流程實測 HTTP 200。
- 瀏覽器已自動開啟 `http://127.0.0.1:4173`。

### 2.3 已實際操作的遊戲功能

| 功能 | AGY 本機實測 |
|---|---|
| 首頁載入 | PASS，未觀察到 JavaScript 錯誤 |
| 塔羅 | PASS，實際抽出 3 張牌並成功呼叫 `POST /api/divine` |
| 紫微斗數 | PASS，完成主檔案存檔後可排盤，顯示十二宮、十四主星、生年四化及格局 |
| 四柱八字 | PASS，完成主檔案存檔後可排盤，顯示四柱干支、五行流轉及占斷要旨 |
| Oracle Temple | PASS，儀式可建立並保存術數盤面 |
| 三位 NPC 介面 | PASS，守殿引路人、流派解讀師、合參神諭者均可顯示 |
| NPC AI 生成內容 | NOT CONFIGURED，尚未配置 AI Provider，不能宣稱 AI 對話已實際通過 |
| AI 統合神諭報告 | NOT CONFIGURED，尚未配置 AI Provider |

## 3. 本機執行環境與服務狀態

### 3.1 Windows 環境

- OS：Windows（PowerShell 5.1）。
- Node.js：`v24.20.0`。
- npm：`11.19.0`。
- cloudflared：`2026.3.0`。
- Local repository：`C:\Users\Frankie\guanwei`。
- Branch：`feat/oracle-temple-multi-school-20261207`。
- 本機 HEAD：AGY 最後回報 `316a1ba59635a85c13d1ee870713649de53c23e2`。

### 3.2 SQLite 資料

- Store：SQLite。
- 資料目錄：`%USERPROFILE%\.guanwei\data`。
- DB：`%USERPROFILE%\.guanwei\data\guanwei.db`。
- 資料庫位於 Git 專案目錄以外。
- 本機 Health 回報 `dataDir=ok`、`store=sqlite`。

### 3.3 AGY 最後回報的服務 PID

PID 可能在 Windows 重開機或程序重啟後失效；下次操作前必須重新確認，不可直接依賴舊 PID。

| 服務 | Launcher PID | 監聽 PID | Port |
|---|---:|---:|---:|
| Backend | 68668 | 83868 | 3018 |
| Frontend Preview | 67628 | 86072 | 4173 |

日誌目錄：`%TEMP%\guanwei-preview`

- Backend log：`backend.out.log`
- Frontend log：`frontend.out.log`
- 停止腳本：`%TEMP%\guanwei-preview\stop-services.ps1`

停止命令：

```powershell
powershell -ExecutionPolicy Bypass -File "$env:TEMP\guanwei-preview\stop-services.ps1"
```

重新接續前先檢查 3018／4173 是否仍在監聽，以及健康檢查是否通過；不要盲目重複啟動造成 Port 衝突。

## 4. 尚未完成與已知阻塞

### P0 — 公開部署安全阻塞

Cloudflare Quick Tunnel 尚未開啟。AGY 執行 `npm audit --omit=dev` 後發現生產依賴有未修復的 Critical／High 漏洞，因此依安全規則停止公開隧道。

AGY 回報的生產依賴審查：

| 範圍 | Critical | High | Moderate |
|---|---:|---:|---:|
| Root production dependencies | 1（proxy-addr） | 5（body-parser、nanoid、postcss、source-map-js、vite） | 3 |
| Server production dependencies | 1（proxy-addr） | 1（body-parser） | 1（qs） |

另一次完整 root `npm ci` 輸出回報 27 個 vulnerabilities（14 Moderate、11 High、2 Critical）；此數字與 production-only audit 的統計範圍不同，不應混為同一份統計。

安全要求：

- 不可直接執行 `npm audit fix` 或 `npm audit fix --force`。
- 先確認漏洞實際依賴路徑、直接／間接依賴、可用修補版本及相容性。
- 優先採取最小版本更新，檢查 lockfile diff。
- 更新後重跑定向測試、Root Build、Server Build、API Security。
- 只有 production Critical／High 已合理排除，才重新評估公開 Tunnel。
- 公開前需另外驗證 CORS、Host allowlist、Rate Limit、Token 保護與 SSE 行為。
- 不得公開任何 API Key、使用者出生資料或本機資料庫。

### P0 — AI Provider 尚未配置

- `server/.env` 不存在。
- `LLM_PROVIDER` 尚未配置。
- `LLM_GEMINI_KEY`、`LLM_GROQ_KEY`、`LLM_DEEPSEEK_KEY`、`LLM_QWEN_KEY`、`LLM_CUSTOM_KEY` 均未設定。
- `GET /api/ai/providers` 回報全部 `configured: false`。
- 因此 NPC 目前只有 UI／流程整合已驗證，AI NPC 對話生成及 AI 統合神諭報告尚未驗證。

後續應由使用者選定 Provider，再把 Key 安全地設定在後端環境變數或本機 `server/.env`；禁止提交到 Git 或放入前端。

### P1 — 新帳號首次建檔流程問題

AGY 實測觀察（尚未修復）：

- 新帳號註冊後，若尚未點選「存檔完成」便直接進入紫微或八字頁面，前端會觸發 ErrorBoundary。
- 錯誤：`TypeError: Cannot convert undefined or null to object`。
- 完成主檔案存檔後，再進入紫微／八字頁面則正常。

後續應重現並修正 onboarding／profile 初始化邊界條件，增加回歸測試。不可只在 UI 隱藏錯誤或以預設資料掩蓋空值。

### P1 — Build 警告

最後一次 Root Build 成功，但有以下非阻塞警告：

1. `shared/core/engine/astrology.ts`：`astronomy-engine/esm/astronomy.js` 未匯出 default，但目前程式以 default import 使用。
2. `src/utils/userStore.ts` 同時被靜態與動態匯入，無法依預期拆分 chunk。
3. 前端 JS bundle 約 1,047.41 kB（gzip 約 382.57 kB），超過 500 kB 警告門檻。
4. npm install-scripts 警告：`esbuild@0.25.12`、`esbuild@0.28.2` 的 install scripts 尚未列入 allowScripts。當時 Build 已成功；不要未經審查就放寬套件安裝政策。

## 5. 雲端部署現況

### Render

- 已在分支加入 `render.yaml`，設定為 Render Free、Dockerfile.all、分支 `feat/oracle-temple-multi-school-20261207`。
- Render Blueprint 已建立，但部署規劃受 Workspace 服務數量上限阻擋（當時回報已有 25 個服務）。
- 尚未建立 Guanwei Render Web Service。
- 尚無可用公開 Preview URL。
- 不應宣稱已完成雲端部署或 24 小時可用。
- 免費方案沒有持久化磁碟時，SQLite 資料不可視為永久保存。

### Cloudflare Quick Tunnel

- 已安裝 cloudflared，但因上述 production dependency Critical／High 漏洞，尚未啟動公開 Tunnel。
- 目前只有本機 `127.0.0.1:4173` 可用（依 AGY 最後報告）。
- Windows 必須開機且 Backend、Frontend 程序持續運行，本機版才可使用。
- Mac 的 `127.0.0.1` 是 Mac 自己，不會連到 Windows；目前沒有可供 Mac 從外網使用的公開網址。
- 若未來使用 Quick Tunnel，還需特別測試 SSE／串流 AI 回應；不可只憑首頁可開啟就宣告所有 AI 功能正常。

## 6. 下次接續的建議順序

請一次處理一個階段，完成後檢查證據，再進下一階段：

1. **重新盤點本機服務**：確認 Git Branch／HEAD／status、3018／4173、健康檢查及 PID；不要重複啟動既有程序。
2. **處理依賴安全漏洞**：先做依賴樹與漏洞來源審計，制定最小相容更新方案；不要使用 force fix。
3. **回歸驗收**：重跑 53 項定向測試、Root Build、Server Build，以及必要的 API Security。
4. **修正首次建檔問題**：重現新帳號未完成主檔案存檔就進入紫微／八字的 ErrorBoundary。
5. **配置 AI Provider**：由使用者指定供應商，安全設定後端 Secret，實測三位 NPC 真正生成回應及合參神諭報告。
6. **公開 Preview 安全驗收**：漏洞處理後才開啟 Cloudflare Tunnel 或重新評估 Render；驗證外部 API、SSE、CORS、Rate Limit 與 Token。
7. **跨裝置測試**：取得公開網址後，以 Mac／手機瀏覽器實測；若目標是 Windows 關機仍可用，必須部署到真正雲端主機，不能依賴 Windows Tunnel。
8. **最後才考慮 Release**：本機可玩不等於 Public Preview Ready；Public Preview Ready 也不等於 Production Release。

## 7. 下次開工的第一條指令

在 Windows PowerShell：

```powershell
cd C:\Users\Frankie\guanwei
git status --short --branch
git branch --show-current
git log -1 --oneline
Test-NetConnection 127.0.0.1 -Port 3018
Test-NetConnection 127.0.0.1 -Port 4173
Invoke-RestMethod http://127.0.0.1:3018/api/health
```

預期分支：`feat/oracle-temple-multi-school-20261207`。  
預期本次紀錄前 HEAD：`316a1ba59635a85c13d1ee870713649de53c23e2`。  
若 HEAD 已不同，先讀取新的 Git 狀態，不可硬重置或覆蓋。

## 8. 本次接續工作的完成定義

- 本文件已提交到既有功能分支。
- MAIN 不變。
- PR #1 保持 Draft／Open，除非使用者另行批准。
- 下次開發先從第 6 節開始。
- 任何尚未實測的功能必須標記 NOT VERIFIED，不得用 UI 存在或 Build 成功代替實際功能驗收。
