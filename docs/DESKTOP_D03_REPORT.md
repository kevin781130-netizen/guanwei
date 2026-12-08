# GUANWEI — PHASE D-03 / D-04 驗收報告（Embedded Local AI Runtime & Small Model Engine）

> 日期：2026-12-08（Asia/Taipei）  
> 分支：`feat/oracle-temple-final-convergence-20261208`

## 1. Embedded Local AI Runtime（`llama.cpp` / `llama-server`）

實作於 [desktop/src/runtimeManager.ts](file:///Users/ilka/guanwei/desktop/src/runtimeManager.ts)，沿用既有 `LLM_PROVIDER=custom` OpenAI-compatible 管線，**未新增平行推論引擎**：

- **自動啟動／停止**：分配隨機回環埠（`127.0.0.1:0`），退出時 `SIGTERM` → 5s `SIGKILL` 清理，無孤兒進程。
- **單次工作階段隨機密鑰**：每次啟動以 `crypto.randomBytes(32).toString('hex')` 注入 `--api-key` 與 `LLM_CUSTOM_KEY`（僅存記憶體、日誌自動 `[REDACTED]`）。
- **硬體與退回策略**（[desktop/src/hardware.ts](file:///Users/ilka/guanwei/desktop/src/hardware.ts)）：Apple Silicon macOS 預設 `metal`；Intel Mac（含 macOS 12.6.2 x86_64）與 Windows 預設保守 `cpu`（不假設所有 Intel 內顯支援 Vulkan），GPU 後端崩潰自動降級為 `-ngl 0` CPU fallback 並最多自動重啟 3 次。

## 2. Small Model Engine（Apache-2.0 Qwen3 GGUF）

實作於 [desktop/src/models.ts](file:///Users/ilka/guanwei/desktop/src/models.ts) 與 [desktop/THIRD_PARTY_LICENSES.md](file:///Users/ilka/guanwei/desktop/THIRD_PARTY_LICENSES.md)：

| 檔位 | 模型 ID | 上游官方來源 | 量化 | 授權 | 約略體積 | 建議 RAM |
|---|---|---|---|---|---:|---|
| Lite | `qwen3-1.7b-q4_k_m` | `Qwen/Qwen3-1.7B-GGUF` | `Q4_K_M` | Apache-2.0 | ~1.28 GB | 8 GB |
| Standard | `qwen3-4b-q4_k_m` | `Qwen/Qwen3-4B-GGUF` | `Q4_K_M` | Apache-2.0 | ~2.65 GB | 16 GB |
| Pro | `qwen3-8b-q4_k_m` | `Qwen/Qwen3-8B-GGUF` | `Q4_K_M` | Apache-2.0 | ~5.03 GB | 20 GB+ (GPU) |

- **儲存位置**：macOS `~/Library/Application Support/Guanwei/models`；Windows `%LOCALAPPDATA%\Guanwei\models`（均在專案與 Git 之外）。
- **下載安全機制**：下載前磁碟空間預檢（需求量 + 512 MB 安全緩衝）、`Range` 斷點續傳（`.part`）、串流 **SHA-256** 完整性驗證、原子性 `rename`（驗證失敗刪除 `.part`，絕不覆蓋有效舊模型）。

## 3. 驗證狀態

- **單元／整合測試（PASS）**：[tests/desktop-runtime-and-models.test.ts](file:///Users/ilka/guanwei/tests/desktop-runtime-and-models.test.ts) **6/6 PASS**（含硬體分級、磁碟不足阻擋、續傳、SHA-256 校驗與防覆蓋、Runtime 子行程密鑰遮罩與關閉）。
- **真實 `llama-server` + Qwen3 GGUF 推論（BLOCKED / NOT VERIFIED）**：本機無 `llama-server` 執行檔且磁碟僅剩 326 MiB，無法下載 1.28–5.03 GB GGUF 權重。
