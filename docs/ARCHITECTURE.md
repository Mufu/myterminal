# 架構

[介面截圖](images/UI.png)

## 分層

三層各自獨立建置（`electron-vite` 的 main / preload / renderer），
共用 `src/shared/` 的型別。

```mermaid
flowchart TB
  subgraph renderer["renderer (瀏覽器環境，無 Node)"]
    Toolbar --> Commands
    SessionListView --> AppState
    ProfileListView --> Commands
    WorkflowListView --> Commands
    WorkflowRunDialog --> Commands
    WorkflowEditorView --> Commands
    WorkflowEditorView --> WorkflowEditorModel
    Commands --> AppState
    Commands --> WorkflowEditorModel
    Commands --> TerminalView
    AppState -. 訂閱通知 .-> Toolbar
    AppState -. 訂閱通知 .-> SessionListView
    AppState -. 訂閱通知 .-> ProfileListView
    AppState -. 訂閱通知 .-> WorkflowListView
    AppState -. 訂閱通知 .-> CliStatusView
    WorkflowEditorModel -. 訂閱通知 .-> WorkflowEditorView
    NewConnectionDialog --> Commands
    CliSettingsDialog --> Commands
    AppState -. 訂閱通知 .-> CliSettingsDialog
    InputPanel --> Commands
  end

  subgraph preload["preload (信任邊界)"]
    Bridge["contextBridge<br/>window.myterminal"]
  end

  subgraph main["main (Node)"]
    IPCLayer["ipc.ts"] --> SessionManager
    IPCLayer --> CliAuthProbe["cli-auth-probe.ts"]
    IPCLayer --> CliAuthStore
    IPCLayer --> SessionLogger
    IPCLayer --> ProfileStore
    IPCLayer --> WorkflowService
    WorkflowService --> GraphCompiler
    GraphCompiler --> LangGraph["LangGraph StateGraph"]
    GraphCompiler --> IAgentRunner
    GraphCompiler --> SessionManager
    WorkflowService --> JsonFileSaver
    SessionManager --> ShellFactory
    ShellFactory --> CliSecrets["cli-secrets.ts"]
    CliSecrets --> CliAuthStore
    CliAuthStore --> SafeStorage["safeStorage (DPAPI)"]
    SessionManager --> IPtySpawner
    SessionManager --> IAgentRunner
    IPtySpawner --> NodePty["node-pty (conpty)"]
    IAgentRunner --> AgentCli["claude -p / codex exec / agy -p /<br/>muse exec / opencode run"]
    CliAuthProbe --> AuthCli["claude auth status / codex login status /<br/>agy usage --json / muse --version + auth.json /<br/>opencode auth list"]
  end

  subgraph shared["shared (三方共用型別)"]
    Profile["ConnectionProfile / SavedProfile<br/>SessionInfo<br/>WorkflowDefinition / RunState<br/>IPC 契約<br/>validateProfile / validateWorkflow"]
  end

  Commands --> Bridge
  TerminalView --> Bridge
  Bridge <--> IPCLayer
  renderer -.-> shared
  main -.-> shared

  NodePty --> Backends["powershell.exe / wsl.exe /<br/>plink.exe / 自訂"]
```

安全設定：`contextIsolation: true`、`nodeIntegration: false`、
沿用 Electron 預設的 sandbox（preload 建置成 CJS 因此相容）。
renderer 拿不到 `ipcRenderer` 也拿不到 Node，只看得到 `preload` 白名單過的
`MyTerminalApi`。

## 使用的設計模式

| 模式 | 位置 | 為什麼 |
| --- | --- | --- |
| **Factory Method** | `main/shell-factory.ts` | 「哪一種連線要 spawn 什麼」是唯一會隨類型增長的知識，集中在一個 `switch`。判別聯集讓 TypeScript 在漏掉新類型時直接編譯失敗。 |
| **Adapter** | `main/pty.ts`（介面）、`main/node-pty-spawner.ts`（實作）、`main/agent-runner.ts` + `main/agent-run-pty.ts`（見下面的「Agent 任務」） | node-pty 是原生模組、要真的開行程，直接依賴它整個 main 就沒辦法測。抽成 `IPtySpawner` / `IPtyProcess` 之後，測試注入 `FakePtySpawner` 就行。這也是唯一吞掉 node-pty Windows 後端例外的地方。 |
| **Dependency Injection** | `SessionManager`、`SessionLogger`、每個 `Command` 的建構子 | 所有跟外界（行程、檔案系統、剪貼簿、DOM）接觸的東西都從建構子傳進來，預設值是正式實作，測試傳假的。 |
| **Observer** | `SessionManager`（typed `EventEmitter`）、`AppState`（`subscribe`） | main 端 pty 的輸出是推送式的；renderer 端多個 View 要對同一份狀態反應。兩邊都用訂閱而不是互相持有參考。 |
| **Decorator / Observer** | `main/session-logger.ts` | 紀錄功能掛在 `SessionManager` 的 `data` 事件上，不改變資料流本身，也不需要 `SessionManager` 知道紀錄這回事。 |
| **Builder / Interpreter** | `main/workflow/graph-compiler.ts` | 「定義」與「執行」分成兩件事：JSON 是資料，`compile()` 把它翻譯成 LangGraph 的 `StateGraph`。加一種節點型別只要在一個 `switch` 加一個 `case`，跟 `ShellFactory` 是同一個手法。畫布編輯器只動資料那一半，執行這一半完全不用改。 |
| **Repository** | `main/profile-store.ts`、`main/cli-auth-store.ts` | 已儲存的連線設定就是一份 JSON，`list` / `save` / `remove` 三個方法把「存在哪、怎麼序列化、檔案壞了怎麼辦」包在裡面。IPC 與 renderer 只看得到 `SavedProfile[]`，換成別的儲存方式不會影響到它們。 |
| **Command** | `renderer/commands.ts` | 工具列七個按鈕各是一個 `ICommand`。按鈕只負責「按下去就 `execute()`」，行為本身不碰 DOM，可以單獨測試。畫布編輯器的開啟／關閉／儲存／刪除／儲存並執行也是同一套。 |

