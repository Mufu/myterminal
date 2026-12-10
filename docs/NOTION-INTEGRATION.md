# Workflow 與 Terminal 互通及 Notion 整合設計規格

本文件定義 `myterminal`（Terminal 程式）與 `myterminal-workflow`（工作流程式）之間的互通架構，包含 **本機直連**、**Notion 看板同步** 與 **AI 共享 Notion 上下文** 三個可獨立開關的能力層。

## 1. 設計目標與分層總覽

目前兩個程式是完全獨立的 Electron 行程，各自維護 `SessionManager` 與 `userData`（`%APPDATA%\myterminal` 與 `%APPDATA%\myterminal-workflow`，見 [`src/main/start-app.ts`](../src/main/start-app.ts) 與 [`src/main/app-data.ts`](../src/main/app-data.ts)）。

為避免把離線本機工具綁死在雲端服務上，本設計將互通能力拆成 **三個正交（可獨立開關）的層級**：

| 層級 | 設定開關 | 對應模式 | 解決的問題 | 關閉時的行為 |
| --- | --- | --- | --- | --- |
| **層級 1** | 本機 App 直連（Named Pipe） | 方案 A 即時層 | 同機零延遲把節點丟進 Terminal 四格接手，或從 Terminal 直接派發工作流 | 兩個程式維持獨立；若對方未啟動則自動降級 |
| **層級 2** | Notion 看板同步 | 方案 B | 跨裝置／非同步任務佇列、工作流狀態與花費回寫、遠端批准、Terminal 側欄任務接手 | 零網路呼叫，完全離線運作 |
| **層級 3** | AI 共享 Notion 上下文 | 方案 C | 讓雙 AI（例如 `agy` + `claude`）處理同一專案時共享規格、實作摘要與互相驗證意見 | CLI 只存取本機目錄與 prompt |

### 組合方式

- **全關**：維持 `v0.2.1` 純離線本機行為，100% 向後相容。
- **只開 3**：最輕量雙 AI 共用白板（`agy` 與 `claude` 讀寫同一頁 Notion 互驗）。
- **只開 2**：以 Notion 看板為單一真相來源的非同步架構，兩個程式不需同時開啟。
- **開 1 + 2（+ 3）**：同機即時連動 ＋ Notion 結構化紀錄／遠端簽核 ＋ AI 自由寫作驗證筆記。

### 整體架構

```mermaid
flowchart TB
  subgraph T["myterminal (Terminal 程式)"]
    T_UI["右側欄：Notion 任務 / 接手"]
    T_SM["SessionManager"]
    T_BR["LocalBridgeServer<br/>(Named Pipe)"]
    T_NC["INotionClient"]
  end

  subgraph W["myterminal-workflow (工作流程式)"]
    W_WS["WorkflowService<br/>(LangGraph)"]
    W_SYNC["NotionSyncService"]
    W_BR["LocalBridgeClient<br/>(Named Pipe)"]
    W_NC["INotionClient"]
  end

  subgraph SHARED["共用整合設定 (DPAPI 加密)"]
    CFG["shared/integrations.json"]
  end

  subgraph NOTION["Notion Cloud"]
    DB["Tasks / Runs Database<br/>(App 控管結構化欄位)"]
    PAGE["Page 內文區塊<br/>(AI 撰寫規格與互驗意見)"]
    DB --- PAGE
  end

  subgraph CLIS["AI CLI (agy / claude / codex / ...)"]
    CLI_A["Agent 實作 (如 agy)"]
    CLI_B["Agent 驗證 (如 claude)"]
  end

  T_BR <-->|"層級 1：本機直連<br/>即時接手 / 派工"| W_BR
  T_NC <-->|"層級 2：讀取任務 / 回寫接手"| DB
  W_SYNC --> W_NC
  W_NC <-->|"層級 2：狀態回寫 / 撿單 / 遠端批准"| DB
  W_WS --> CLI_A
  W_WS --> CLI_B
  CLI_A <-->|"層級 3：讀取規格 / 寫實作摘要"| PAGE
  CLI_B <-->|"層級 3：讀摘要 / 寫驗證意見"| PAGE
  CFG -.-> T
  CFG -.-> W
```

### 同時開啟時的權責邊界（避免寫入衝突）

同時啟用層級 2 與層級 3 時，嚴格區分寫入範圍：

