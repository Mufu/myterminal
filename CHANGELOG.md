# Changelog

## Unreleased — 2026-12-10

- 加入 **Workflow 與 Terminal 三層互通及 Notion 整合**（全由右下角頁尾「整合」對話框各自開關，關閉時維持純離線本機運作，設計規格見 [`docs/NOTION-INTEGRATION.md`](docs/NOTION-INTEGRATION.md)）：
  - **共用整合設定（DPAPI 加密）**：Terminal 與工作流程式共用 `%APPDATA%\myterminal\shared\integrations.json`（E2E 使用 `--user-data-dir` 自動隔離），Notion Token 經 Windows DPAPI 加密落盤不進 IPC，任一程式儲存後雙端即時同步並支援連線與資料庫欄位檢查。
  - **開關 3 — AI 共享 Notion 上下文與雙 AI 互驗**：新增第 9 份內建範本 **「雙 AI 互驗：Antigravity 實作，Claude 審查」**（`agy-claude-cross-review`，含選填 `notionPage` 參數）；`GraphCompiler` 支援 `{{notion.context}}` 樣板讀取與節點完成摘要附加（`app-managed` 五支 CLI 通用），亦支援 `mcp-env` 模式將 `NOTION_TOKEN` 注入五支 CLI（WSL 自動合併 `WSLENV`）。
  - **開關 2 — Notion 任務看板同步與遠端批准**：`NotionHttpClient` 內建 350ms 序列化限流與 `HTTP 429` 重試；工作流側 `NotionSyncService` 支援防抖狀態／成本／`agentSessionId` 回寫、失敗自動標記 `Needs Human`、遠端 `Approval` 輪詢自動 `resume()` 及 `Machine` 樂觀鎖自動撿單；Terminal 側欄新增可收合「Notion 任務」清單，支援一鍵接手、開終端、標記完成與外開 Notion 頁面。
  - **開關 1 — Windows Named Pipe 本機直連**：以 `node:net` 實作雙向 NDJSON 協定，工作流的「接手」「開終端機」「開終端機並啟動 `<CLI>`」優先送到已開啟的 Terminal 四格並預填輸入面板（對方未開自動降級回本視窗）；Terminal 工具列新增「送到工作流」對話框，直接帶入目前目錄與選取／輸入文字啟動工作流。

### 驗證

- 48 個 Vitest 檔案、796 個單元測試全數通過（含真實 Windows Named Pipe 雙向測試與 Notion 限流／映射／同步測試）。
- `npm run build`、`npm run dist` 與 `npm run dist:workflow` 通過。

## 0.2.1 — 2026-12-07

- 加入 **Antigravity CLI（`agy`）** 完整支援，涵蓋 Terminal 主程式與工作流程式：
  - 互動式工作階段（開啟終端主列、進階連接、已儲存連線、PowerShell / WSL）。
  - 「CLI 設定」與頁尾狀態晶片：支援 `agy usage --json` 登入狀態探測、Google 帳號登入流程，以及 `GEMINI_API_KEY` 金鑰注入（無介面任務自動帶 `--settings '{"modelProvider":"gemini"}'`）。
  - 無介面 Agent 任務與工作流節點（`AgyRunner` + `agyEvents()`）：原生 `agy.exe` 執行 `stream-json`，三檔權限對應 `--mode plan` / `--mode accept-edits` / `--dangerously-skip-permissions`，支援工具摘要、token 統計、`--resume` 接續對話、接手與畫布「開終端機並啟動 Antigravity」。
- 「開啟終端」快速啟動對話框加入工作目錄輸入框、「瀏覽…」資料夾選擇器與「啟動目錄」預覽，可直接於指定目錄開啟 PowerShell／各 CLI，並在登入續開或切往「進階連接」時自動帶入該目錄。
- 互動式 CLI（「開啟終端」與「進階連接」）加入權限等級選單（預設／唯讀／可修改檔案／完全放行），自動對應五支 CLI 的旗標並在清單上標示「完全放行」徽章；亦可存成已儲存連線。
- 修正終端機輸出超過一頁時捲軸無法用滑鼠點擊或拖曳：xterm 的欄列數多算了外框 padding，文字層蓋住了捲軸，最底下一兩列也被裁掉。

### 驗證

- 40 個 Vitest 檔案、748 個單元測試通過（含本機實測擷取的 `agy` JSONL fixture）。
- `e2e/dialogs.spec.ts` 11 個桌面端到端測試通過（含開啟終端選目錄與互動終端權限選單）。
- `npx tsc --noEmit`、`npm run build`、`npm run dist` 與 `npm run dist:workflow` 通過。

## 0.2.0 — 2026-10-01

- 中央工作區支援最多四個終端機：一格滿版、兩格左右排列、三至四格採 2×2；可加入或移出格子，移出不會結束工作階段。
- 右側工作階段欄可拖曳調整寬度或收合；工具列高度可調整，尺寸偏好會保存。
- 終端機支援右鍵選單、Ctrl+Shift+C 複製、Ctrl+V／Shift+Insert 貼上；有選取時 Ctrl+C 複製，沒有選取時用於中斷前景程序。

### 驗證

- 38 個 Vitest 檔案、719 個單元測試通過。
- 20 個選定桌面 E2E 案例通過：18 個既有案例，以及 packaged smoke、四格分割測試；未執行完整 E2E 套件。
- `npx tsc --noEmit` 與 `npm run build` 通過。