刻意**沒有**引入的東西：設定系統、外掛架構、狀態管理框架、UI 框架。
renderer 是純 TypeScript + DOM —— 連工作流的畫布也是（節點是絕對定位的
`<div>`，連線是一層 `<svg>` 的 `<path>`，沒有畫布／流程圖套件）。

renderer 的模組：

| 檔案 | 做什麼 |
| --- | --- |
| `main.ts` | 組裝：建立 View 與 Command、訂閱 `window.myterminal` 的事件 |
| `app-state.ts` | 唯一的狀態來源（工作階段、設定檔、工作流執行、主畫面是終端機還是畫布） |
| `commands.ts` | 每個按鈕一個 `ICommand` |
| `ports.ts` | Command 需要的最小介面（終端機、剪貼簿、對話框、確認） |
| `terminal-view.ts` | 一個工作階段一個 xterm.js |
| `session-list-view.ts` / `profile-list-view.ts` / `workflow-list-view.ts` | 右側三段清單，都訂閱 `AppState` |
| `cli-status-view.ts` | 面板最下面那一行：兩支 CLI 的登入方式，一樣訂閱 `AppState` |
| `new-connection-dialog.ts` / `workflow-run-dialog.ts` | 兩個 `<dialog>` |
| `input-panel.ts` / `toolbar.ts` / `theme.ts` | 輸入面板、工具列、主題 |
| `workflow-editor-model.ts` | 畫布的狀態與規則（純物件，不碰 DOM） |
| `workflow-editor-view.ts` | 畫布的 DOM 殼：卡片、連線、屬性面板、滑鼠 |

## 終端機分割與尺寸

`AppState.visibleSessionIds` 維護目前顯示的工作階段，最多四個；每個工作階段仍有自己的 `TerminalView`。`syncTerminals()` 只顯示集合中的檢視並依序排列：一格滿版、兩格左右排列、三至四格採 2×2。點未顯示的工作階段會以它替換作用中的格子；從畫面移除工作階段不會關閉其 PTY。

`TerminalView` 的 `ResizeObserver` 透過 `FitAddon` 重新量測顯示中的格子，將 cols/rows 傳給 PTY。建立時先以 80×24 啟動 PTY；renderer 收到 id 後才建立並登記隱藏的 `TerminalView`，加入狀態並顯示格子，再以 `resize(true)` 將實際量測尺寸同步給 PTY。`LayoutResizer` 管理工具列高度與右側欄寬度、收合狀態，持久化在 renderer 的 `localStorage`。終端機剪貼簿快捷鍵與右鍵選單使用 xterm 的 selection、clipboard API 及 `Terminal.paste()`，沒有選取時 Ctrl+C 保留給 shell 中斷程序。

## 主題

`styles.css` 只有一份元件規則，顏色／圓角／邊框／版面尺寸全部是 CSS custom
property：`:root`（等同 `html[data-theme="dark"]`）是深色，
`html[data-theme="light"]` 與 `["warm"]` 只覆寫 token，沒有任何元件規則被複製第二遍。
極少數 token 表達不了的差異（淺色與暖色只在作用中那列顯示指示器）才用
`data-theme` 選擇器寫成兩行。

`renderer/theme.ts` 是另一半：`THEMES` 放三個主題的中文名稱與 xterm 的
`ITheme`（xterm 畫在 canvas 上，吃不到 CSS 變數，只能用 JS 給顏色），
`ThemeStore` 則是跟 `AppState` 同一個 Observer 寫法，多了持久化 ——
`Storage` 與「套用主題」的動作都從建構子注入，正式環境是 `window.localStorage`
與 `document.documentElement.dataset.theme`，測試傳假的，所以 vitest 的 node
環境不需要 DOM 就測得到（`test/theme.spec.ts`）。讀不到或讀壞的值一律退回深色。
`main.ts` 第一件事就是建立 `ThemeStore`，主題因此在第一次繪製前就套上；
每個 `TerminalView` 都訂閱它，換主題時更新自己的 `terminal.options.theme`。

