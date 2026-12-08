# GUANWEI — LOCAL AI REAL MACHINE ACCEPTANCE

> 日期：2026-12-08（Asia/Taipei）  
> 分支：`feat/oracle-temple-final-convergence-20261208`  
> 執行環境：macOS 12.6.2 (Intel Core i7-4770HQ, 16 GB RAM, 可用磁碟 326 MiB)；無 RTX 5090 Windows 主機存取權

---

## 1. 實機環境盤點與阻塞原因

| 項目 | 狀態 | 證據 |
|---|---|---|
| LM Studio (`http://127.0.0.1:1234/v1/models`) | **NOT RUNNING / BLOCKED** | `curl` 連線失敗 |
| Ollama (`http://127.0.0.1:11434/api/tags`) | **NOT RUNNING / BLOCKED** | `curl` 連線失敗 |
| `llama-server` 本地執行檔 | **NOT INSTALLED / BLOCKED** | `which llama-server` 未找到 |
| Qwen3 GGUF 模型下載（1.28–5.03 GB） | **BLOCKED (DISK)** | 本機磁碟剩餘僅 **326 MiB**（`df -h /` 99% 滿） |
| Windows RTX 5090 實體主機 | **BLOCKED (NO ACCESS)** | 目前環境為 Intel Mac，無法遠端操作使用者之 Windows 主機 |

## 2. 真實推論驗收統計（絕不以 Mock 冒充 PASS）

| 驗收面 | 目標次數 | 實測結果 | 狀態 |
|---|---:|---|---|
| A. 九術真實 AI 解讀（八字/紫微/星盤/奇門/梅花/六爻/大六壬/小六壬/塔羅） | ≥ 9 次 | 0 次執行 | **BLOCKED / NOT VERIFIED** |
| B. 三位 NPC 真實連續對話（守殿引路人/流派解讀師/合參神諭者各 ≥ 2 輪） | ≥ 6 次 | 0 次執行 | **BLOCKED / NOT VERIFIED** |
| C. Oracle Temple 多流派自適應＋統合神諭報告 | 2–4 次 | 0 次執行 | **BLOCKED / NOT VERIFIED** |
| **合計** | **17–20 次** | **0 PASS / 0 FAIL / 17–20 BLOCKED** | **NOT VERIFIED** |

---

## 3. 實體機器人工驗收操作清單（RTX 5090 Windows / 足夠磁碟空間 Mac）

### 路線一：先驗證既有 LM Studio（OpenAI-compatible）接線
1. 於 Windows RTX 5090 啟動 LM Studio，載入 `Qwen3-4B-Q4_K_M` 或 `Qwen3-8B-Q4_K_M` 並啟動 Local Server（預設 `http://127.0.0.1:1234`）。
2. 於 `~/guanwei/server/.env` 設定：
   ```env
   LLM_PROVIDER=custom
   LLM_CUSTOM_ENDPOINT=http://127.0.0.1:1234/v1/chat/completions
   LLM_CUSTOM_KEY=lm-studio-local
   LLM_CUSTOM_MODEL=qwen3-8b
   DEV_AUTH_BYPASS=true
   ```
3. 啟動隔離後端與前端：
   ```bash
   cd server && GUANWEI_DATA_DIR=%TEMP%\guanwei-live-ai npm run dev
   npm run dev
   ```
4. 依序實測九術各 1 次 AI 解讀（9 次）、Oracle Temple 建立多流派儀式＋統合神諭報告（2–4 次）、三位 NPC 各 2 輪連續對話（6 次），並記錄 TTFT、Total Latency、tok/s、Input/Output Tokens、Schema 驗證結果與模型 SHA-256。

### 路線二：驗證內嵌 `llama-server` 與桌面打包
1. 確認目標機有 **≥ 10 GB 可用磁碟空間**。
2. 取得官方 `llama.cpp` 對應平台之 `llama-server` 並放置於 `desktop/resources/llama/`（或設定 `GUANWEI_LLAMA_SERVER_BIN`）。
3. 打包並實測安裝／啟動／解除安裝：
   ```bash
   cd desktop
   npm install
   npm run build:all
   # macOS (Intel / Apple Silicon):
   npm run pack:mac
   # Windows (x64):
   npm run pack:win
   ```
4. 啟動安裝後的 `Guanwei`，驗證首次初始化進度條、模型下載與 SHA-256 校驗、重新啟動不重下、九術／NPC／Oracle 真實推論，以及關閉後工作管理員／活動監視器無殘留 `server.mjs` 或 `llama-server` 行程。
