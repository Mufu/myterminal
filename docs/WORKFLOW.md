# 工作流

把「跑一次 agent」串成「跑一串 agent，中間可以分支、可以問人」。

工作流程式可用 `npm run dev:workflow` 獨立啟動，Windows 建置使用 `npm run dist:workflow`。首次啟動會匯入舊版資料，之後使用 `%APPDATA%\myterminal-workflow`。畫布上的節點輸出與接手操作會在工作流程式內開啟終端。

雙擊節點方框可開啟設定視窗。雙擊「開始」後，可填完整的根目錄或使用「瀏覽…」選擇資料夾。新工作流預設以 `{{params.cwd}}` 在每次執行時指定根目錄。

Agent 的工作目錄留空時使用根目錄。填相對路徑（例如 `packages/app`）會從根目錄往下找。以完整路徑指定時，也須位於根目錄內。執行時會檢查目錄連結解析後的位置。既有工作流可以從「開始」節點補設根目錄。

**每一個工作流都跑在 LangGraph 上**（`@langchain/langgraph`）。這裡沒有自己寫的
排程器：`GraphCompiler` 把一份 JSON 定義編譯成真的 `StateGraph`，節點之間怎麼走、
狀態怎麼合併、中斷之後怎麼接回去，全部是 LangGraph 的工作。

