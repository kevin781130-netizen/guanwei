# GUANWEI — PHASE D-02 驗收報告（Electron Desktop Shell）

> 日期：2026-12-08（Asia/Taipei）  
> 分支：`feat/oracle-temple-final-convergence-20261208`  
> Electron 目標版本：`^36.9.0`（內建 Node 22.15+ 含 `node:sqlite`，官方支援 macOS 12.6.2 Monterey Intel x64、Apple Silicon arm64 與 Windows x64）

## 1. 實作架構與安全邊界

| 元件 | 檔案 | 狀態 |
|---|---|---|
| Main Process（單實例鎖、硬體/AI/Server 生命週期、關閉清理） | [desktop/src/main.ts](file:///Users/ilka/guanwei/desktop/src/main.ts) | 已實作 |
| Preload（`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，僅暴露 5 個最小狀態 API） | [desktop/src/preload.ts](file:///Users/ilka/guanwei/desktop/src/preload.ts) | 已實作 |
| IPC 權限白名單與來源驗證（僅允許 `file:///.../splash.html` 與本機 `127.0.0.1:<port>`） | [desktop/src/ipcContract.ts](file:///Users/ilka/guanwei/desktop/src/ipcContract.ts) | 已實作並通過單元測試 |
| Guanwei Server 子行程管理（隨機回環埠、`NODE_ENV=production` 硬鎖停用 `DEV_AUTH_BYPASS`、SQLite 資料隔離、日誌遮罩密鑰、`SIGTERM` 優雅關閉） | [desktop/src/serverManager.ts](file:///Users/ilka/guanwei/desktop/src/serverManager.ts) | 已實作並通過真實 `server.mjs` 整合測試 |
| 首次啟動初始化畫面（僅呈現「觀微 AI」與第三方授權聲明） | [desktop/src/splash.html](file:///Users/ilka/guanwei/desktop/src/splash.html) | 已實作 |
| 打包設定（Windows `Guanwei-Setup-${version}.exe` + macOS `Guanwei-${version}-${arch}.dmg`） | [desktop/electron-builder.yml](file:///Users/ilka/guanwei/desktop/electron-builder.yml)、[desktop/package.json](file:///Users/ilka/guanwei/desktop/package.json) | 已實作 |

## 2. 驗證與環境阻塞

- **已驗證（PASS）**：
  - `tests/desktop-runtime-and-models.test.ts`：IPC 權限白名單與來源驗證、`DesktopServerManager` 啟動獨立 `server/dist-bundle/server.mjs`、`NODE_ENV=production` 強制阻擋 `POST /api/users/dev-guest`（`403`）、`SIGTERM` 乾淨退出（exit code `0`）。
  - 嚴格 TypeScript 檢查（非 Electron 模組）：`0 errors`。
- **本機環境阻塞（BLOCKED / NOT VERIFIED）**：
  - 本機磁碟剩餘僅 **326 MiB**（`df -h /` 顯示 99% 滿），無法安裝 Electron（~250 MB）＋ `electron-builder`（~100 MB）並產出 `.dmg` / `.exe` 安裝包（會觸發 `ENOSPC`）。
  - 缺少 Apple Developer ID 與 Windows Code Signing 憑證；於具備 ≥ 5 GB 可用磁碟空間的環境執行 `cd desktop && npm install && npm run build:all && npm run pack:mac`（或 Windows `pack:win`）即可產出 unsigned 測試包。
