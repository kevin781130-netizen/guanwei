# GUANWEI — 註冊修復及繁簡切換接續紀錄

日期：2026-12-08  
基礎分支：`feat/oracle-temple-multi-school-20261207`  
前一刀（註冊及主檔案）：`00c7df46a08a80f3c224aeb8e9ae0bdd9b168276`

## 本刀設計

- App 預設 locale 為 `zh-TW`，右上方提供 `繁體中文 / 简体中文` 選單。
- React 顯示層使用固定版本 OpenCC JS 1.4.2（MIT AND Apache-2.0）及台灣詞彙轉換；不使用 DOM 文字事後覆寫。
- 語言偏好保存在 localStorage 的 guanwei_locale；切換不重新掛載路由，保持輸入及已抽牌狀態。
- UI 文本、動態盤面與報告顯示、NPC 回應、提示、placeholder、aria-label、頁面標題及部分匯出功能經顯示層轉換。
- 主動標記已知帳號名稱、玩家問題、NPC 玩家回合、自訂牌陣等原文顯示；原始 JSON 保留，表單 value、識別碼、API/資料庫內容與術數計算均不應被轉換。
- 地點、古籍及歷史搜尋接受繁簡字。
- 未採用逐條人工翻譯；台灣術數專有詞、其他混合動態文字、行動版導覽及報告格式仍需人工驗收。

## 驗收狀態

- 先前註冊修正新增 9 項回歸案例，本刀新增 4 項 locale 案例。
- GitHub 端修改原始碼與 lockfile。lockfile 的 OpenCC 1.4.2 integrity 取自兩個相符的公開 lockfile；執行環境無法連線 npm registry，尚未實際 npm ci、Build、Vitest 或瀏覽器驗收。
- 本刀不修改後端演算法、資料庫 schema、MAIN；不開啟公開 Tunnel、不使用 GitHub Actions、不自動修復依賴漏洞。
- 此狀態為 IMPLEMENTED_PENDING_LOCAL_ACCEPTANCE，而非 RELEASE READY。
- 先前 production Critical/High audit 阻塞與 AI Provider 未配置仍未解除。

## 下一刀：Windows 定向驗收

在既有功能分支同步最新 HEAD 後：
1. 使用 root npm ci 安裝固定 OpenCC 依賴，核對 package-lock 未漂移。
2. npm run build，server build；執行 tests/auth-online.test.ts、tests/auth-onboarding.test.tsx、tests/locale-switch.test.tsx、原有 smoke、auth-manage、oracle-frontend、api-security 等定向回歸。
3. 使用新測試帳號實際註冊、保存主檔案、登入與登出，禁止以成功 UI 取代伺服器 Token 證據。
4. 檢查九術、首頁、入館、古籍、學館、歷史、NPC、AI 報告介面的繁簡切換、語言持久性、台灣用字與原始輸入保留；驗證換語言不會重新抽牌或清空表單。
5. 確認本機預覽服務使用新建置後再交付試玩。AI 尚未配置時只能驗證介面，不能宣稱生成通過。
6. 另行審計 production 依賴後才能公開部署。