內建範本八份（見下面的[內建範本](#內建範本)），加上一張 **LabVIEW 風格的拖拉畫布**
（見下面的[畫布編輯器](#畫布編輯器)）——
畫布編輯的就是下面這份 JSON，所以 schema 一開始就帶著節點座標。

## JSON schema（version 1）

型別定義在 [`src/shared/workflow.ts`](../src/shared/workflow.ts)。

```ts
type WorkflowDefinition = {
  version: 1;
  id: string;
  name: string;
  description?: string;      // 一句話說明，執行對話框會顯示；選填
  params?: WorkflowParamDef[];          // 執行時要填的欄位；沒寫就是 task ＋ cwd
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
};

type WorkflowParamDef = {
  name: string;              // {{params.<name>}} 用的識別字：英文或底線開頭
  label: string;             // 執行對話框上那一行字
  kind: 'text' | 'multiline' | 'directory';
  required: boolean;
  default?: string;          // 欄位的預設值
  hint?: string;             // 欄位的 placeholder
};

type WorkflowNode = {
  id: string;
  type: 'start' | 'end' | 'agent' | 'condition' | 'approval';
  label: string;              // 畫面上與畫布上顯示的名字
  position: { x: number; y: number };   // 畫布上的位置
  config?: ...;               // 依 type 而定，舊版 start 可省略，end 無設定
};

type WorkflowEdge = {
  from: string;
  to: string;
  port?: 'ok' | 'fail' | 'yes' | 'no' | 'approved' | 'rejected';
};
```

各型別的 `config`：

| type | config | 出口 (port) |
| --- | --- | --- |
| `start` | `{ rootDir }` | 一條沒有名字的連線 |
| `end` | — | 沒有出口 |
| `agent` | `{ kind, prompt, cwd?, permission?, role?, resumeFrom?, maxAttempts?, timeoutSec? }` | `ok` / `fail` |
| `condition` | `{ source, rule }` | `yes` / `no` |
| `approval` | `{ question }` | `approved` / `rejected` |

`agent.config`：

| 欄位 | 說明 |
| --- | --- |
| `kind` | 五支 CLI 之一，走的是 Agent 任務那條既有的 `IAgentRunner`（見下面的表） |
| `prompt` | 樣板，見下面的「樣板」 |
| `cwd` | 支援樣板。有根目錄的工作流可留空以繼承根目錄，或填相對子目錄。執行節點時會檢查目錄存在及所在位置 |
| `permission` | `readonly` / `edit` / `full`（見下表）。省略就是 `readonly` |
| `role` | 角色 id，見下面的「角色」。省略就沒有前置指示 |
| `resumeFrom` | 某個節點的 id：用那個節點的 CLI session 接續對話（見下表的「接續」） |
| `maxAttempts` | 這個節點最多跑幾次（迴圈用），預設 3。超過就把整個執行標成失敗並收尾 |
| `timeoutSec` | 單一次執行的上限，預設 600。超過就取消 CLI，這個節點算失敗 |

`kind` 可以是五支 CLI 的任何一支。`permission` 三檔在各家的對應
（[`agent-runner.ts`](../src/main/agent-runner.ts)）：

| `kind` | `readonly` | `edit` | `full` |
| --- | --- | --- | --- |
| `claude` | `--permission-mode plan` | `--permission-mode acceptEdits` | `--permission-mode bypassPermissions` |
| `codex` | `--sandbox read-only` | `--sandbox workspace-write` | `--sandbox danger-full-access` |
| `agy` | `--mode plan` | `--mode accept-edits` | `--dangerously-skip-permissions` |
| `muse` | `--approval-mode untrusted --disable-write` | `--approval-mode never` | `--approval-mode never` |
| `opencode` | `--agent plan`（內建的唯讀 agent） | 不帶 `--agent`（預設 `build`） | `--auto` |

（`codex exec resume` 沒有 `--sandbox`，接續時一律用 `-c sandbox_mode="…"` 覆寫；
muse 只有「擋掉」與「全部放行」兩檔，所以 `edit` 與 `full` 是同一條。）

`resumeFrom` 與接手在各家的對應：

| `kind` | 接續 | 接手（互動式） |
| --- | --- | --- |
| `claude` | `--resume <id>` | `claude --resume <id>` |
| `codex` | `exec resume <id>` | `codex resume <id>` |
| `agy` | `--resume <id>` | `agy --resume <id>` |
| `muse` | `--session-id <uuid>` | `muse resume <uuid>` |
| `opencode` | `--session <id>` | `opencode --session <id>` |

**接手會帶著那次任務的權限。** 工作階段身上記著它是用哪一檔跑的
（`SessionInfo.permission`，來自 agent 任務的設定或節點的 `AdoptSpec`），
本來就是 `full` 跑出來的，接手開的互動式 CLI 也補上同一個旗標
（`claude --resume <id> --dangerously-skip-permissions`、
`codex resume <id> --sandbox danger-full-access`、
`agy --resume <id> --dangerously-skip-permissions`、
`muse resume <id> --approval-mode never`、`opencode --session <id> --auto`）——
不然接過去第一件事（例如「把測試跑完」）又被權限擋住。
唯讀與可修改檔案不補旗標，用 CLI 自己的互動式預設；
沒記到權限的舊工作階段當成唯讀。右側清單上，`full` 跑出來的那一列
在類型標籤旁邊多一個「完全放行」標記。

#### 為什麼需要 `full`

**無介面的 `claude` 在 `acceptEdits` 下改得了檔案，卻擋掉 Bash 指令。**
2026-09-17 在這台機器上實測：`claude -p --permission-mode acceptEdits` 跑
`git --version` 與 `npm --version` 都進了結果的 `permission_denials`，
只有 `echo` 這種擺明無害的過得去 —— 也就是說工程師 / 測試工程師節點
「實作完要跑測試」那一句做不到。

`full` 走 `--permission-mode bypassPermissions`，同一台機器上實測過：
同一句話真的執行了 `git --version`，`permission_denials` 是空的。
代價是**那一次執行什麼指令都擋不住**，所以：

- 內建範本一律不用 `full`，要開是自己在畫布上選。
- 選了 `full` 的節點，終端機的任務標頭會多一個 `[完全放行]`，
  畫布上的「開終端機並啟動 <CLI>」也會補上
  `--dangerously-skip-permissions`（codex `--sandbox danger-full-access`、
  muse `--approval-mode never`、opencode `--auto`）。

不想整個放行時的替代做法（**文件上的說法**）：在**目標專案**的
`.claude/settings.json` 裡把要跑的指令列進 `permissions.allow`，
無介面的 claude 在 `acceptEdits` 下就會放行它們，只開「跑測試」這一條：

```jsonc
{ "permissions": { "allow": ["Bash(npm test:*)", "Bash(npx tsc:*)"] } }
```

**但有一個坑（2026-09-17 實測）**：那個專案沒有被信任過時，這份 allow
整個會被忽略 —— claude 印

```
Ignoring 1 permissions.allow entry from .claude/settings.json:
this workspace has not been trusted.
```

然後照樣擋掉 `git --version`。所以這條路只有在「那個目錄先用互動式
claude 開過一次、按過信任」之後才算數；在被信任的專案裡真的會放行，
這一半還沒在這台機器上驗過。

四支的實測記錄（命令、事件形狀、哪些驗過哪些沒有）在
[`AGENT-SPIKE.md`](AGENT-SPIKE.md)。

`condition.rule` 目前兩種：`{ type: 'lastLineEquals', value }`（只看 `source` 節點輸出的
最後一行）與 `{ type: 'regex', pattern }`（整段比對）。

### 角色

角色是**一段可以重複用的系統提示前言**，加上一個預設的權限。
來源有兩種：**內建**的五個（寫在 [`src/shared/roles.ts`](../src/shared/roles.ts)，改一次全部生效）
與**角色庫**（使用者指的一個資料夾，見下面）。

| `role` | 名稱 | 做什麼 | `permission` 預設 |
| --- | --- | --- | --- |
| `pm` | 產品經理 | 把需求拆成可驗收的工作項目，不寫程式 | `readonly` |
| `architect` | 架構師 | 設計模組邊界與介面、說明取捨，不實作細節 | `readonly` |
| `coder` | 工程師 | 依指示實作、跑測試，最後摘要改了哪些檔案 | **`edit`** |
| `tester` | 測試工程師 | 撰寫並執行測試，回報失敗的測試與原因 | **`edit`** |
| `reviewer` | 審查者 | 只審查不修改，最後一行輸出 `PASS` 或 `FAIL` | `readonly` |

怎麼送給 CLI（[`agent-runner.ts`](../src/main/agent-runner.ts)）：

- **claude**：多一組 `--append-system-prompt <前置指示>`，排在 `--resume` 前面。
- **codex**：沒有對應的旗標，所以前置指示接在提示前面（`<前置指示>

<提示>`）
  一起走 stdin。

`permission` 的預設值只是**對話框上的方便**：在「Agent 任務」裡換角色時，
「權限」會跟著跳到那個角色的預設值，之後還是可以自己改。
節點的 `permission` 是定義裡寫死的，角色不會覆寫它。
要跑測試的角色（工程師、測試工程師）預設只到 `edit`，跑不了測試 ——
真的要跑就自己把那個節點改成 `full`，理由見上面的「為什麼需要 `full`」。

#### 角色庫

`role` 的值是 `lib:` 開頭時就是角色庫的角色：`lib:<相對路徑（去掉 .md）>`，
例如 `lib:engineering/code-reviewer`。使用者的角色資料夾裡每一個有 frontmatter 的
markdown 就是一個 —— `---` 之後的整篇就是 `systemPrompt`，`defaultPermission`
一律是最保守的 `readonly`。怎麼設、檔案格式與 token 成本見
[README 的「角色庫」](../README.md#角色庫)。

三個角色庫的檔案：

| 檔案 | 做什麼 |
| --- | --- |
| [`src/shared/role-file.ts`](../src/shared/role-file.ts) | 純函式：一個 markdown 讀成 `RoleInfo`（沒有 frontmatter 或沒有 `name` 就回 `null`），以及讀 `divisions.json` |
| [`src/main/role-library.ts`](../src/main/role-library.ts) | 掃資料夾（檔案系統走注入的縫線）、快取、`RoleService`（設定裡的資料夾 + 掃出來的角色），以及 `RoleRegistry` 這個查角色的縫線 |
| [`src/main/settings-store.ts`](../src/main/settings-store.ts) | `userData/settings.json`，目前只存 `rolesDir` |

#### 角色不存在時

`validateWorkflow(def, roles?)` 的第二個參數是**目前那份角色清單**（內建 + 角色庫）：

- **給了**：`role` 一定要在裡面。內建的報 `節點 <id> 的角色不存在：<role>`，
  角色庫的報 `節點 <id> 的角色不存在：<role>（角色庫裡找不到，確認角色資料夾）` ——
  資料夾被搬走 / 檔案改名時看得出是哪裡的問題。
- **省略**：`lib:` 的 id 只驗語法。讀檔（`WorkflowStore.list()`）時角色庫可能還沒掃，
  那時不該把使用者存好的定義判成不合法 —— 定義照樣載得進畫布，改得動也看得到。

renderer 傳的是 `AppState.roles`，main 傳的是 `RoleService.registry()`。
`RunNodeState` 也複製一份 `role`，右側清單才貼得出那個標籤。

### 樣板

`prompt` 與 `cwd` 會先代入再送出去，只有兩種變數：

| 寫法 | 代入 |
| --- | --- |
| `{{<節點id>.text}}` | 那個節點的輸出文字 |
| `{{params.<名稱>}}` | 啟動時填的參數（見下面的「啟動參數」；範本是 `task` 與 `cwd`） |

找不到的來源代空字串；看不懂的樣板原樣留著。**沒有其他變數、沒有運算式**。

### 啟動參數

**一份工作流自己決定執行時要填哪些欄位。** `params` 沒寫的定義（所有舊的 JSON）
一律當成下面這兩個 —— `paramsOf(def)` 回傳的就是它：

| `name` | `label` | `kind` | `required` | 備註 |
| --- | --- | --- | --- | --- |
| `task` | 任務 | `multiline` | 是 | 要 agent 做什麼 |
| `cwd` | 工作目錄 | `directory` | 是 | agent 會在這裡修改檔案 |

`kind` 決定執行對話框上那個欄位長什麼樣，也決定它會不會被當成路徑檢查：

| `kind` | 欄位 | 其他 |
| --- | --- | --- |
| `text` | 單行輸入框 | — |
| `multiline` | 四行的 textarea | — |
| `directory` | 單行輸入框 | 記得上一次填的值；執行前檢查目錄存不存在 |

欄位的 id 是 `#w-task`、`#w-cwd`（這兩個一直都是這個名字），其餘是 `#w-param-<名稱>`。
`default` 會先填進去，`hint` 是 placeholder。目錄參數記著上一次填的值
（`cwd` 跟[手動操作](#手動操作自己在節點的工作目錄裡下-prompt)的工作目錄對話框共用同一個，
其餘存在 `myterminal.lastParam.<名稱>`）。

畫布上**沒有選任何節點**時，右側面板就是這份工作流的「啟動參數」編輯器：
一個參數六列（名稱、標籤、型別、必填、預設、提示）加一顆「刪除」，最下面是「＋ 加一個參數」。
節點的提示欄位下面那一行「可用 …」也跟著宣告的參數走。

### 內建範本

八份，寫死在 [`templates.ts`](../src/main/workflow/templates.ts)，跟自訂工作流同一種格式。
每一份都只吃 `{{params.task}}`（任務）與 `{{params.cwd}}`（工作目錄）兩個啟動參數
（`params` 明寫出來，畫布的「啟動參數」面板才看得到），
節點的提示只寫「這一步要做什麼」，職責與語氣交給[角色](#角色)。
被條件看的節點，提示最後一定有一句「最後一行只輸出 X 或 Y」，
迴圈一律是 `resumeFrom` ＋ `maxAttempts: 3`。

| id | 名稱 | 節點 | 做什麼 | 順利時幾次 CLI |
| --- | --- | --- | --- | --- |
| `implement-review-approve` | 實作 → 審查 → 批准 | 7 | 工程師做、審查者看、停下來讓你決定要不要保留 | 2 |
| `software-dev` | 軟體開發：需求 → 設計 → 實作 → 測試 → 審查 | 13 | 產品經理拆驗收清單 → 架構師設計 → **批准設計** → 實作 → 補測試 → 審查 → **批准變更** | 5 |
| `bug-fix` | 修 bug：重現 → 修正 → 驗證 → 審查 | 10 | 先寫一個會失敗的測試重現 bug，再修到它會過、審查、批准；重現不出來就停在「無法重現」那個結束節點 | 3 |
| `code-review` | 程式碼審查（唯讀） | 3 | 只看不改：審查指定的範圍或目前工作目錄的變更，依嚴重度列出問題與檔案行號。沒有批准節點 | 1 |
| `write-tests` | 補測試 | 9 | 測試工程師補測試跑到綠（只能改測試），審查者確認那些測試有意義、沒有為了變綠改產品碼 | 2 |
| `refactor` | 重構：方案 → 批准 → 執行 → 測試 | 11 | 架構師提方案與風險 → **批准方案** → 只改結構不改行為 → 跑既有測試 → 審查 → 批准 | 4 |
| `plan-only` | 需求分析（只規劃不動碼） | 4 | 兩個唯讀節點：拆工作項目與待釐清的問題，再給實作順序與要動的檔案。一個檔案都不會動 | 2 |
| `cross-review` | 交叉審查：Claude 實作，Codex 審查 | 7 | 實作是 `claude`、審查是 `codex`，換一雙眼睛看。**兩支 CLI 都要先登入** | 2 |

「順利時幾次 CLI」是一路沒有被打回票的次數；審查或測試每被打回一次，
就多一次「修正」再加上重跑那個節點。批准節點不呼叫 CLI。

排版的慣例：主列在 `y=0`、水平間距 180，回頭的那一排（修正節點）在 `y=160`。
`test/templates.spec.ts` 會擋住座標撞在一起、條件來源或 `resumeFrom` 指錯人、
以及編不起來的範本。

### 例子

內建範本「實作 → 審查 → 批准」（完整版在
[`src/main/workflow/templates.ts`](../src/main/workflow/templates.ts)）：

```jsonc
{
  "version": 1,
  "id": "implement-review-approve",
  "name": "實作 → 審查 → 批准",
  "nodes": [
    { "id": "start", "type": "start", "label": "開始", "position": { "x": 0, "y": 0 } },
    { "id": "implement", "type": "agent", "label": "實作", "position": { "x": 180, "y": 0 },
      "config": { "kind": "claude", "prompt": "{{params.task}}", "cwd": "{{params.cwd}}",
                  "permission": "edit" } },
    { "id": "review", "type": "agent", "label": "審查", "position": { "x": 360, "y": 0 },
      "config": { "kind": "claude", "permission": "readonly", "cwd": "{{params.cwd}}",
                  "prompt": "審查目前工作目錄的變更是否完成「{{params.task}}」，最後一行只輸出 PASS 或 FAIL" } },
    { "id": "check", "type": "condition", "label": "檢查", "position": { "x": 540, "y": 0 },
      "config": { "source": "review", "rule": { "type": "lastLineEquals", "value": "PASS" } } },
    { "id": "approve", "type": "approval", "label": "批准", "position": { "x": 720, "y": 0 },
      "config": { "question": "要保留這次的變更嗎？" } },
    { "id": "fix", "type": "agent", "label": "修正", "position": { "x": 540, "y": 160 },
      "config": { "kind": "claude", "permission": "edit", "cwd": "{{params.cwd}}",
                  "prompt": "審查意見如下，請修正：{{review.text}}",
                  "resumeFrom": "implement", "maxAttempts": 3 } },
    { "id": "end", "type": "end", "label": "結束", "position": { "x": 900, "y": 0 } }
  ],
  "edges": [
    { "from": "start", "to": "implement" },
    { "from": "implement", "to": "review", "port": "ok" },
    { "from": "review", "to": "check", "port": "ok" },
    { "from": "check", "to": "approve", "port": "yes" },
    { "from": "check", "to": "fix", "port": "no" },
    { "from": "fix", "to": "review", "port": "ok" },
    { "from": "approve", "to": "end", "port": "approved" }
  ]
}
```

**沒有連線的出口就是「到此為止」**：上面 `implement` / `review` / `fix` 的 `fail`
與 `approve` 的 `rejected` 都沒有連線，走到那裡整個執行就結束。因為沒有走到
`end` 節點，狀態是「失敗」，原因寫在 `RunState.error` 裡 —— 只有 `rejected`
（人按了「退回」）例外，那是「已退回」，不是壞掉，所以沒有 `error`。

### 驗證

`validateWorkflow(def)` 回傳錯誤訊息陣列（空陣列代表合法），十五條規則：

0. 名稱不能是空白 —— `工作流名稱不能是空的`
1. 剛好一個 `start` 節點
2. 至少一個 `end` 節點
3. 每條連線的兩端節點都存在
4. 有出口的節點必須指定自己的出口；`start` / `end` 不能指定
5. 同一個出口只能有一條連線
6. 沒有從 `start` 走不到的節點
7. `agent` 的 `prompt` 不能是空白 —— `節點 <id> 的提示不能是空的`
8. `agent` 的 `cwd` 不能是空白 —— `節點 <id> 的工作目錄不能是空的`
9. `condition` 的 `source` 必須是**存在的 `agent` 節點**（沒有輸出的節點看不出結果，
   那個條件會永遠走「否」）—— `節點 <id> 的條件來源不存在：<source>`
10. `condition` 的正規式編得起來 —— `節點 <id> 的正規式無效`
11. 參數名稱是英文或底線開頭的識別字 ——
    `參數名稱只能用英文、數字與底線，而且不能以數字開頭：<name>`
12. 參數名稱不重複 —— `參數名稱重複：<name>`
13. 參數的標籤不能是空白 —— `參數 <name> 的標籤不能是空的`
14. 節點的提示與工作目錄用到的 `{{params.x}}` 都要宣告過 ——
    `節點 <id> 用到未定義的參數 <name>`
15. 工作目錄用到的參數必須是 `directory` ——
    `節點 <id> 的工作目錄用的參數 <name> 必須是目錄`

角色不存在時另外報 `節點 <id> 的角色不存在：<role>`。

`GraphCompiler.compile()` 第一件事就是跑它，不合法直接丟例外，不會編譯出半殘的圖。

**執行填的值另外驗一次**：`validateRunParams(def, values)`（同一個檔案裡的純函式）
看每一個 `required` 的參數有沒有留白，訊息是 `請輸入<label>`。執行對話框在送出前先跑它，
`workflow:start` 這一側再跑一次。

**執行前再檢查一次目錄**：`WorkflowService.start()` 看每一個 `directory` 參數填的路徑
存不存在，不存在就直接以 `<label>不存在：<path>` 拒絕（預設那一個就是
`工作目錄不存在：<path>`），連一筆執行都不會建立 ——
不然 CLI 只會回一句 `spawn claude ENOENT`，看不出是目錄的問題。
執行對話框收到拒絕時會留在原地把訊息顯示出來。

### 自訂工作流的儲存

內建範本寫死在 `templates.ts`，使用者自己的工作流存成一份 JSON：

```
%APPDATA%\myterminal-workflow\workflows.json
```

就是一個 `WorkflowDefinition` 陣列，**跟範本同一種格式**，手動編輯也可以
（壞掉的 JSON 當成空清單）。讀的時候會檢查**形狀**：每個節點要有
`id` / `type` / `label` / `position.x` / `position.y`（agent、condition、approval 還要有 `config`），
每條連線要有 `from` / `to`，宣告了 `params` 的話每一個要有 `name` / `label` / `kind` / `required`，
不對的那一筆整個忽略 —— 不然畫布會在
`node.position.x` 上丟例外，一片空白。**只檢查形狀**：提示留白這種
`validateWorkflow` 才抱怨的問題仍然列得出來、改得了。管它的是
[`workflow-store.ts`](../src/main/workflow/workflow-store.ts) 的 `WorkflowStore`，
跟 `ProfileStore` 同一個寫法：讀寫都是注入的兩個函式，測試不碰檔案系統。

- **存的時候會先驗證**：`validateWorkflow()` 有錯就丟例外（訊息是每行一條），整份不寫。
- **不能蓋掉內建範本**：id 撞到 `TEMPLATES` 裡的就丟「不能覆蓋內建範本」。
- 以 `id` upsert，覆寫時保留原本的順序。

[`catalog.ts`](../src/main/workflow/catalog.ts) 把兩邊併起來，IPC 只問它 ——
`listWorkflows()` 是內建的排前面、自訂的（`builtin: false`）接在後面，
`findWorkflow(id)` 先找範本再找自訂的。所以 `workflow:start` 不必知道
一個 id 是哪一種。

| 頻道 | 參數 | 回傳 |
| --- | --- | --- |
| `workflow:list` | — | `WorkflowInfo[]`（`{ id, name, description?, params, builtin }`；執行對話框把 `description` 寫在下拉底下那一行，欄位照著 `params` 長） |
| `workflow:get` | `id` | `WorkflowDefinition` 或 `undefined` |
| `workflow:save` | `WorkflowDefinition` | — ，不合法就以驗證訊息 reject |
| `workflow:delete` | `id` | — ，不存在就什麼都不做 |
| `workflow:start` | `{ workflowId, params, maxTotalCostUsd? }` | `runId`；必填的參數留白或目錄不存在就 reject |

## 畫布編輯器

自己的工作流不必手寫 JSON。右側「工作流」那一列的**「編輯」**打開畫布，
它編輯的就是上面那份 `WorkflowDefinition` —— 存出來跟內建範本是同一種東西。

```
[開始]───────→[ Agent 實作 ]──成功──→[ 條件 檢查 ]──是──→[ 結束 ]
                  工程師 claude ●失敗                  ●否
```

### 畫面

| 區塊 | 內容 |
| --- | --- |
| 上方那一條 | 「查看終端輸出」、工作流下拉（＋新工作流／內建／自訂）、名稱、調色盤、刪除、儲存、儲存並執行 |
| 中間 | 畫布：節點卡片與連線。按著空白處拖曳可以平移 |
| 右側 | 屬性面板：選到的節點（或連線）的設定 |
| 上方那一條下面 | 驗證與儲存的錯誤，一行一條；沒有錯誤時不出現 |

### 操作

- **加節點**：調色盤的「＋ Agent／條件／批准／結束」。新節點放在**最右邊那個節點的右側**（排到 x 超過 1000 就換下一行），
  拖到你要的位置（座標會吸附到 10px 的格線上）。id 自動取 `agent-1`、`condition-2` 這種，
  刪掉之後號碼會補回來。**開始節點刪不掉**。
- **接線**：從節點**右側的出口**圓點拉到另一個節點**左側的入口**圓點（放在卡片上也算）。
  規則跟 `validateWorkflow` 一致：不能接回自己、不能接到開始節點、出口必須是自己這個
  型別有的那幾個。**同一個出口再拉一次是「改接」不是多一條**（出口只能有一條線），
  這一點跟 LabVIEW 一樣。接不起來時原因會在上面顯示三秒。
- **刪東西**：點一下節點或連線選起來（連線的感應範圍比看到的粗），按 `Delete` 或
  `Backspace`。刪節點會一起刪掉它的連線，以及別的節點對它的 `resumeFrom` / `source` 參照。
- **改內容**：選起來之後在右側面板改。

### 屬性面板

| 節點 | 可以設的東西 |
| --- | --- |
| 沒選任何東西 | 這份工作流的[啟動參數](#啟動參數)：名稱、標籤、型別、必填、預設、提示，加／刪一個 |
| 全部 | 節點 id（唯讀，提示裡用 `{{<id>.text}}` 取得它的輸出）、名稱 |
| `agent` | 執行者（claude／codex）、角色、提示、工作目錄、權限、接續對話（`resumeFrom`）、最多幾次、逾時 |
| `condition` | 看哪個 agent 節點的輸出、判斷方式（最後一行等於／符合正規式）與值 |
| `approval` | 要問的問題 |

換**角色**時「權限」會跟著跳到那個角色的預設值（跟「新連接」對話框一樣），
之後還是可以自己改。角色的清單見上面的[角色](#角色)。

### 儲存

按「儲存」會先在本地跑一次 `validateWorkflow()`，有錯就列在上面且不送出去；
沒錯才走 `workflow:save`（main 存檔前還會再驗證一次）。

- **內建範本存的是副本**：載入的是內建範本時，儲存會自動換一個新 id 並在名字後面加
  「 (副本)」，接下來編輯的就是那份副本 —— 範本永遠不會被蓋掉（main 那邊本來就不讓覆蓋）。
- 存進 `%APPDATA%\myterminal-workflow\workflows.json`，跟手寫的自訂工作流同一個檔案、同一種格式，
  細節見上面的[自訂工作流的儲存](#自訂工作流的儲存)。
- 存完「刪除」才會亮（只有自訂工作流刪得掉），而且執行對話框的「自訂」分組馬上看得到它。
- **「儲存並執行」**＝存起來 + 打開執行對話框並預選這一個。

### 畫布上的執行檢視

畫布不只用來畫：**載入的那份工作流有執行時，畫布本身就是監看畫面**
（右側清單那一份仍然在，兩邊看的是同一個 `RunState`）。挑的是還在跑的那一次；
都跑完了就看最近開始的那一次。

| 在哪裡 | 看得到什麼 |
| --- | --- |
| 每張節點卡片 | 狀態點與狀態（執行中／等待批准／完成／失敗／已取消／略過／等待）、那個節點用掉的額度。卡片本身多一個 `data-run-status` |
| 有工作階段的卡片 | **「輸出」**：切回終端機畫面並顯示那個節點的終端機 |
| 停著等人的批准節點 | 卡片上直接給 **「批准」／「退回」**（跟右側清單那兩顆是同一件事） |
| 編輯列 | 一條執行摘要：狀態徽章、這次執行的累計用量、執行中時的「取消」 |
| 屬性面板（agent 節點） | 節點跑起來之後多出 **「接手」**（開一個真的互動式 `claude --resume` / `codex resume` / `muse resume` / `opencode --session`）與「看輸出」 |

**「儲存並執行」之後會留在畫布上**，可以直接看著卡片跑完；從右側清單開的執行不會切畫面。
去看了某個節點的終端機之後按「編輯」回來，畫布上還是同一份工作流、覆蓋層也還在
（畫布上沒有執行時，「編輯」仍然是開一張新的）。

> **執行中的節點沒辦法追問。** 節點跑的是 CLI 的**無介面**模式（`claude -p`、`codex exec`…），
> 它不吃中途的輸入 —— 要接著問就用「接手」開一個真的互動式工作階段，或是等那個節點跑完
> 再從接手的工作階段問下去。卡片上的「輸出」只是切過去**看**，不是輸入。

覆蓋層只加／刪自己那幾個元素（`.wf-run`、`.wf-run-actions`），
不動 `WorkflowEditorModel` —— 看執行狀況不算編輯，工作流不會因此變髒。

### 手動操作（自己在節點的工作目錄裡下 prompt）

無介面的執行是「按一次就跑完」，但很多時候想**自己來**：在同一個工作目錄裡自己決定問什麼、
看它回什麼再追問。所以畫布上的 agent 節點另外有一組「手動操作」（屬性面板一個區塊，
選起來的卡片上也有精簡版），全程由人控制：

| 按鈕 | 做什麼 |
| --- | --- |
| **開終端機** | 用這個節點的工作目錄開一個互動式 PowerShell 或 WSL（屬性面板的「終端機」下拉決定，存在節點的 `config.shell`，預設 PowerShell；執行那一側不看它）。接下來下什麼指令都是你的事 |
| **開終端機並啟動 `<CLI>`** | 同上，再順手把那個節點的 CLI（Claude／Codex／Muse／OpenCode）叫起來，並把代好的提示**填進「輸入字」面板**——看過、改過，自己按「送出」。API 金鑰的注入跟一般 CLI 工作階段完全一樣 |
| **複製提示** | 把代好的提示放進剪貼簿，要貼到哪裡由你決定 |

「代好的提示」是指：`{{params.<名稱>}}`（預設那兩個是 `task` 與 `cwd`）用**這份工作流最近一次執行**的啟動參數
代進去（`RunState.params`，跟著執行一起存），代不出來的（沒跑過、或是 `{{<節點id>.text}}`
這種上游輸出）**原樣留著**，讓你一眼看得出還缺什麼；節點有角色時前面會加上那個角色的前置指示
（中間空一行）——跟編排層真的送給 CLI 的是同一段話。

工作目錄同理：寫死的路徑直接用，`{{params.cwd}}` 要有一次執行才代得出來。代不出來時會先問一次
（預設填執行對話框上次打的那個，記在 `localStorage` 的 `myterminal.lastCwd`），按取消就什麼都不開。
目錄不存在時跟其他工作階段一樣顯示「工作目錄不存在：…」。

**這個節點在最近那次執行裡跑過的話，「開終端機並啟動」會接續它那段對話** ——
用的就是「接手」那條指令（`claude --resume <id>`／`codex resume <id>`／`muse resume <id>`／
`opencode --session <id>`），CLI 一起來就帶著上下文，提示也已經填在面板裡了。
沒跑過（或換過一支 CLI）就是乾淨地開一個新的。

> 「手動操作」與無介面的執行是**兩條路**，同一個節點兩邊都能用：前者是人在控制，
> 畫布只負責把工作目錄、提示、要接續的對話準備好；後者是按一次跑完再回來看結果。

### 程式碼

沒有用任何畫布／流程圖套件：節點是絕對定位的 `<div>`，連線是一層 `<svg>` 裡的
`<path>`（立方貝茲，另有一條加粗的透明線負責吃滑鼠）。

| 檔案 | 責任 |
| --- | --- |
| [`workflow-editor-model.ts`](../src/renderer/workflow-editor-model.ts) | 狀態與規則：id、座標吸附、接線合不合法、刪節點要清掉什麼、接點座標。跟 `AppState` 同一套 Observer，**完全不碰 DOM** |
| [`workflow-editor-view.ts`](../src/renderer/workflow-editor-view.ts) | DOM 殼：卡片、連線、屬性面板、滑鼠與鍵盤 |
| [`workflow-run-view.ts`](../src/renderer/workflow-run-view.ts) | 執行檢視：挑哪一次執行（`latestRunFor`）與一張卡片上要寫什麼（`cardOverlay`）是純函式，`RunOverlay` 只負責畫 |
| [`node-shell.ts`](../src/renderer/node-shell.ts) | 手動操作：代出節點的工作目錄（`resolveNodeCwd`）與提示（`renderNodePrompt`），全部是純函式。樣板替換跟編排層共用 [`shared/template.ts`](../src/shared/template.ts) |
| [`commands.ts`](../src/renderer/commands.ts) | 開啟／關閉／儲存／刪除／儲存並執行／切換工作階段，各一個 `ICommand` |

規則都在 model 與那幾個純函式裡，所以 vitest 的 node 環境測得到
（`test/workflow-editor-model.spec.ts`、`test/workflow-run-view.spec.ts`、`test/node-shell.spec.ts`）；
畫面與滑鼠則由 `e2e/editor.spec.ts`、`e2e/editor-deep.spec.ts` 與 `e2e/editor-shell.spec.ts` 顧
（不呼叫任何 CLI，所以不花錢——手動操作那個只是把 Claude 的 TUI 叫起來，不送任何提示），
執行檢視由 `e2e/editor-run.spec.ts` 顧（用 OpenCode 的免費模型，只要網路、不要金鑰）。

## 執行時的狀態

LangGraph 的 `Annotation` 有四個 channel（[`graph-compiler.ts`](../src/main/workflow/graph-compiler.ts)）：

| channel | reducer | 內容 |
| --- | --- | --- |
| `outputs` | 合併 | `節點id -> { text, sessionId?, ok, costUsd?, durationMs? }`，`sessionId` 是 **CLI 的** session（`resumeFrom` 用的） |
| `attempts` | 合併 | `節點id -> 跑過幾次`，`maxAttempts` 看它 |
| `lastPort` | 合併 | `節點id -> 走了哪個出口`，`addConditionalEdges` 的 router 只看它 |
| `totalCostUsd` | 相加 | 這次執行累計的用量（訂閱帳號是估算，見下面的「用量與上限」） |

一次執行的狀態（`RunStatus`）與每個節點的狀態（`RunNodeStatus`）：

| `RunStatus` | 畫面上 | 什麼時候 |
| --- | --- | --- |
| `running` | 執行中 | 剛開始或批准之後接下去 |
| `waiting_approval` | 等待批准 | 停在 `approval` 節點 |
| `done` | 完成 | 走到 `end` 節點 |
| `failed` | 失敗 | 節點失敗、重試用完、超出用量上限、沒走到 `end`；`error` 寫原因 |
| `cancelled` | 已取消 | 人按了「取消」 |
| `rejected` | 已退回 | 人按了「退回」。不是壞掉，所以徽章是中性色、也沒有 `error` |

| `RunNodeStatus` | 狀態點 |
| --- | --- |
| `idle` / `running` / `done` / `failed` | 還沒輪到／執行中／完成／失敗 |
| `waiting` | 等待批准（空心） |
| `skipped` | 沒輪到就收尾了（只有外框） |
| `cancelled` | 執行被取消時正在跑的那個（中性色，不是紅的失敗） |

`WorkflowService` 另外維護給畫面看的 `RunState`（執行狀態、每個節點的狀態與
**畫面上的** `sessionId`、累計費用）。兩者分開是刻意的：圖的狀態是編排用的，
`RunState` 是 UI 用的，後者由編排層在節點開始／結束時回報（`NodeReport`）—— 因為
圖的狀態要等超步結束才看得到，但畫面要馬上知道「哪個節點正在跑」。

## 用量與上限

CLI 回報的 `total_cost_usd` **不一定是錢**：用訂閱登入（claude.ai / ChatGPT）時
它只是依 token 用量估算的 API 等值金額，不另外收費，只算進方案的用量上限；
用 API 金鑰登入才是真的帳單。app 開機時問一次兩支 CLI
（`claude auth status`、`codex login status`，見
[`src/main/cli-auth-probe.ts`](../src/main/cli-auth-probe.ts)），結果顯示在右側面板
最下面那一行（`#cli-status`），並決定金額怎麼寫：估算是 `≈$0.175`，真的費用是 `$0.175`。

不是每支 CLI 都回報金額：**Codex 只回報 token 數**（`turn.completed` 的 `usage`）。
所以畫面上那一格是「有金額就寫金額，沒有就寫 token 數」——`≈$0.175` 或
`11.9k tokens`（`usageBadge()`，見
[`workflow-list-view.ts`](../src/renderer/workflow-list-view.ts)）。token 數存在
`RunNodeState.tokens` 與 `RunState.totalTokens`，跟金額一樣是節點回報時累加上去的。
下面的用量上限只看金額，所以對 Codex 節點沒有作用。

用量上限因此是**這一次執行的**選項，不是寫死的預算：

| 在哪裡 | 行為 |
| --- | --- |
| 執行對話框「用量上限（估算美元）」 | 留空＝不限制。只有 `claude` 是用 API 金鑰登入時才預先填 `DEFAULT_MAX_TOTAL_COST_USD`（$2） |
| `workflow:start` 的 `maxTotalCostUsd` | 一路傳到 `WorkflowService.start(def, params, { maxTotalCostUsd })`，再變成 `CompileDeps.budget` |
| `GraphCompiler` | `budget.maxTotalCostUsd` 是 `undefined` 就永遠不會超出；有值而且累計加上這次會超過時，那個節點算失敗、輸出寫「超出這次執行的用量上限 (估算 $2)」並收尾 |

## 一個節點怎麼變成工作階段

`agent` 節點不是「偷偷跑一個行程」，而是**畫面上一個普通的工作階段**：

```
編排層 compile() 的節點函式
  → runnerFactory(kind).start(task)      // 既有的 IAgentRunner
  → sessions.adoptAgentRun(run, spec)    // SessionManager 收編成一個工作階段
  → 右側清單出現「<工作流名稱> · <節點 label>」
```

所以它有終端機、看得到輸出、能開紀錄、**也能「接手」**（CLI 回報 session id 之後
那一列會出現「接手」按鈕，按下去開一個真的互動式 `claude --resume <id>`）。
工作流清單裡點節點那一列，就是切到那個工作階段的終端機；
畫布上那張卡片的「輸出」也是同一件事（見上面的[畫布上的執行檢視](#畫布上的執行檢視)）。

## 中斷與接續

`approval` 節點呼叫 LangGraph 的 `interrupt({ question })`，整張圖停在那裡，
狀態存進 checkpointer。人按「批准」或「退回」時，`WorkflowService.resume()` 用
`new Command({ resume: { approved } })` 再 `invoke` 一次，圖從中斷的地方接下去。

Checkpointer 是 `JsonFileSaver`：一個執行一個檔案，
`%APPDATA%\myterminal-workflow\workflow-runs\<runId>.json`。因為它是檔案，
**app 關掉再開，等待批准的執行還在，按批准就繼續跑**。
執行清單的摘要另外存在 `workflow-runs.json`（定義與參數也一起存，重開之後才重編得出圖）。

> `Command` 的 `resume` 值一定要是**真值**：LangGraph 的 `mapCommand` 用
> `if (cmd.resume)` 判斷，直接傳 `false` 會被當成空輸入丟 `EmptyInputError`。
> 所以批准／退回傳的是 `{ approved: boolean }` 而不是 `boolean`。

## 怎麼加一種新的節點型別

跟「怎麼加一種新的工作階段類型」一樣，型別知識集中在少數幾個地方：

1. [`src/shared/workflow.ts`](../src/shared/workflow.ts)：
   `WorkflowNodeType` 加一個成員、`WorkflowNode` 判別聯集加一個變體（帶它的 `config`）、
   `NODE_PORTS` 補上它的出口清單。TypeScript 會強迫你補齊後面每一處。
2. [`src/main/workflow/graph-compiler.ts`](../src/main/workflow/graph-compiler.ts)：
   `action()` 的 `switch` 加一個 `case`，回傳一個
   `(state) => Partial<RunGraphState>`。要有出口就寫 `lastPort[node.id]`；
   連線那一段不用動（有出口的節點一律走 `addConditionalEdges`）。
3. 節點需要新的執行時能力（例如新的外部系統）就加進 `CompileDeps`，
   由 `WorkflowService` 注入，測試傳假的。

驗證、router、持久化、畫面都不必改 —— 畫面是照 `RunState.nodes` 畫的，
新節點自動會有一列。

## 還沒做的

平行節點（LangGraph 的 `Send`）、`{{節點.text}}` 與 `{{params.x}}` 以外的變數、
子圖、排程。畫布這一側：復原／重做、框選、縮放。

加畫布時**執行那一側一行都沒改** —— 畫布存出來的還是同一份 `WorkflowDefinition`，
`GraphCompiler` 照樣編譯。

## Windows 上的坑

- **工作目錄不要用 8.3 短路徑**。這台機器的 `%TEMP%` 是
  `C:\Users\ROBERT~1\AppData\Local\Temp`，`claude` 會把 `ROBERT~1` 這種短檔名
  判定成可疑路徑要求手動核准，而 `-p` 非互動模式核准不了 —— `acceptEdits` 也
  救不回來。實測 agent 會回「兩次寫入都被權限系統擋下」然後什麼都不做，
  審查因此一直 FAIL，最後卡在 `maxAttempts`。`e2e/workflow.spec.ts` 用
  `realpathSync.native()` 把暫存目錄展開成長路徑就正常了。
- 其他 CLI 相關的坑（`.cmd` shim、stdin、`--verbose`）見
  [`AGENT-SPIKE.md`](AGENT-SPIKE.md) 第 6 節，工作流走的是同一條 `IAgentRunner`。