## 已儲存連線 (ProfileStore)

`ProfileStore` 是 Repository，資料是 `join(app.getPath('userData'), 'profiles.json')`
這一個檔案，每次寫入都把整個陣列覆寫回去（設定檔數量是個位數，
不值得為了省 I/O 做增量寫入或快取）。

讀與寫是建構子注入的兩個函式 —— 正式環境由 `fileProfileStore(path)` 包上
`readFileSync` / `writeFileSync`，測試傳一個記憶體字串進去，所以
`test/profile-store.spec.ts` 不需要暫存目錄也不會有殘留檔案，
跟 `SessionLogger` 注入 `LogSinkFactory` 是同一個手法。

名稱是主鍵：前後空白去掉、區分大小寫、`save` 是 upsert（覆寫時保留原順序）。
`list()` 每次都重新讀檔，而且對壞資料很寬容 —— 檔案不存在、內容不是 JSON、
不是陣列、或某一筆缺名稱／類型，分別回傳空清單或跳過那一筆。
使用者是可以直接編輯這個檔案的，一個逗號打錯不該讓 app 開不起來。

renderer 端沒有第二份狀態：`AppState` 多存一份 `profiles`，
`profiles:changed` 一到就 `setProfiles()`，`ProfileListView` 跟
`SessionListView` 一樣訂閱同一個 `AppState` 重畫。
點一列時走的是 `main.ts` 裡同一個 `createSession()`。
兩個入口都共用相同流程：先以 80×24 建立 PTY，收到 id 後才建立並顯示 `TerminalView`，再將它量得的 cols/rows 同步給 PTY。

## 角色庫 (RoleLibrary + SettingsStore)