- **App（層級 2）只操作 Database 屬性欄位**：`Status`、`Approval`、`Project Cwd`、`Run ID`、`Agent Kind`、`Agent Session ID`、`Cost / Tokens`、`Machine`、`Last Synced`。確保格式穩定、不會被 AI 自由輸出破壞。
- **AI Agent（層級 3）只操作 Page 內文區塊**：需求拆解、實作摘要、交叉審查意見、修正紀錄。
- **本機直連（層級 1）只傳遞指令與事件**：不存第二份持久狀態，避免資料不一致。

---

## 2. 共用整合設定檔與安全儲存

### 2.1 檔案位置與測試隔離

兩個 App 的 `userData` 分別位於 `%APPDATA%\myterminal` 與 `%APPDATA%\myterminal-workflow`。為避免使用者必須在兩邊重複輸入 Notion Token 與 Database ID，整合設定存放於共用路徑：

- **正式環境**：`join(app.getPath('appData'), 'myterminal', 'shared', 'integrations.json')`
- **測試隔離（`--user-data-dir` 有指定時）**：改存於 `join(userData, 'integrations.json')`，維持 [`docs/TESTING.md`](TESTING.md) 的 E2E 隔離原則，絕不碰正式使用者資料。

檔案存取遵循既有 `ProfileStore` / `CliAuthStore` 慣例（見 [`src/main/cli-auth-store.ts`](../src/main/cli-auth-store.ts)）：

- 每次寫入採原子覆寫（先寫暫存檔 `.tmp` 再 `renameSync`），避免兩個程式同時讀寫讀到半殘 JSON。
- 檔案損壞或不存在時回傳全部關閉的預設設定，不讓程式啟動失敗。
- 搭配輕量檔案監聽（`fs.watch` + debounce），在其中一個 App 修改設定時，另一個開著的 App 自動重新載入並推送 `integrations:changed`。

### 2.2 型別定義（`src/shared/integrations.ts`）

```ts
export interface LocalBridgeSettings {
  /** 開關 1：啟用 Terminal 與 Workflow 本機 Named Pipe 直連。 */
  enabled: boolean;
  /** Workflow 接手或手動開終端時，若 Terminal 已開啟則優先送到 Terminal。 */
  preferTerminalForHandoff: boolean;
}

export interface NotionHubSettings {
  /** 開關 2：啟用 Notion Database 任務看板與狀態同步。 */
  enabled: boolean;
  /** 目標 Notion Database ID（32 碼 hex，支援貼上帶連字號的 UUID 或網址自動抽取）。 */
  databaseId: string;
  /** 輪詢間隔（秒），預設 15，下限 5，上限 300。 */
  pollIntervalSec: number;
  /** Workflow 啟動、節點更新、收尾時自動回寫 Database 屬性。 */
  syncWorkflowRuns: boolean;
  /** 輪詢 Status = Ready 的票並自動觸發對應工作流（預設關閉，需明確啟用）。 */
  autoClaimReadyTasks: boolean;
  /** 輪詢 Approval 欄位變更，自動呼叫 WorkflowService.resume()。 */
  remoteApproval: boolean;
  /** 本機識別名稱（預設 os.hostname()），寫入 Machine 欄位避免多機重複撿單。 */
  machineName: string;
}

export interface NotionAgentContextSettings {
  /** 開關 3：允許 AI Agent 透過 Notion 共享同一頁上下文與互驗筆記。 */
  enabled: boolean;
  /**
   * 整合模式：
   * - 'app-managed'：由 App 讀寫指定 Notion Page 區塊，透過樣板注入（五支 CLI 通用，不需設定 MCP）。
   * - 'mcp-env'：除樣板外，亦在 CLI 行程環境變數注入 NOTION_TOKEN（供已設定 Notion MCP 的 CLI 主動讀寫）。
   */
  mode: 'app-managed' | 'mcp-env';
  /** 節點完成時是否自動把輸出摘要附加為 Page 內文區塊（app-managed 模式用）。 */
  appendNodeSummary: boolean;
}

/** 暴露給 renderer 的設定形狀：永遠不包含明文 Token。 */
export interface IntegrationSettings {
  version: 1;
  hasNotionToken: boolean;
  localBridge: LocalBridgeSettings;
  notionHub: NotionHubSettings;
  notionAgentContext: NotionAgentContextSettings;
}

/** renderer 儲存設定時送進 main 的 payload；notionToken 留空代表沿用已存 Token。 */
export interface SaveIntegrationSettingsRequest {
  notionToken?: string;
  clearNotionToken?: boolean;
  localBridge: LocalBridgeSettings;
  notionHub: NotionHubSettings;
  notionAgentContext: NotionAgentContextSettings;
}
```

