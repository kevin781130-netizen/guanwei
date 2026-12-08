# GUANWEI — FINAL RELEASE READINESS REPORT

> 日期：2026-12-08（Asia/Taipei）  
> Repository：`https://github.com/kevin781130-netizen/guanwei.git`  
> 工作分支：`feat/oracle-temple-final-convergence-20261208`  
> 執行主機：macOS 12.6.2 (Intel x86_64, 16 GB RAM, 326 MiB 可用磁碟) · Node `v24.14.1` · npm `11.11.0`

---

## 1. Release Gate 總覽（嚴格分開，不混為一談）

| Gate | 項目 | 判定 | 依據 |
|---|---|---|---|
| **A** | **ENGINEERING COMPLETE** | **PASS（工程代碼與測試完成）** | Phase D-01～D-05 全部實作完成；全量回歸 **80/80 可執行測試檔、531 PASS / 0 FAIL / 8 SKIP**（Exit Code 0）；Root/Server/Bundle Build PASS；生產依賴 0 Critical / 0 High。 |
| **B** | **DESKTOP BUILD PASS** | **BLOCKED / NOT VERIFIED** | `desktop/` 原始碼、TypeScript 檢查與 `electron-builder.yml` 已就緒，但本機僅剩 326 MiB 磁碟空間，無法下載 Electron 二進位並產出 `.dmg` / `.exe`。 |
| **C** | **LOCAL AI RUNTIME PASS** | **PARTIAL（受管生命週期 PASS；真實 `llama-server` BLOCKED）** | `LocalAiRuntimeManager` 生命週期／密鑰遮罩／關閉測試 6/6 PASS；本機未安裝 `llama-server` 執行檔。 |
| **D** | **REAL QWEN INFERENCE PASS** | **BLOCKED / NOT VERIFIED** | 無可用磁碟空間下載 1.28–5.03 GB Qwen3 GGUF，且無法存取 RTX 5090 Windows／LM Studio，0 次真實推論執行。 |
| **E** | **MACOS INTEL ACCEPTANCE PASS** | **BLOCKED / NOT VERIFIED** | 尚未於 macOS 12.6.2 Intel 完成 `.dmg` 實機安裝與啟動驗收（受磁碟空間阻塞）。 |
| **F** | **WINDOWS ACCEPTANCE PASS** | **BLOCKED / NOT VERIFIED** | 無法存取 Windows 機器，尚未完成 `Guanwei-Setup.exe` 安裝、啟動與解除安裝驗收。 |
| **G** | **FINAL RELEASE READY** | **NO（尚未達標）** | Gates B–F 尚未完成真實實機與程式碼簽章／公證驗收。 |

---

## 2. 核心交付項目核對

1. **Git 最終 SHA**：見本次提交 `HEAD`（分支 `feat/oracle-temple-final-convergence-20261208`，本地與遠端同步，未動 `main`、未動原始分支、未使用 force push）。
2. **本次階段交付報告**：
   - [DESKTOP_D01_REPORT.md](file:///Users/ilka/guanwei/docs/DESKTOP_D01_REPORT.md)（Backend Desktop Readiness + `server.mjs`）
   - [DESKTOP_D02_REPORT.md](file:///Users/ilka/guanwei/docs/DESKTOP_D02_REPORT.md)（Electron 36 桌面外殼與 IPC 安全）
   - [DESKTOP_D03_REPORT.md](file:///Users/ilka/guanwei/docs/DESKTOP_D03_REPORT.md)（Embedded `llama.cpp` Runtime 與 Qwen3 模型管理）
   - [LOCAL_AI_REAL_MACHINE_ACCEPTANCE.md](file:///Users/ilka/guanwei/docs/LOCAL_AI_REAL_MACHINE_ACCEPTANCE.md)（實機 AI 驗收狀態與操作清單）
   - [AUTH_01_GUEST_MODE_REPORT.md](file:///Users/ilka/guanwei/docs/AUTH_01_GUEST_MODE_REPORT.md)（開發訪客模式與生產安全鎖）
3. **全量回歸測試統計**：**531 PASS / 0 FAIL / 8 SKIP**（83 檔：80 passed、3 skipped；8 SKIP 為本機未裝 `pyswisseph` 之選用星曆對照測試）。歷史 `npm run lint`（471 errors）未冒充修復。
4. **版本與模型規格**：
   - Electron：`^36.9.0`（支援 macOS 12.6.2 Intel / Apple Silicon / Windows x64 + Node 22 `node:sqlite`）
   - Local Runtime：`llama.cpp` (`llama-server`, MIT)
   - 模型候選：`Qwen3-1.7B-Q4_K_M` / `Qwen3-4B-Q4_K_M` / `Qwen3-8B-Q4_K_M`（官方 `Qwen/*-GGUF`，**Apache-2.0**；保留 [desktop/THIRD_PARTY_LICENSES.md](file:///Users/ilka/guanwei/desktop/THIRD_PARTY_LICENSES.md)）
   - 模型 SHA-256：**NOT VERIFIED**（待於足夠磁碟空間之實機下載後寫入鎖定雜湊）
5. **安全審計**：
   - Production `npm audit --omit=dev`：Server **0 vulnerabilities**；Root **0 Critical / 0 High / 2 Moderate**（`iztro@2.6.0` → `i18next`）。
   - `DesktopServerManager` 強制注入 `NODE_ENV=production` 與 `DEV_AUTH_BYPASS=false`，已驗證正式桌面封裝無法觸發開發訪客繞過（`403`）。
   - 桌面 Renderer 強制 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，IPC 僅限本機 `splash.html` 與同源 `127.0.0.1:<port>`。
   - 無任何 API Key、Secret、SQLite 使用者資料或 `.gguf` 模型權重進入 Git。

---

## 3. 未完成事項（依優先序）

1. 清理本機磁碟（或移至具備 ≥ 10 GB 可用空間的 Mac / Windows 機），執行 `cd desktop && npm install && npm run build:all && npm run pack:mac` / `pack:win` 產出 unsigned 安裝包並實機安裝驗收。
2. 於 RTX 5090 Windows（先 LM Studio、再內嵌 `llama-server`）執行 17–20 次真實 Qwen3 推論（九術 9 次 + 三位 NPC 6 次 + Oracle Temple 2–4 次），回填真實延遲／吞吐／SHA-256 數據。
3. 申請 Apple Developer ID（公證）與 Windows Code Signing 憑證後產出正式簽章發行版。