角色有兩種來源：內建那五個（`src/shared/roles.ts` 的 `ROLES`）與**角色庫** ——
使用者指的一個資料夾，裡面每個有 frontmatter 的 markdown 就是一個角色。
使用者看得到的說明在 [README 的「角色庫」](../README.md#角色庫)。

三層，每一層都只做一件事：

| 檔案 | 層 | 做什麼 |
| --- | --- | --- |
| `src/shared/role-file.ts` | 純函式 | `parseRoleFile(relPath, text, divisions?)`：frontmatter 取 `name` / `description` / `emoji`，`---` 之後的整篇就是 `systemPrompt`；沒有 frontmatter 或沒有 `name` 回 `null`。`parseDivisions(text)` 讀 `divisions.json`。**不碰檔案系統** |
| `src/main/role-library.ts` | Repository | `RoleLibrary.scan(dir)` / `rescan(dir)`：檔案系統走注入的兩個縫線（`listMarkdown`、`readDivisions`），跟 `ProfileStore` 同一個手法。`RoleService` 把「設定裡的資料夾」與「掃出來的角色」黏起來，就是那三個 IPC 頻道的內容 |
| `src/main/settings-store.ts` | Repository | `userData/settings.json`，目前只有 `rolesDir`；讀寫縫線與寬容度都跟 `ProfileStore` 一樣 |

掃描的規則：`integrations/`、`strategy/`、`examples/`、`scripts/` 與點開頭的資料夾
（agency-agents 拿這幾個放轉換輸出與劇本）、以及讀不出角色的檔案，一律進 `skipped`
而不丟例外 —— 使用者指到一個亂七八糟的資料夾時 app 還是活著的。
掃過的結果留在記憶體裡，換資料夾或按「重新掃描」才重讀（300 個檔案一趟磁碟不便宜）。

### RoleRegistry：main 這一側怎麼查角色

`RoleRegistry = () => readonly RoleInfo[]`，由 `RoleService.registry` 提供。
以前 `session-manager.ts` 與 `graph-compiler.ts` 直接呼叫 `findRole(id)`（只認得內建的五個），
現在改成注入這個縫線再用 `findRoleIn(registry(), id)`：

- **`SessionManager`**：建構子最後一個參數，預設 `builtinRegistry`，所以既有的單元測試
  不必為了一句 `systemPrompt` 去準備一個資料夾。
- **`compile()`**：`CompileDeps.roles`，同時餵給 `validateWorkflow(def, roles())`。
- **`WorkflowStore`**：建構子第三個參數。**只有 `save()` 用它**，`list()` 一律不驗角色 ——
  資料夾被搬走時定義還打得開、改得動。

renderer 那一側是 `AppState.roles`（開機是內建五個，`roles:list` 回來才接上角色庫），
`RolePickerDialog` 與所有貼角色標籤的 View 都看它。

## CLI 設定 (CliAuthStore + 金鑰縫線)

五支互動式 CLI（Claude / Codex / Antigravity / Muse / OpenCode）各自可以選「登入」或
「API 金鑰」。使用者怎麼選、以及加密後的金鑰，存在
`join(app.getPath('userData'), 'cli-auth.json')`。

`CliAuthStore` 跟 `ProfileStore` 是同一個手法的 Repository：整份讀進來、
整份覆寫回去，讀寫是建構子注入的兩個函式，對壞資料很寬容。多的只有第三個
縫線 `Cipher`：

```ts
export interface Cipher {
  encrypt(plain: string): string;
  decrypt(secret: string): string;
}
```

正式環境是 `safe-storage-cipher.ts`（Electron `safeStorage`，Windows 上是
DPAPI，加密結果轉成 base64 才落地），測試注入假的，所以
`test/cli-auth-store.spec.ts` 既不碰檔案系統也不需要 Electron 跑起來。
`safeStorage` 只在那一個檔案裡出現 —— 其他地方 import `electron` 會讓
Vitest 載不動。

金鑰只在 `secretFor(id)` 被解開，而且只有選了「API 金鑰」的那一支才給；
解不開（設定檔被搬到別台機器）就當成沒有金鑰，而不是讓工作階段開不起來。
`settings()` 回傳的 `CliAuthSetting` 只有 `hasKey: boolean`，
所以金鑰永遠不會經過 IPC 到 renderer。

### 注入是另一條縫線

`ShellFactory` 不知道金鑰存在哪裡，它只拿到一個函式：

```ts
export type CliSecrets = (id: CliId, baseShell: BaseShell) => CliInjection;
```

`cli-secrets.ts` 的 `cliInjection()` 是純函式（CLI → 環境變數名稱的對應表，
以及 OpenCode 的 `opencode -m <供應商>/<型號>`），`cliSecrets(store)` 只是
把它接上 `CliAuthStore`。`index.ts` 是唯一把兩者組起來的地方。

`ShellFactory.env()` 疊上這些變數時只有一個特例：`WSLENV` 是用冒號分隔的
清單，直接覆寫會蓋掉使用者自己設的項目，所以走 `mergeWslenv()` 合併。
Muse 跑在 WSL 基礎 shell 上時要靠它把 `META_API_KEY` 帶進 Linux 那一側。

### 登入流程

`cli:login` 不是什麼特別的機制：`ipc.ts` 用 `loginProfile(id)` 組出一個普通的
`ConnectionProfile`（例如 type `codex` + 啟動指令 `codex login`），交給
`SessionManager.create()`，回傳工作階段 id。它就出現在右側清單裡，
使用者在裡面把瀏覽器流程走完。

`ipc.ts` 記著哪些工作階段是登入用的；那一個結束時重跑一次
`probeCliAuth()`，把新的 `CliAuthStatus` 用 `cli:auth-changed` 推給 renderer。

### 探測五支 CLI

`probeCliAuth()` 仍然走 `IProcessSpawner`，五個行程同時問、任何一邊失敗只是
那一邊變成「無法判斷」。兩個新的比較特別：

- **Antigravity (`agy`)** 是原生 `.exe`（跟 `claude` 相同，不經 `cmd.exe`），跑 `agy usage --json` 確認 Google 帳號登入狀態。
- **Muse** 沒有「看登入狀態」的指令，所以是 `cmd.exe /c muse --version`
  先確認裝了沒有，再讀 `~/.config/muse/auth.json`（Windows 與 WSL 同一條
  相對路徑）判斷是帳號登入還是 API 金鑰。讀檔是另一條注入進來的
  `FileReader` 縫線 —— 為了讀一個檔案再開一個行程沒有意義。
  `muse logout` 之後檔案還在、`providers` 會變成空的，所以不能只看檔案在不在。
- **OpenCode** 看 `opencode auth list` 印的「N credentials」。它自己沒有憑證
  但 app 有替它存金鑰時一樣算「能用」——工作階段本來就會被注入那把金鑰。

### 畫面上以哪一個為準

晶片（與對話框裡那一列的狀態）在「選了 API 金鑰而且金鑰存得住」時一律寫
「API 金鑰」，其餘時候才用探測結果。理由是工作階段本來就是拿那把金鑰在跑，
CLI 自己的登入狀態不是實際會用的那一個。這段判斷是
`cli-status-view.ts` 的 `statusLabel()` / `statusUsable()`，兩個純函式。

## Agent 任務 (spike)

`ConnectionProfile` 的 `'agent'` 變體不是「開一個 shell」，而是「跑一次 CLI」：
`claude -p --output-format stream-json --verbose` 或 `codex exec --json`。
它是唯一**不經過 `ShellFactory`** 的型別。

```mermaid
flowchart LR
  SM[SessionManager] -->|AgentTask| R[IAgentRunner]
  R --> P[IProcessSpawner]
  P --> CLI["claude.exe / cmd.exe /c codex"]
  R -->|AgentEvent| APty[AgentRunPty]
  APty -->|IPtyProcess| SM
```

兩層 Adapter，各自解決一件事：

| 介面 | 為什麼存在 |
| --- | --- |
| **`IAgentRunner` / `IAgentRun`** (`main/agent-runner.ts`) | 把「CLI 的旗標、JSONL、Windows 的 `.cmd` shim」關在一個地方，對外只有 `start(task)` 與 `init / text / tool / result / error` 五種事件。行程本身再透過 `IProcessSpawner` 注入，所以解析器可以用 `FakeProcessSpawner` 加上 `test/fixtures/` 裡真的抓下來的 JSONL 測，一毛錢都不用花。 |
| **`AgentRunPty`** (`main/agent-run-pty.ts`) | 把事件流裝成 `IPtyProcess` 的樣子（`onData` 給格式化過的文字、`onExit` 給離開碼、`kill` 等於取消）。 |
| **`probeCliAuth`** (`main/cli-auth-probe.ts`) | 同一個 `IProcessSpawner` 的第三個用途：開機問一次 `claude auth status` 與 `codex login status`，把「訂閱還是 API 金鑰」變成 `CliAuthStatus`。判斷不出來、逾時、找不到執行檔都只是那一支變成「無法判斷」，不會 reject。解析與文字（`≈$0.091` 還是 `$0.091`）是 `shared/cli-auth.ts` 的純函式，main 與 renderer 共用。 |

**為什麼要繞回 `SessionManager`**：因為這樣「一次 agent 執行」在系統裡就是一個普通的
工作階段 —— 右側清單、切換、關閉、輸出紀錄、`session:data` / `session:exit`
全部不必為它改一行。`SessionManager` 只多知道一件事：agent 的 pty 不是 spawn 出來的。
代價是 `write()` / `resize()` 變成 no-op（spike 沒有追問的介面），
人要追問就按「接手」，用既有的 Claude / Codex 型別開一個真的互動式工作階段
（`claude --resume <session_id>`），那條路完全沒有動到。

`SessionInfo` 為此多了三個可選欄位：`cwd`（接手要用同一個目錄）、
`agentKind`（清單標籤要分 Claude / Codex）、`agentSessionId`（CLI 回報之後才會有，
有了「接手」按鈕才出現）。`agentSessionId` 是在執行中途才知道的，
所以 `SessionManager` 多了一個 `updated` 事件推給 renderer。

實測記錄與決策見 [`AGENT-SPIKE.md`](AGENT-SPIKE.md)。

## 工作流 (LangGraph)

Agent 任務是「跑一次」，工作流是「跑一串，中間可以分支、可以問人」。
規則只有一條：**每個工作流都跑在 LangGraph 上**，沒有自己寫的排程器。

```mermaid
flowchart LR
  Def["WorkflowDefinition<br/>(shared/workflow.ts，JSON)"] --> GC[GraphCompiler]
  GC --> SG["LangGraph StateGraph<br/>(compile 出來的)"]
  WS[WorkflowService] --> GC
  WS -->|invoke / Command resume| SG
  SG -->|checkpoint| JFS[JsonFileSaver]
  JFS --> Files["userData/workflow-runs/&lt;runId&gt;.json"]
  SG -->|agent 節點| R[IAgentRunner]
  SG -->|adoptAgentRun| SM[SessionManager]
  WS -->|changed / RunState| IPCLayer[ipc.ts]
```

| 元件 | 職責 |
| --- | --- |
| **`shared/workflow.ts`** | 定義的型別與 `validateWorkflow()`。純資料 + 純函式，是唯一的真相來源（畫布編輯器編輯的也是它，所以 schema 帶著節點 `position`）。 |
| **`main/workflow/graph-compiler.ts`** | 唯一知道 LangGraph 的地方：`compile(def, deps)` 把定義變成 `StateGraph`。節點 → `addNode`，`start` 的單一連線 → `addEdge`，有出口的節點 → `addConditionalEdges` + 只看 `lastPort` 的 router。 |
| **`main/workflow/json-file-saver.ts`** | `BaseCheckpointSaver` 的實作，一個執行一個 JSON 檔。 |
| **`main/workflow/workflow-service.ts`** | Observer，跟 `SessionManager` 同一個寫法。`start` / `resume` / `cancel` / `list`，以及 `RunState` 的持久化。 |
| **`main/workflow/templates.ts`** | 內建範本。就是一份 `WorkflowDefinition`，沒有第二套格式。 |

### 為什麼是 LangGraph 而不是自己寫迴圈

[`AGENT-SPIKE.md`](AGENT-SPIKE.md) 第 9 節說「要到分支、平行、人工介入節點才值得付
LangGraph 的抽象成本」。內建範本同時要**分支**（審查 PASS / FAIL）、**迴圈**
（修正 → 再審查，有次數上限）與**人工介入**（批准），三樣都齊了。真正省下來的是
「中斷之後怎麼接回去」：`interrupt()` + checkpointer 讓 app 關掉再開還能從批准那一步
繼續，這件事自己寫會是一整套狀態機序列化。

### 狀態

圖的狀態是 `Annotation.Root` 的四個 channel：`outputs`（節點輸出，reducer 是合併）、
`attempts`（合併）、`lastPort`（合併）、`totalCostUsd`（相加）。
提示樣板 `{{節點id.text}}` 就是從 `outputs` 代入的。

畫面看到的是另一份 `RunState`（`WorkflowService` 維護）。分開是刻意的：
圖的狀態要等超步結束才看得到，但畫面要馬上知道「哪個節點正在跑、開了哪個工作階段」，
所以編排層在節點開始／結束時透過注入的 `NodeReport` 回報。

### 一個節點怎麼變成工作階段

`agent` 節點用既有的 `IAgentRunner` 開一次 CLI 執行，然後把那個 `IAgentRun`
交給 `SessionManager.adoptAgentRun()`，包成 `AgentRunPty` 收編成一個普通的工作階段
（名字是「<工作流> · <節點>」）。所以右側清單、切換、關閉、輸出紀錄、**接手**
全部不必為工作流改一行 —— 跟 Agent 任務走的是同一條路，只是「誰開的執行」不同：

| 入口 | 誰開 `IAgentRun` | 怎麼進 SessionManager |
| --- | --- | --- |
| Agent 任務（對話框） | `SessionManager` 自己（`startAgent`） | `create()` |
| 工作流的 agent 節點 | `GraphCompiler` 的節點函式 | `adoptAgentRun()` |

兩條路共用抽出來的 `register()`（掛事件、收進清單）與 `watchAgentSessionId()`
（CLI 回報 session id 之後推 `updated`，「接手」按鈕才出現）。

renderer 那邊因此多一件事：工作流的工作階段不是 `createSession()` 開的，
所以 `syncTerminals()` 第一次在清單裡看到它時要補一個 `TerminalView`
（`adoptTerminal`）。`createSession()` 進行中時不補 —— 那時 `state` 裡已經有一個
「檢視還沒認領 id」的工作階段，補下去會變成同一個 id 兩個檢視。

### 中斷與持久化

`approval` 節點呼叫 `interrupt({ question })`：LangGraph 丟出 `GraphInterrupt`，
整張圖停住，`invoke` 的回傳值帶著 `__interrupt__`。人按批准／退回時，
`resume()` 用 `new Command({ resume: { approved } })` 再 `invoke` 一次。

> `resume` 的值一定要是**真值**：`mapCommand` 用 `if (cmd.resume)` 判斷，
> 傳 `false` 會被當成空輸入丟 `EmptyInputError`。所以送的是 `{ approved }` 物件。

`JsonFileSaver` 寫法照 `MemorySaver`（同一組 storage / writes 結構），差別是
換成一個 thread 一個檔案，而且序列化後的位元組會再 `JSON.parse` 一次存成巢狀物件，
所以 checkpoint 檔是看得懂的 JSON —— 跟 `profiles.json` 同一個態度。
**刻意不用 better-sqlite3**：原生模組會把 `electron-builder` 的 `npmRebuild: false`
那條路弄斷（見 README 的「打包成執行檔」）。

執行清單的摘要另外存在 `userData/workflow-runs.json`，連定義與參數一起存 ——
重開之後要重新編譯出圖才接得下去。「執行中」的執行接不回去（CLI 行程已經沒了），
開機時會被標成失敗。

### 相依套件與打包

`@langchain/langgraph@1.4.14` 有 CJS entry（`dist/index.cjs`），所以
`externalizeDepsPlugin()` 把它留成 `require()` 就能用，**不必**排除外部化讓 Vite
打進 bundle。`@langchain/langgraph-checkpoint` 同理；`@langchain/core` 與 `zod`
是 peer，只被型別引用，一起釘成精確版本。

但那個 `require()` 一次要 **1.6 秒**（大頭是 checkpoint 連著拉進來的
`@langchain/core`），而開機十之八九不會馬上跑工作流 —— 所以主行程改成用到才載：
[`graph-compiler.ts`](../src/main/workflow/graph-compiler.ts) 的 `loadLangGraph()`
與 [`workflow-service.ts`](../src/main/workflow/workflow-service.ts) 的
`lazyCheckpointSaver()` 都是 `import()`，第一次真的要編譯圖（或接續）時才載，
載過就留著；`compile()` 因此是 `async`。打包後 `out/main/index.js` 的頂端不再有
`require("@langchain/…")`，`json-file-saver` 被切成 `out/main/chunks/` 底下的獨立
chunk（`files: out/**/*` 照樣包得到）。視窗出現的時間因此從 3.1 秒降到 1.6 秒。

## IPC 契約

頻道名稱與 payload 型別都定義在 `src/shared/ipc.ts`，三邊共用同一份。

renderer → main（`ipcMain.handle`，全部回傳 Promise）：

| 頻道 | 參數 | 回傳 |
| --- | --- | --- |
| `session:create` | `{ profile, cols, rows }` | `SessionInfo` |
| `session:write` | `{ id, data }` | — |
| `session:resize` | `{ id, cols, rows }` | — |
| `session:close` | `id` | — |
| `session:list` | — | `SessionInfo[]` |
| `session:start-log` | `id` | 紀錄檔路徑 |
| `session:stop-log` | `id` | — |
| `profiles:list` | — | `SavedProfile[]` |
| `profiles:save` | `SavedProfile` | — |
| `profiles:remove` | `name` | — |
| `workflow:list` | — | `WorkflowInfo[]`（內建範本 + 自訂） |
| `workflow:get` | `id` | `WorkflowDefinition \| undefined` |
| `workflow:save` | `WorkflowDefinition` | — （不合法就 reject） |
| `workflow:delete` | `id` | — |
| `workflow:start` | `{ workflowId, params, maxTotalCostUsd? }` | `runId` |
| `workflow:resume` | `{ runId, approved }` | — |
| `workflow:cancel` | `runId` | — |
| `workflow:runs` | — | `RunState[]` |
| `cli:auth` | — | `CliAuthStatus`（開機探測一次；登入流程跑完會換成新的一份） |
| `cli:settings` | — | `Record<CliId, CliAuthSetting>`（只有 `hasKey`，沒有金鑰） |
| `cli:save-setting` | `{ id, mode, apiKey?, provider?, model? }` | 更新後的整份設定（不合法就 reject） |
| `cli:clear-key` | `CliId` | 更新後的整份設定 |
| `cli:login` | `CliId` | 跑登入指令那個工作階段的 id（OpenCode 會 reject） |
| `roles:list` | — | `RolesResult`（內建 + 角色庫、資料夾、略過的檔案；掃過就給快取那一份） |
| `roles:rescan` | — | `RolesResult`（一定重讀） |
| `roles:set-dir` | `{ dir }` | `RolesResult`（存起來再重掃；目錄不存在就 reject） |
| `roles:pick-dir` | — | 使用者挑的路徑，取消時是 `null`（Electron 原生的選資料夾對話框） |

main → renderer（`webContents.send`）：

| 頻道 | payload | 何時送 |
| --- | --- | --- |
| `session:data` | `{ id, data }` | pty 有輸出 |
| `session:exit` | `{ id, exitCode }` | pty 結束 |
| `session:changed` | `SessionInfo[]` | 建立、關閉、結束、紀錄狀態改變、agent 回報 session id |
| `profiles:changed` | `SavedProfile[]` | 儲存或刪除設定檔之後 |
| `workflow:changed` | `RunState[]` | 執行開始／節點進度／等待批准／收尾 |
| `cli:auth-changed` | `CliAuthStatus` | 登入用的工作階段結束、重探完之後 |

`ipc.ts` 只做轉接，沒有商業邏輯；所以「IPC 沒被測試」不代表邏輯沒被測試。

### 建立工作階段的順序

目前流程是：renderer 先呼叫 `createSession(profile, 80, 24)`，由 main 建立 PTY 並回傳工作階段 id；收到 id 後才建立 `TerminalView` 並綁定輸入與 resize 回呼。renderer 將檢視加入狀態並顯示後，以 xterm 的 `FitAddon` 量測可見格子，再用 `resize(true)` 把實際 cols/rows 同步給已啟動的 PTY。

另外 `session:changed`（`webContents.send`）與 `session:create` 的回覆
（`ipcMain.handle` 的 Promise）走的是不同的佇列，**兩邊都可能先到**：

- `session:changed` 先到：`terminals` 還沒有這個 view，所以 renderer 拿到 id 之後
  要再 `syncTerminals()` 一次。
- 回覆先到：`state.sessions` 還沒有這個 id，`syncTerminals()` 會把剛建好的 view
  當成殘留清掉。所以 renderer 拿到 `SessionInfo` 之後會先把它塞進 `AppState`
  （下一個 `session:changed` 會覆寫，內容一樣）。
- 同理，`session:data` 也可能比回覆先到（agent 任務的第一行標題就是同步發出的），
  所以 renderer 有一個 `pendingData`：認領不到 id 的輸出先存著，
  `TerminalView` 一登記就補寫進去。

工作流的節點**不走這條路**：那個工作階段是 main 自己開的，renderer 從
`session:changed` 才第一次看到它。`syncTerminals()` 因此會替沒有檢視的
工作階段補一個（`adoptTerminal`），`pendingData` 同樣會補寫進去。
補的條件是「目前沒有 `createSession` 在進行中」—— 進行中的那個已經有一個
還沒認領 id 的檢視，補下去會變成同一個 id 兩個檢視。

## TDD 縫線（fakes）

| 被測單元 | 注入的假物件 | 檔案 |
| --- | --- | --- |
| `ShellFactory` | 假的 `ExecutableResolver`（回傳 `RESOLVED(name)`）與假的 `CliSecrets` | `test/shell-factory.spec.ts`、`test/cli-secrets.spec.ts` |
| `SessionManager` | `FakePtySpawner` / `FakePty`、同步版的 `Scheduler`，以及假的 `exists`（agent 任務的工作目錄存不存在） | `test/fakes/fake-pty.ts` |
| `SessionLogger` | 假的 `LogSinkFactory` 與固定時鐘 | `test/session-logger.spec.ts` |
| `ProfileStore` | 假的讀／寫函式（記憶體裡的一個字串） | `test/profile-store.spec.ts` |
| `CliAuthStore` | 同上，再加一個假的 `Cipher`（不必真的呼叫 `safeStorage`） | `test/cli-auth-store.spec.ts` |
| `cliInjection` / `mergeWslenv` | 不需要（純函式） | `test/cli-secrets.spec.ts` |
| `AppState` | 不需要（純資料） | `test/app-state.spec.ts` |
| `ThemeStore` | 假的 `Storage`（兩個方法）與假的 `apply` | `test/theme.spec.ts` |
| 各 `Command` | `FakeTerminal` / `FakeClipboard` / `FakeInputPanel` + `vi.fn()` 的 api | `test/commands.spec.ts` |
| `validateProfile` | 不需要（純函式） | `test/validate-profile.spec.ts` |
| `ClaudeCodeRunner` / `CodexRunner` | `FakeProcessSpawner` + `test/fixtures/*.jsonl`（真的跑出來的輸出） | `test/agent-runner.spec.ts` |
| `AgentRunPty` | `FakeAgentRun` | `test/agent-run-pty.spec.ts` |
| `parseClaudeAuth` / `parseCodexAuth` / `parseMuseAuth` / `parseOpencodeAuth` / `validateCliSetting` / `usageLabel` | 不需要（純函式，餵真的 CLI 輸出） | `test/cli-auth.spec.ts` |
| `probeCliAuth` | `FakeProcessSpawner` + 假的 `FileReader`（Muse 的憑證檔）+ `vi.useFakeTimers()`（逾時那條） | `test/cli-auth-probe.spec.ts` |
| `validateWorkflow` | 不需要（純函式） | `test/workflow.spec.ts` |
| `GraphCompiler` | `ScriptedRunner` / `FakeSessions` / `ManualTimers` + `MemorySaver` | `test/fakes/fake-workflow.ts` |
| `JsonFileSaver` | 真的暫存目錄（`mkdtempSync`），另一半是注入的 `SaverFs` | `test/json-file-saver.spec.ts` |
| `WorkflowService` | 同上三個 + 記憶體字串當 `workflow-runs.json`，加上假的 `exists`（啟動參數的工作目錄） | `test/workflow-service.spec.ts` |
| `WorkflowStore` | 假的讀／寫函式（記憶體裡的一個字串） | `test/workflow-store.spec.ts` |

工作流這一層刻意**用真的 LangGraph 測**（`MemorySaver` 或真的 `JsonFileSaver`）：
要驗的正是「編譯出來的圖真的會這樣走」，換成假的圖就什麼都沒測到。
花錢的那一端（CLI）才是假的 —— `ScriptedRunner` 依呼叫順序回答，
所以分支、迴圈、逾時、用量上限、中斷與接續全部測得起來，一毛錢都不用花。
`ManualTimers` 讓「逾時」不必真的等十分鐘。

原則：**不測 node-pty 和 xterm.js 本身**，只測自己包在它們外面的邏輯。
真正會碰到它們的地方（`NodePtySpawner`、`TerminalView`）刻意寫得很薄，
由 `e2e/smoke.spec.ts` 這個 Playwright 測試涵蓋。

`Scheduler` 這個縫線的存在理由：Claude / Codex 的啟動指令要等 shell 起來才送
（否則會被還沒開始讀 stdin 的 shell 吃掉），正式環境是 `setTimeout(600ms)`，
測試注入同步執行讓斷言是決定性的。

## Windows 上的注意事項

- **WSL 的工作目錄走 `--cd` 而不是 spawn 的 `cwd`**：使用者填的通常是
  Linux 路徑，拿去當 Windows 行程的 cwd 會失敗。
- **SSH 刻意不加 `-batch`**：主機金鑰確認之類的提示要能顯示在終端機裡讓使用者回答。
- **SSH 要加 `-no-antispoof`**：ConPTY 下 plink 會多一道
  `Access granted. Press Return to begin session.`，並把使用者輸入的第一行整個
  吃掉當成那個 Return。細節見 README 的「SSH 連線」。
- **已結束的 pty 不能碰**：node-pty 的 Windows 後端在行程結束後呼叫
  `resize()` 會丟 `Cannot resize a pty that has already exited`，
  而且是從非同步回呼裡丟的，`ipcMain.handle` 攔不到，會變成主行程的錯誤對話框。
  因此 `SessionManager` 只把 `write` / `resize` 轉給 `running` 的工作階段，
  `NodePtySpawner` 再多一層 `exited` 旗標與 try/catch。
- **FitAddon 在容器隱藏時會量出 0 或 NaN**，這種尺寸同樣不能送進 conpty，
  `SessionManager.resize()` 會擋掉。
- **關窗之後 pty 的 exit 事件才會送達**，那時 `webContents` 已經銷毀，
  所以 `main/index.ts` 在 `closed` 時把 `win` 設回 `null` 並檢查 `isDestroyed()`。
- **關閉工作階段時 stderr 可能出現 `AttachConsole failed`**：這是 node-pty 自己
  fork 出來的 `conpty_console_list_agent.js` 在 shell 已經結束時印的，
  屬於 node-pty 內部的清理步驟，不是本專案的例外。
  `WindowsPtyAgent.kill()` 是**同步**呼叫 `_ptyNative.kill()` 的，
  不依賴那個 agent，所以 shell 仍會被正常終止（已實測沒有殘留行程）。
  純粹是雜訊，不影響功能。
