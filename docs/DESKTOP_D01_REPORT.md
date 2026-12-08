# GUANWEI — PHASE D-01 驗收報告（Backend Desktop Readiness）

> 日期：2026-12-08（Asia/Taipei）  
> 分支：`feat/oracle-temple-final-convergence-20261208`  
> 基準 SHA：`72e629bd2d2c09a817203f0ecdffbe856e49163a`

## 1. 完成項目清單（12/12 PASS）

1. **`GUANWEI_STATIC_DIR`**：於 [server/src/index.ts](file:///Users/ilka/guanwei/server/src/index.ts) 新增可選環境變數，僅於桌面模式啟用，完整保留既有純 API Web Server 模式。
2. **Vite `dist` 靜態檔服務**：`express.static`（`dotfiles: 'deny'`，`index.html` 強制 `Cache-Control: no-store`）。
3. **API 路由優先於 SPA Fallback**：未命中 `/api/*` 統一回傳 JSON `404 { error: 'API_NOT_FOUND' }`，絕不回退到 `index.html`。
4. **Path Traversal 防護**：阻擋空字元、反斜線、`..` 片段及 `path.resolve` 越界存取（`400`/`403`）。
5. **SQLite `closeDb()`**：於 [server/src/services/db.ts](file:///Users/ilka/guanwei/server/src/services/db.ts) 補齊 `PRAGMA wal_checkpoint(TRUNCATE)` 後再關閉資料庫連線。
6. **`SIGTERM` / `SIGINT` 優雅關閉**：[server/src/index.ts](file:///Users/ilka/guanwei/server/src/index.ts) 停止接受新連線、呼叫 `httpServer.closeIdleConnections?.()`、執行 `closeDb()` 並以退出碼 `0` 結束（附 5s 保底定時器）。
7. **HTTP Server 正確關閉**：經由 `SIGTERM` 實測退出碼 `0`。
8. **SQLite WAL 完整落盤**：寫入帳號與塔羅紀錄後發送 `SIGTERM`，唯讀重開主 `guanwei.db` 確認資料完整存在。
9. **esbuild Server Bundle**：新增 [scripts/build-server-bundle.mjs](file:///Users/ilka/guanwei/scripts/build-server-bundle.mjs)，保留 `node:sqlite` external 並注入 ESM `createRequire` 墊片。
10. **獨立 `server.mjs`**：產出 `server/dist-bundle/server.mjs`（已加入 `.gitignore`），可於無關工作目錄直接以原生 `node` 執行（免 `tsx`、免外部 `node_modules`）。
11. **真實 Server Smoke Test**：[tests/desktop-d01-backend.test.ts](file:///Users/ilka/guanwei/tests/desktop-d01-backend.test.ts) **3/3 PASS**。
12. **Server TypeScript Build**：`cd server && npm run build` **PASS (0 errors)**。