### 2.3 Token 加密（沿用 `Cipher` / DPAPI）

- 落盤 JSON 僅存放 `encryptedNotionToken?: string`（透過既有 [`Cipher`](../src/main/cli-auth-store.ts#L14-L17) 與 `safeStorage.encryptString` 轉 base64）。
- 只有 main 端的 `IntegrationStore.notionToken()` 可解開 Token，絕不透過 IPC 傳往 renderer，也不寫入任何 log。
- 驗證函式 `validateIntegrationSettings(req)` 放於 `src/shared/integrations.ts`：
  - 若 `notionHub.enabled` 為 `true`：必須已有或提供 `notionToken`，且 `databaseId` 為合法 32 碼 Notion ID，`pollIntervalSec` 介於 `5..300`。
  - 若 `notionAgentContext.enabled` 為 `true`：必須已有或提供 `notionToken`。

---

## 3. 層級 3（開關 3）：AI 共享 Notion 上下文與雙 AI 互驗

針對 **`agy` + `claude` 處理同一專案並互相驗證** 的核心情境，層級 3 設計為「五支 CLI 通用」且可搭配 MCP 增強：

### 3.1 兩種運作模式

1. **`app-managed`（預設，零外部設定，五支 CLI 通用）**
   - 工作流可宣告可選啟動參數 `notionPageId`（支援直接貼上 Notion Page URL，由純函式 `parseNotionId()` 抽取 32 碼 ID）。
   - 當某 `agent` 節點啟動前且開關 3 開啟時，`GraphCompiler` 透過注入的 `INotionClient` 讀取該頁最新文字摘要（截斷上限預設 12,000 字元，取最新區塊避免爆 token），代入新樣板變數 `{{notion.context}}`。
   - 節點結束後，若開啟 `appendNodeSummary`，自動於該頁尾端附加一個折疊／標題區塊：
     ```markdown
     ### [Round 1] agy · 實作（✔ 完成 · 42.1 s）
     <節點輸出摘要>
     ```
   - 下一棒 `claude` 審查節點啟動時，除了本機 `git diff`，還能從 `{{notion.context}}` 讀到前幾輪的規格與修改理由，並把審查結果寫回同一頁。

2. **`mcp-env`（給已安裝 Notion MCP Server 的 CLI 使用）**
   - 沿用既有 [`CliSecrets`](../src/main/shell-factory.ts) 環境變數注入縫線，當開關 3 開啟且模式為 `mcp-env` 時，於 `ShellFactory`（互動式終端）與 `IAgentRunner`（無介面節點）注入 `NOTION_TOKEN`（及 WSL 下的 `WSLENV` 合併）。
   - 在 Terminal 四格視窗開著 `agy` 與 `claude` 時，兩邊的 CLI 皆可直接透過各自的 Notion MCP 工具讀寫同一頁白板。

### 3.2 新增內建雙 AI 互驗範本（`agy-claude-cross-review`）

在 [`src/main/workflow/templates.ts`](../src/main/workflow/templates.ts) 新增第 9 份內建範本，結構對齊既有的 `cross-review`：

```text
開始 → agy 實作 ──ok──→ claude 審查 ──ok──→ 審查過了嗎 ──PASS──→ 批准 ──批准──→ 結束
                             ↑                  │
                             └─── agy 修正 ←FAIL┘ (resumeFrom: coder, maxAttempts: 3)
```

- 啟動參數：`task`（必填）、`cwd`（必填）、`notionPage`（選填，單行文字，貼入 Notion Page URL 或 ID）。
- 節點權限：`agy 實作`／`agy 修正` 預設 `edit`，`claude 審查` 預設 `readonly`（使用者可在畫布自行調整為 `full` 以執行測試）。
- 未開啟開關 3 或未填 `notionPage` 時，`{{notion.context}}` 代入空字串，範本仍可完全離線執行。

---

## 4. 層級 2（開關 2）：Notion 任務與狀態看板

### 4.1 Notion Database Schema

使用者在 Notion 建立一個 Database 並分享給 Integration 後，程式透過以下欄位名稱對應（大小寫敏感，啟動檢查時可透過「驗證欄位結構」回報缺少的欄位）：

| 欄位名稱 | Notion 類型 | 寫入方 | 說明 |
| --- | --- | --- | --- |
| `Title` | Title | 人 / Workflow | 任務標題 |
| `Status` | Select | 人 / Workflow / Terminal | `Draft` / `Ready` / `Running` / `Needs Approval` / `Needs Human` / `Done` / `Failed` / `Rejected` |
| `Workflow` | Select 或 Rich Text | 人 / Workflow | 工作流 ID（例如 `agy-claude-cross-review`） |
| `Project Cwd` | Rich Text | 人 / Workflow | 本機專案長路徑（避免 8.3 短路徑） |
| `Run ID` | Rich Text | Workflow | `WorkflowService` 產生的 `runId` |
| `Agent Kind` | Select | Workflow | 最近執行或待接手節點的 CLI：`claude` / `codex` / `agy` / `muse` / `opencode` |
| `Agent Session ID` | Rich Text | Workflow | 可供 `resume` 接手的 CLI session id |
| `Permission` | Select | Workflow | `readonly` / `edit` / `full`（讓 Terminal 接手時繼承權限） |
| `Approval` | Select | 人 / Workflow | `Pending` / `Approved` / `Rejected` |
| `Machine` | Rich Text | Workflow | 認領此任務的機器名稱（防止多機搶票） |
| `Cost` | Rich Text | Workflow | 累計估算金額或 token 數（沿用 `usageBadge()` 格式，如 `≈$0.175` / `11.9k tokens`） |
| `Summary` | Rich Text | Workflow / Terminal | 最新狀態摘要或失敗原因（上限 1,800 字元） |
| `Last Synced` | Date | Workflow / Terminal | 最後同步時間（ISO 8601） |

### 4.2 任務狀態機

```mermaid
stateDiagram-v2
  [*] --> Draft: 人在 Notion 建立
  Draft --> Ready: 人標記可執行
  Ready --> Running: Workflow 輪詢撿單<br/>(寫入 Machine + Run ID)
  Running --> NeedsApproval: 進入 approval 節點<br/>(Approval = Pending)
  NeedsApproval --> Running: 人改 Approval = Approved<br/>(WorkflowService.resume)
  NeedsApproval --> Rejected: 人改 Approval = Rejected
  Running --> Done: 走到 end 節點
  Running --> NeedsHuman: 節點失敗 / 重試用完<br/>(寫入 Agent Session ID)
  Running --> Failed: 系統錯誤或逾時
  NeedsHuman --> Done: Terminal 一鍵接手解完後標記完成
```

### 4.3 `INotionClient` 與 HTTP 實作原則

- **零額外原生套件**：使用 Node 24 內建 `fetch()` 直接呼叫 Notion REST API（`https://api.notion.com/v1`，標頭帶 `Notion-Version: 2022-06-28`），維持 `electron-builder` 的 `npmRebuild: false` 與低打包體積。
- **限流保護（Rate Limiter）**：Notion API 限制平均約 3 req/s。`NotionHttpClient` 內建單一序列化佇列：
  - 請求最小間隔 **350 ms**（約 2.8 req/s）。
  - 遇到 `HTTP 429` 時優先遵循 `Retry-After` 標頭，否則指數退避（1s → 2s → 4s，最多重試 3 次）。
  - 同一個 `runId` 在短時間內多次觸發 `WorkflowService.changed` 時，以 **1,500 ms debounce 合併更新**，只把最新快照寫入 Notion（但終端狀態 `waiting_approval` / `done` / `failed` / `rejected` 立即排程 flush）。
- **多機防重複撿單（Optimistic Claim）**：
  1. 查詢 `Status = Ready` 且 `Machine` 為空的頁面。
  2. 送出 `PATCH` 寫入 `Status = Running`、`Machine = machineName`、`Run ID = runId`。
  3. 重新 `GET` 該頁確認 `Machine === machineName` 後才真正呼叫 `WorkflowService.start()`。
- **離線與寬容度**：
  - 網路中斷、Token 過期（401）、無權限（403）時，只更新 UI 狀態徽章（`Notion · 離線` / `Notion · 驗證失敗`），**絕不中斷或拒絕本機的工作流與終端機操作**。

### 4.4 Terminal 側的 Notion 任務檢視

當開關 2 在 `myterminal` 開啟時，右側面板在「已儲存連線」下方新增可收合區塊 **「Notion 任務」**：
- 顯示 `Status` 為 `Needs Human`、`Needs Approval`、`Running`、`Ready` 的項目（附手動「重新整理」按鈕）。
- 每列顯示標題、狀態徽章、CLI 類型標籤；具 `Agent Session ID` 與 `Project Cwd` 的項目提供 **「接手」** 按鈕，點擊直接呼叫現有 `createSession()`（沿用四格分割與 `permission` 繼承規則）。
- 提供「在瀏覽器開啟 Notion 頁面」與「標記完成（`Status = Done`）」操作。

---

## 5. 層級 1（開關 1）：Windows Named Pipe 本機直連協定

### 5.1 為什麼選 Named Pipe 而不是 TCP Port

- 不佔用本機 TCP port、不會與其他開發伺服器衝 port。
- **不會觸發 Windows Defender Firewall 彈窗**。
- Node.js 內建 `node:net` 原生支援 Windows Named Pipe，無需新增套件。
- 命名包含環境雜湊，E2E 測試使用 `--user-data-dir` 時自動隔離：
  - 正式環境：`\\.\pipe\myterminal-terminal-v1` 與 `\\.\pipe\myterminal-workflow-v1`
  - 測試環境（指定 `--user-data-dir`）：`\\.\pipe\myterminal-<sha256(userData).slice(0,12)>-terminal-v1`

### 5.2 線路格式（NDJSON）

每筆訊息為單行 JSON（結尾 `\n`），單筆上限 1 MB，逾時預設 1,500 ms（連線探測 300 ms）：

```ts
export interface BridgeRequest {
  v: 1;
  id: string;
  method: BridgeMethod;
  params?: unknown;
}

export interface BridgeResponse {
  v: 1;
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: BridgeErrorCode; message: string };
}

export type BridgeErrorCode =
  | 'UNAVAILABLE'
  | 'INVALID_PARAMS'
  | 'NOT_FOUND'
  | 'REJECTED'
  | 'INTERNAL';
```

### 5.3 方法契約

#### Workflow → Terminal（連往 `terminal` Pipe）

| `method` | `params` | `result` | 用途 |
| --- | --- | --- | --- |
| `ping` | — | `{ appKind: 'terminal', version: string, pid: number }` | 確認 Terminal 程式是否在線 |
| `terminal.openSession` | `{ profile: ConnectionProfile, prefillInput?: string, focusWindow?: boolean }` | `{ sessionId: string }` | 在 Terminal 四格中開啟新終端，或以 `resume` 指令接手某工作流節點，並可預填「輸入字」面板 |
| `terminal.focus` | `{ sessionId?: string }` | `{ focused: boolean }` | 將 Terminal 視窗帶到前景並切換至指定工作階段 |

#### Terminal → Workflow（連往 `workflow` Pipe）

| `method` | `params` | `result` | 用途 |
| --- | --- | --- | --- |
| `ping` | — | `{ appKind: 'workflow', version: string, pid: number }` | 確認 Workflow 程式是否在線 |
| `workflow.list` | — | `{ workflows: WorkflowInfo[] }` | 讓 Terminal 的「派發到工作流」對話框列出可用範本與自訂工作流 |
| `workflow.start` | `{ workflowId: string, params: Record<string, string>, maxTotalCostUsd?: number, focusWindow?: boolean }` | `{ runId: string }` | 從 Terminal 當前工作目錄直接啟動工作流 |
| `workflow.runs` | — | `{ runs: RunState[] }` | 在 Terminal 顯示進行中的工作流摘要 |
| `workflow.resume` | `{ runId: string, approved: boolean }` | `{ ok: true }` | 從 Terminal 直接回應等待批准的工作流 |

### 5.4 降級策略

- 若呼叫端關閉「開關 1」，完全不建立或連線 Pipe。
- 若開啟「開關 1」但目標程式未啟動（連線回 `ENOENT` / `ECONNREFUSED`）：
  - **Workflow 端接手節點**：自動退回在 Workflow 視窗內開啟終端（現有行為），並在狀態列顯示「Terminal 程式未開啟，已在本視窗接手」。
  - **Terminal 端派發工作流**：提示「工作流程式未開啟」，若同時開啟開關 2（Notion），提供「改寫入 Notion 待辦佇列」選項。

---

## 6. IPC 契約與 UI 介面擴充

### 6.1 新增 IPC 頻道（對齊 [`src/shared/ipc.ts`](../src/shared/ipc.ts)）

| 方向 | 頻道 | 參數 | 回傳 / Payload |
| --- | --- | --- | --- |
| renderer → main | `integrations:get` | — | `IntegrationSettings` |
| renderer → main | `integrations:save` | `SaveIntegrationSettingsRequest` | `IntegrationSettings`（驗證失敗 reject） |
| renderer → main | `integrations:test-notion` | `{ databaseId?: string, notionToken?: string }` | `{ ok: boolean, botName?: string, databaseTitle?: string, missingProperties?: string[], error?: string }` |
| renderer → main | `integrations:status` | — | `IntegrationRuntimeStatus`（本機直連在線狀態、Notion 同步狀態與最後時間） |
| renderer → main | `notion:tasks` | — | `NotionTaskSummary[]`（Terminal 側欄顯示） |
| renderer → main | `notion:refresh` | — | `NotionTaskSummary[]` |
| renderer → main | `notion:mark-done` | `{ pageId: string, summary?: string }` | — |
| renderer → main | `bridge:send-to-terminal` | `{ profile: ConnectionProfile, prefillInput?: string }` | `{ delivered: 'terminal' \| 'local', sessionId: string }` |
| renderer → main | `bridge:start-workflow` | `{ workflowId: string, params: Record<string, string>, maxTotalCostUsd?: number }` | `{ runId: string }` |
| main → renderer | `integrations:changed` | `IntegrationSettings` | 設定變更時推播 |
| main → renderer | `integrations:status-changed` | `IntegrationRuntimeStatus` | 直連／Notion 連線狀態變化時推播 |
| main → renderer | `notion:tasks-changed` | `NotionTaskSummary[]` | Terminal 側欄任務清單更新時推播 |

### 6.2 「整合設定」對話框

位置：在右側面板底部「CLI 設定」齒輪旁邊，或「CLI 設定」內增加分頁／獨立按鈕「整合設定」，維持與既有對話框一致的深／淺／暖色主題 token：

1. **區塊一：本機直連（Terminal ↔ Workflow）**
   - 勾選「啟用本機直連」＋「接手節點時優先送到 Terminal 視窗」
   - 狀態燈：`已連線（另一端開啟中）` / `待命（另一端未開啟）` / `已停用`
2. **區塊二：Notion 連線憑證**
   - Integration Token 輸入框（已存時顯示「已儲存」＋「清除」按鈕，比照 CLI 設定）
   - 「測試連線」按鈕（同時驗證 Token、Database ID 與缺少的欄位）
3. **區塊三：Notion 看板同步（開關 2）**
   - 勾選「啟用看板同步」、Database ID 輸入框、輪詢間隔（秒）、機器名稱
   - 子勾選：「同步工作流狀態」「遠端批准」「自動撿單（Status = Ready）」
4. **區塊四：AI 共享 Notion 上下文（開關 3）**
   - 勾選「啟用 AI Notion 上下文」、模式選單（`由 App 讀寫區塊` / `注入 NOTION_TOKEN 供 MCP 使用`）、子勾選「節點完成時附加輸出摘要」

---

## 7. TDD 縫線與測試策略

遵循 [`docs/ARCHITECTURE.md`](ARCHITECTURE.md#tdd-縫線fakes) 與 [`docs/TESTING.md`](TESTING.md) 的原則：所有對外接觸（檔案、加解密、HTTP、Named Pipe、計時器）皆透過建構子縫線注入，單元測試在 Vitest Node 環境零網路、零原生依賴執行。

### 7.1 模組與測試縫線對照

| 新增模組 | 檔案路徑 | 注入的縫線（Formal / Test） | 單元測試檔案 |
| --- | --- | --- | --- |
| 設定驗證與 Notion ID 解析 | `src/shared/integrations.ts` | 無（純函式） | `test/integrations.spec.ts` |
| 共用整合設定存取 | `src/main/integration-store.ts` | `read` / `write` / `Cipher`（沿用 `CliAuthStore` 手法） | `test/integration-store.spec.ts` |
| Notion API 介面與節流客戶端 | `src/main/notion/notion-client.ts` | `Fetcher`（正式用 `globalThis.fetch`，測試用假回應＋`ManualTimers` 測 429 退避與節流） | `test/notion-client.spec.ts` |
| Notion 資料映射（屬性↔RunState） | `src/main/notion/notion-mapper.ts` | 無（純函式） | `test/notion-mapper.spec.ts` |
| 工作流 Notion 同步與撿單 | `src/main/notion/notion-sync-service.ts` | `INotionClient`、`WorkflowService`、`Timers`、`now` | `test/notion-sync-service.spec.ts` |
| 本機 Named Pipe 協定與收發 | `src/main/bridge/local-bridge.ts` | `IBridgeTransport`（正式用 `node:net` Pipe，測試用記憶體雙工流；另附真實 Windows Named Pipe 整合測試） | `test/local-bridge.spec.ts` |
| GraphCompiler Notion 上下文掛鉤 | `src/main/workflow/graph-compiler.ts` | `CompileDeps.notion?: INotionContextProvider` | `test/graph-compiler.spec.ts`（擴充） |

### 7.2 E2E 測試規劃

- **Layer 2（不需真實 Notion 帳號，納入預設 `npm run e2e`）**：
  - `e2e/integrations.spec.ts`：開關三個選項、驗證錯誤（開看板卻沒填 Database ID）、儲存重啟保留、Token 不出現在 DOM。
  - `e2e/local-bridge.spec.ts`：在隔離 `--user-data-dir` 下以 fake/mock 或雙執行個體驗證 Named Pipe 連線與對方未啟動時的優雅降級。
- **Layer 4（Opt-in 真實外部環境）**：
  - 環境變數 `MYTERMINAL_NOTION_E2E=1` + `MYTERMINAL_NOTION_TEST_TOKEN` + `MYTERMINAL_NOTION_TEST_DB`：驗證真實 Notion Database 寫入、查詢與 Page 區塊附加，預設 `test.skip`。

---

## 8. 分期實作路線圖

每期皆可獨立合併、測試與透過設定開關啟用，不互相卡死：

### Phase 1（已完成）：設定基礎 ＋ 開關 3（雙 AI Notion 上下文）
- **交付項目**：
  - `src/shared/integrations.ts`、`src/main/integration-store.ts`（含 DPAPI 加密與 `integrations:*` IPC）。
  - `src/main/notion/notion-client.ts`（最小子集：`testConnection`、`readPageText`、`appendPageBlock`＋限流與測試）。
  - `CompileDeps` 支援 `{{notion.context}}` 與節點摘要附加；`CliSecrets` 支援 `mcp-env` 模式注入 `NOTION_TOKEN`。
  - 新增內建範本 `agy-claude-cross-review`（含選填 `notionPage` 參數）。
  - 「整合設定」對話框初版（含連線測試按鈕）。
- **驗收**：在 `myterminal-workflow` 跑 `agy-claude-cross-review`，輸入 Notion Page URL 後，兩支 AI 能讀寫同一頁規格與互驗紀錄；關閉開關 3 時完全離線可跑。

### Phase 2（已完成）：開關 2（Notion 任務看板同步與遠端批准）
- **交付項目**：
  - `notion-client.ts` 擴充 Database 查詢、建頁、更新屬性與欄位檢查。
  - `NotionSyncService`：Workflow 狀態防抖回寫、遠端 `Approval` 輪詢接續 `WorkflowService.resume()`、選擇性 `Ready` 撿單與多機 `Machine` 樂觀鎖。
  - Terminal 側欄「Notion 任務」清單、一鍵接手（繼承 `cwd`、`agentKind`、`agentSessionId`、`permission`）與標記完成。
- **驗收**：在 Notion 建票並於遠端批准，Workflow 自動跑完並寫回摘要與成本；故意觸發失敗進入 `Needs Human` 後，在 Terminal 側欄點一下即可接手原對話。

### Phase 3（已完成）：開關 1（Windows Named Pipe 本機直連）
- **交付項目**：
  - `src/main/bridge/local-bridge.ts`（Named Pipe Server/Client、NDJSON 協定、逾時與自動降級）。
  - Workflow 畫布「接手」與「開終端機」按鈕優先透過 Pipe 送到已開啟的 `myterminal` 四格終端並切前景。
  - Terminal 新增「送到工作流」入口，帶入當前終端工作目錄與選取文字／輸入字直接啟動 `myterminal-workflow`。
- **驗收**：同時開啟兩個程式時，Workflow 節點接手於 <300ms 內直接出現在 Terminal 新格子中；關閉 Terminal 時自動無縫退回 Workflow 內部終端。
