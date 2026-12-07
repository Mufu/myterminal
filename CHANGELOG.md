# Changelog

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
