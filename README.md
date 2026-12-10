# myterminal

這個專案提供兩個 Windows 桌面程式，各自可獨立啟動。

| 程式 | 用途 | 開發啟動 |
| --- | --- | --- |
| myterminal | 管理 PowerShell、SSH、Claude、Codex、Antigravity、Muse 和 OpenCode 工作階段 | `npm run dev` |
| myterminal 工作流 | 編輯畫布、執行工作流、查看節點輸出及接手 | `npm run dev:workflow` |

工作流程式第一次啟動時，會從 `%APPDATA%\myterminal` 複製既有工作流、執行紀錄、接續資料及 CLI 和角色設定。後續使用各自的資料目錄，工作流存放在 `%APPDATA%\myterminal-workflow`。

介面採用深色工作台風格，上方是工具列，中間可同時顯示最多四個終端機，右側是工作階段清單。

![介面](docs/images/UI.png)

## 本機目錄

雙擊根目錄的 `myterminal.lnk` 或 `myterminal-workflow.lnk`，程式會先從目前的原始碼建置再啟動。修改程式後，關閉原本的視窗並再次雙擊即可使用新版本。若移動專案資料夾，請在新位置執行 `powershell -NoProfile -File .\scripts\launch.ps1` 重建捷徑。

| 位置 | 內容 |
| --- | --- |
| `src/` | Terminal 和工作流程式的原始碼 |
| `docs/` | 操作手冊、架構與測試文件 |
| `docs/images/` | 文件使用的畫面截圖 |
| `dist/terminal/win-unpacked/myterminal.exe` | Terminal 免安裝目錄版 |
| `dist/workflow/win-unpacked/myterminal-workflow.exe` | 工作流免安裝目錄版 |
| `references/` | 本機參考資料 |
| `test/`、`e2e/` | 單元測試與桌面測試 |

開啟目錄版時，請把執行檔和同資料夾的程式檔一起保留。

## 下載

已打包的執行檔放在 [GitHub Releases](https://github.com/Mufu/myterminal/releases)（執行檔不進 git）。建議下載 `myterminal-<版本>-win.zip` 解壓後直接跑 `myterminal.exe`；安裝版與免安裝單檔的差別見下面「打包成執行檔」的表格。

## 功能

工具列（由左至右）：

| 按鈕 | 行為 |
| --- | --- |
| 開啟終端 | 可直接輸入或「瀏覽…」選擇工作目錄，並可選「CLI 權限」（預設／唯讀／可修改檔案／完全放行），再選 PowerShell、Claude、Codex 或 Antigravity。「更多」可開 Muse、OpenCode、SSH、Agent 任務和自訂命令 |
| 進階連接 | 設定工作目錄、啟動指令，或儲存連線 |
| 輸入字 | 開關終端機下方的多行輸入區（用來寫給 Claude / Codex 的長訊息）。「送出」把整段內容走**終端機的貼上路徑**送進去，再補一個 Enter：多行是一整段進去的，PowerShell 收到的是一段多行緩衝區（那個 Enter 一次把它們都執行），Claude / Codex 的 TUI 收到的是一段多行提示。還有：**Ctrl+Enter 送出**（單獨的 Enter 是換行）、**↑ ↓ 叫回送出過的內容**、**每個工作階段各自的草稿**、**「送出後保留」**，見下面的[輸入字面板](#輸入字面板) |
| 複製文字 | 複製終端機中選取的文字 |
| 貼上 | 把剪貼簿內容用終端機的貼上路徑送進作用中的工作階段（換行歸一化、對方支援的話加上 bracketed paste 標記），貼完自己按 Enter 才執行 |
| 紀錄 | 開關輸出紀錄，記錄中按鈕會變紅並顯示「紀錄中」。已結束的工作階段不會再有輸出，所以這顆按鈕是灰的 |
| 終端字級 | 10–16 px，預設 14 px。所有終端共用，重開後沿用 |
| 主題 | 下拉選單，切換深色／淺色／暖色，見下面的「主題」 |
| ✨ 助理 | 開關右下角那一格助理，問它 myterminal 怎麼用，見下面的[助理](#助理) |
| 清除畫面 | 清空目前的終端機 |

視窗最小是 900×560。右側欄左緣可拖曳調整寬度，標題列的按鈕可收合側欄；工具列下緣可拖曳調整高度。這些尺寸會記住，窄視窗會將工具列收成圖示以保留按鈕可用性。

從「開啟終端」啟動時，有空位就加入一格。三格時可以直接在空白處按「＋ 開啟第四格」。四格已滿時，可選「在目前格開啟」或「在背景開啟」。被移出畫面的工作階段仍在側欄，可以切回。

「進階連接」會顯示完整的啟動目錄。Windows 工作目錄可以用「瀏覽…」選擇。終端機內拖曳反白後，按右鍵即可複製選取的文字或貼上剪貼簿內容。

右側 session 清單每一列是一個工作階段：名稱、類型標籤、執行中／已結束狀態、⊞ 加入分割、✕ 關閉。按 ⊞ 可讓最多四個工作階段同時顯示；按已加入列的 ▣ 可把它移出畫面而不結束工作階段。點未顯示的列會替換目前作用中的格子，其餘格子保持原位。

[四格分割畫面](docs/images/UI-split.png)
沒有自己取名字的話名稱是自動編的，而且**每種型別各自編號**（`PowerShell 1`、
`SSH 1`、`PowerShell 2`）；取了名字的不佔號碼。
點擊該列即可切換作用中的終端機；直接點終端機格子或用 Tab 進入格子也會切換工具列與「輸入字」的目標。終端機內可用右鍵選單複製／貼上、Ctrl+Shift+C 複製選取文字、Ctrl+V 或 Shift+Insert 貼上；有選取文字時 Ctrl+C 複製，沒有選取時仍送出中斷。清單下方是「已儲存連線」。面板最下面一行是四支 CLI 現在的
登入方式（例如 `Claude · Max 訂閱`、`Codex · ChatGPT 訂閱`），app 啟動時問一次；
點那一行（或右邊的 ⚙）會打開「CLI 設定」，見下面的 [CLI 設定](#cli-設定)。

紀錄檔會寫到 `%USERPROFILE%\myterminal-logs\<工作階段名稱>-<時間戳>.log`
（時間戳是**當地時間**的 `YYYYMMDD-HHmmss`）。
設了環境變數 `MYTERMINAL_LOG_DIR` 就改寫到那個目錄（e2e 用它把紀錄檔隔離開來）。

## 輸入字面板

工具列的「輸入字」開關終端機下方那一塊多行輸入區。送出本身走的是終端機的貼上路徑（見上面的表），
面板還有這幾件事：

- **Ctrl+Enter 送出**。單獨的 Enter 還是換行——這個框本來就是拿來寫多行的。
  輸入區下面那一行小字就是提示。
- **↑ / ↓ 叫回送出過的內容**。規則：只有游標**已經在第一行**時 ↑ 才是叫回上一筆，
  **已經在最後一行**時 ↓ 才是往新的走，其餘時候它們就是在多行裡上下移動。
  叫回來之後再打字改的是**副本**，送出過的原文不會被動到。
  每個工作階段各自一份，最多 50 筆，**只存在記憶體裡**（關掉 app 就沒了）。
- **每個工作階段各自的草稿**。寫一半切去別的工作階段，切回來那段字還在（也只在記憶體裡）。
- **「送出後保留」**（預設不勾）：勾了之後送出不清空，同一句話要送好幾次時不必重打。
  選了什麼記在 `localStorage` 的 `myterminal.inputKeep`。
- **高度可以自己拉**（輸入區右下角往下拉），上面的終端機會跟著重新量測；
  拉好的高度記在 `localStorage` 的 `myterminal.inputPanelHeight`，下次開還是那個高度。
- 面板一打開焦點就在輸入區（不會被終端機拆回去），**送出之後焦點也留在輸入區**，
  接著寫下一段不必再點一次；把面板收起來焦點才回終端機。

## 主題

工具列右邊的下拉選單可以切換三種主題，選好之後會記在 `localStorage`
（key 是 `myterminal.theme`），下次開啟時直接套用：

| 主題 | 樣子 |
| --- | --- |
| 深色 | 預設。冷調中性深色面板 + 藍色重點色，見上圖 |
| 淺色 | Fluent 風格的淺灰視窗，終端機縮成一張有外框的深色卡片 |
| 暖色 | 暖炭底 + 琥珀色，零圓角、只有髮絲線，工具列是純文字 |

![淺色](docs/images/UI-light.png)

![暖色](docs/images/UI-warm.png)

暖色的設計稿原本用 IBM Plex，但 renderer 的 CSP 是 `default-src 'self'`
而且離線也要能用，所以不載入 Google Fonts，改用系統字型
（介面 `Segoe UI Variable Text`、等寬 `Cascadia Mono`），
暖味靠顏色、字距與髮絲線撐住。

## 助理

工具列右邊的 **✨「助理」** 開關右下角那一格。問它「怎麼開 PowerShell 工作階段？」
「工作流怎麼批准？」「角色庫怎麼設定？」，它用繁體中文、編號步驟回答，
提到的按鈕與欄位跟畫面上的字一致。

- **它只會回答**。背後是 `claude -p --model sonnet --tools ""` ——
  工具全部關掉，所以它改不了檔案、跑不了指令、也動不了你的工作階段。
  要它做事的話它會告訴你按哪幾個按鈕，按還是你自己按。
- **它讀的是 [`docs/ASSISTANT.md`](docs/ASSISTANT.md)**（以
  `--append-system-prompt-file` 疊上去）：這份 README 與 `docs/` 蒸餾出來的操作手冊 ——
  版面、新連接的每種類型、工具列、工作階段、已儲存連線、CLI 設定、Agent 任務、
  角色庫、工作流、畫布編輯器、檔案位置與已知限制。**手冊裡沒有的它會說不知道**，
  不會編一個不存在的按鈕給你。打包版把這個檔案放在 `resources\ASSISTANT.md`。
- **問題前面會附一段畫面狀態**：現在在終端機還是畫布、有哪些工作階段、四支 CLI
  的登入狀態、工作流執行各幾個 —— 所以「我現在這個畫面怎麼加節點？」問得通。
  **不會送終端機的內容，也不會送任何金鑰。**
- **對話接得下去**：第二句是接續同一段對話（`claude --resume`），所以可以只問
  「那 SSH 呢？」。按標題列的 **「新對話」** 忘掉前面那段；**把面板關掉不會清掉對話**。
- **Enter 送出、Shift+Enter 換行**（跟「輸入字」那個框相反 —— 那個是拿來寫長訊息的）。
  回答中輸入框與「送出」停用，旁邊出現 **「取消」**。答完狀態那一行寫
  `≈$0.007 · 2.2 s`。
- **會用掉 Claude 的額度**：一問一答實測 **≈$0.007～0.01**（訂閱帳號是估算，不是帳單，
  規則跟 [Agent 任務](#agent-任務spike)那一節一樣）。**Claude 要先登入**，
  沒登入時它會直接說「Claude 尚未登入，請先在「CLI 設定」登入」，不會去開行程。

## 已儲存連線

像 PuTTY 的 Saved Sessions：常用的連線存起來，之後點一下就開。

新連接對話框最下面有一個「儲存此連線設定」。勾起來之後**名稱變成必填**
（沒填會顯示「儲存設定時必須填名稱」），按「建立」時除了照常開出工作階段，
還會把這次填的內容存成一筆設定，出現在右側清單下方的「已儲存連線」。
不勾就跟以前一樣，只開工作階段、不留下任何東西。

| 動作 | 怎麼做 |
| --- | --- |
| 連線 | 點一下那一列，用同一份設定開一個新的工作階段 |
| 刪除 | 滑過那一列會出現 ✕，按下去確認後刪除 |
| 修改 | **沒有編輯畫面**：刪掉再存一次就好，存同名的會直接覆蓋原本那筆 |

存的就是對話框裡填的東西：類型、名稱、工作目錄，加上該類型自己的欄位
（SSH 的主機／連接埠／使用者、Claude / Codex 的啟動指令、
自訂命令的執行檔與參數）。**不會存密碼**——SSH 一樣是
`plink.exe` 在終端機裡問你。

檔案是 `%APPDATA%\myterminal\profiles.json`（Electron 的 userData 目錄），
一個陣列，名稱是主鍵（區分大小寫）。可以直接用編輯器改；
萬一改壞了（不是合法 JSON、或某一筆少了名稱），那一筆會被忽略，
最壞的情況是清單變空的，app 不會因此開不起來。

## Agent 任務（spike）

「新連接」選 **Agent 任務**，填一段任務給 `claude`／`codex`／`agy`（Antigravity）／`muse`／`opencode`，
它會用**無介面模式**跑一次，跑完就結束 —— 不是開一個可以打字的 CLI，
而是「送出一個任務，看它做完」。畫面上它就是一個普通的工作階段：

```
[claude] 任務：只回覆 AGENT_E2E_OK，不要做別的事
AGENT_E2E_OK
✔ 完成 · 2.4 s · ≈$0.091 · session fe91027d…
```

助理的文字照原樣印，用到工具會多一行 `⚙ Read src/x.ts`，
最後一行是結果、花的時間、用掉多少（見下面的注意事項）與 CLI 那邊的 session id。

| 欄位 | 說明 |
| --- | --- |
| 執行者 | Claude／Codex／Antigravity／Muse／OpenCode |
| 角色 | 按「選擇…」開角色選擇器：內建五個（產品經理／架構師／工程師／測試工程師／審查者）再加上[角色庫](#角色庫)裡的。選了就在任務前面加一段前置指示（只有 Claude 有 `--append-system-prompt`，其他四支是接在提示前面）。換角色時「權限」會跟著跳到那個角色的預設值。「清除」回到「無」 |
| 任務 | 要它做什麼（多行沒問題：Claude／Codex／OpenCode 走 stdin，Antigravity 直接走原生 `.exe` argv `-p=<prompt>`，Muse 寫成暫存檔用 `--prompt-file` 讀，都不碰 cmd.exe 引號） |
| 工作目錄 | 留空的話用家目錄 |
| 權限 | 三檔，**預設「唯讀」**：<br>**唯讀** —— 每支 CLI 最嚴格但仍會回答的模式（會讀、會回答，但不能寫）：Claude 的 `plan`、Codex 的 `read-only` 沙箱、Antigravity 的 `--mode plan`、Muse 的 `--approval-mode untrusted --disable-write`、OpenCode 內建的唯讀 `plan` agent。<br>**可修改檔案** —— Claude 的 `acceptEdits`、Codex 的 `workspace-write`、Antigravity 的 `--mode accept-edits`、Muse 的 `--approval-mode never`、OpenCode 的預設。**注意：Claude 這一檔改得了檔案卻會擋掉 Bash 指令**，所以跑不了測試。<br>**完全放行（會執行任何指令）** —— Claude 的 `bypassPermissions`、Codex 的 `danger-full-access`、Antigravity 的 `--dangerously-skip-permissions`、Muse 的 `never`、OpenCode 的 `--auto`。要跑測試就是這一檔，代價是那一次執行什麼指令都擋不住；終端機的任務標頭會標 `[完全放行]`。細節見 [`docs/WORKFLOW.md`](docs/WORKFLOW.md) 的「為什麼需要 `full`」 |

注意事項：

- **金額跟任務大小幾乎無關** —— 一句「只回覆 OK」實測就是 $0.07～0.09
  （大部分是冷啟動建立快取的用量）。
- **那個金額是不是錢，要看登入方式**。用**訂閱**登入（這台機器的 `claude` 是
  claude.ai Max、`codex` 是 ChatGPT）時，CLI 回報的 `total_cost_usd` 只是依 token
  用量估算的 **API 等值金額**，不另外收費，只算進方案的用量上限 —— 所以畫面上寫成
  `≈$0.091`。用 API 金鑰登入才是真的帳單，那時就直接寫 `$0.091`。
  金額滑過去有一句說明。
- **Codex 只回報 token 數**，不回報金額 —— 它的結果行與工作流的用量欄寫的是
  `11.9k tokens`，不是 `≈$0.000`。Claude 與 OpenCode 兩個都回報，就兩個都寫
  （`✔ 完成 · 2.4 s · $0.091 · 22.0k tokens`）。
- **要先登入**：四支都在「CLI 設定」那一頁設（見下面的 [CLI 設定](#cli-設定)）。
  沒登入就會在終端機裡看到 `✘ 失敗：…`。右側面板最下面那一行就是 app 開機時
  問出來的結果，沒登入或找不到指令也會寫在那裡。
  在那裡存的 API 金鑰**無介面執行也吃得到**，跟互動式工作階段是同一份設定。
  唯一不必金鑰的是 OpenCode 的免費模型：「CLI 設定」的供應商選
  **「OpenCode 免費模型（不需金鑰）」**，型號留空就是 `opencode/mimo-v2.5-free`。
  環境變數 `MYTERMINAL_OPENCODE_MODEL` 仍然可以覆蓋（它的優先度高於「CLI 設定」的型號）。
- **接手**：任務跑起來之後，右側那一列滑過去會出現「接手」。
  按下去會開一個**真的互動式**工作階段（PowerShell 裡跑 `claude --resume <id>`、
  `codex resume <id>`、`agy --resume <id>`、`muse resume <uuid>` 或 `opencode --session <id>`），
  接著同一段對話繼續問下去。
  **權限跟著那次任務走**：本來就是「完全放行」跑出來的，接手開的 CLI 也補上同一個旗標
  （`claude --resume <id> --dangerously-skip-permissions` 等），不然接過去第一件事又被權限擋住；
  這種工作階段在右側清單上的類型標籤旁邊會多一個「完全放行」標記。
  app 裡的 agent 任務本身不能追問，追問就是用接手。
- 這一頁的任務也可以像其他類型一樣勾「儲存此連線設定」存起來重複用。

實測到的東西（命令、事件格式、延遲、Windows 的坑、還沒解決的風險）寫在
[`docs/AGENT-SPIKE.md`](docs/AGENT-SPIKE.md)。這一頁是**單一一次執行**：
送出去、看它做完就結束。要多步驟、分支與人工批准，看下面的[工作流](#工作流)。

## 角色庫

內建那五個角色是中文的通用角色。**要更多、更專門的角色，指一個放 markdown 的資料夾**，
裡面每一個有 frontmatter 的檔案就是一個角色 —— 不必改程式，也不必重開 app。

在角色選擇器（Agent 任務或畫布節點的「角色」欄位按「選擇…」）最上面那一排設定：

| 欄位 | 說明 |
| --- | --- |
| 角色資料夾 | 預設是 `%APPDATA%\myterminal\roles`（一開始不存在，等於沒有角色庫）。打路徑按 Enter 或按「瀏覽…」選一個 |
| 重新掃描 | 在外面加了 / 改了角色檔之後按一下，不必重開 app |
| N 個角色（M 個檔案略過） | 掃出來的結果；「略過的檔案」展開看是哪些檔案、為什麼被略過 |

### 從哪裡拿一包角色

<https://github.com/Mufu/agency-agents>（MIT）有大約 300 個角色，分成
`engineering/`、`testing/`、`product/`、`design/`、`marketing/` 等目錄：

```powershell
git clone https://github.com/Mufu/agency-agents D:\agency-agents
```

然後把「角色資料夾」指到 `D:\agency-agents`。根目錄的 `divisions.json` 會被讀進來，
選擇器上的分組就寫成 `Engineering`、`Testing` 這種顯示名稱而不是目錄名。

**建議先挑一個子集。** 300 個角色在選擇器裡靠搜尋找得到，但你大概只會用到十幾個；
複製想要的那幾個檔案到自己的資料夾（保留一層目錄當分類）會好用很多。

### 檔案格式

```markdown
---
name: Code Reviewer
description: Expert code reviewer who provides constructive, actionable feedback
emoji: 👁️
---
# Code Reviewer Agent

You are **Code Reviewer**, an expert who provides thorough, constructive code reviews.
```

- `name` 是**必填**的 —— 沒有 frontmatter 或沒有 `name` 的檔案（`README.md` 之類）會被略過。
- `description` 與 `emoji` 選填，選擇器與標籤上會顯示。其餘欄位（`color`、`vibe`、`tools`…）讀進來也用不到。
- **`---` 之後的整篇 markdown 就是系統提示**，原樣送給 CLI。
- 角色 id 是 `lib:<相對路徑（去掉 .md）>`，例如 `lib:engineering/code-reviewer`；
  存進 `profiles.json` / `workflows.json` 的就是這個字串。
  **檔案搬家等於換一個角色**，原本用它的設定就會找不到（存檔時會報
  「角色不存在：… （角色庫裡找不到，確認角色資料夾）」）。
- 角色庫的角色**權限一律預設「唯讀」** —— 別人寫的提示我們讀不完，不自動給它動檔案的權力。
- `integrations/`、`strategy/`、`examples/`、`scripts/` 與點開頭的資料夾不掃
  （agency-agents 拿這幾個放轉換輸出與劇本，不是角色）。

### 要注意的地方

- **這些角色的提示是英文的**，而且很長（一個檔案兩三千字不稀奇）。
  送出去的每一次任務都會帶著整段提示，**token 用量比內建那五個高不少** ——
  內建的每個大約 50～80 個字，agency-agents 的動輒 2000～4000 token。
  跑工作流時這是每一個節點、每一次重試都要付一遍的成本。
- CLI 回的話會跟著提示的語言走，多半是英文。要中文就在任務裡講。
- 角色庫是**這台機器的設定**（存在 `%APPDATA%\myterminal\settings.json`），
  不會跟著 `workflows.json` 一起搬 —— 換一台機器要重新指資料夾。

## 工作流

把「跑一次 agent」串成「跑一串 agent，中間可以分支、可以問人」。
開啟獨立的 myterminal 工作流程式進入畫布。從右側點「執行工作流」，選一個工作流、填任務與工作目錄，再按「開始」。
**要填什麼是那份工作流自己決定的**——執行對話框的欄位照著它宣告的啟動參數長出來，
沒宣告就是一直以來的「任務」與「工作目錄」那兩個。

**每個工作流都跑在 LangGraph 上**（`@langchain/langgraph`）——
一份 JSON 定義編譯成真的 `StateGraph`，沒有自己寫的排程器。
JSON schema、節點型別、怎麼加一種新節點，見
[`docs/WORKFLOW.md`](docs/WORKFLOW.md)。

自己的工作流不必手寫 JSON：右側「工作流」那一列的**「編輯」**會打開一張
**LabVIEW 風格的畫布**——從上面的調色盤放下 Agent／條件／批准／結束節點，
拖到想要的位置，從節點右側的出口（成功／失敗、是／否、批准／退回）拉一條線到
另一個節點左側的入口就是一條連線，右側的屬性面板設每個 agent 節點的執行者
（claude／codex）、角色與提示；**沒選任何節點時，那個面板就是這份工作流的「啟動參數」**——
加一個參數（名稱、標籤、單行／多行／目錄、必填、預設、提示），提示裡就用
`{{params.<名稱>}}` 取用，執行對話框也會多出那個欄位。按「儲存」就是一份跟內建範本同格式的自訂工作流
（存進 `%APPDATA%\myterminal-workflow\workflows.json`），「儲存並執行」則是存完直接開
執行對話框。用法與規則見 [`docs/WORKFLOW.md`](docs/WORKFLOW.md) 的「畫布編輯器」。

畫布也是**監看畫面**：載入的那份工作流有執行時，每張節點卡片上就會寫著它的狀態
（執行中／等待批准／完成／失敗／已取消／略過／等待）與用掉的額度，有工作階段的卡片給一顆
**「輸出」**切過去看那個節點的終端機，停著等人的批准節點卡片上直接有**「批准」／「退回」**，
編輯列上則是這次執行的狀態與累計用量（執行中還有「取消」）。「儲存並執行」之後會**留在畫布上**，
可以看著卡片跑完；agent 節點跑起來之後，右側屬性面板會多出**「接手」**與「看輸出」。
不過**執行中的節點沒辦法追問**——節點跑的是無介面模式，中途不吃輸入，要追問就用「接手」開一個
真的互動式工作階段，或等那個節點跑完再問。細節見
[`docs/WORKFLOW.md`](docs/WORKFLOW.md) 的「畫布上的執行檢視」。

畫布上的 agent 節點還有一組**「手動操作」**，給「想自己下 prompt」的時候用：
**「開終端機」**用那個節點的工作目錄開一個互動式終端，預設是 PowerShell，
**「開終端機並啟動 Claude／Codex／Muse／OpenCode」**會再把那支 CLI 叫起來，
並把代好的提示**填進「輸入字」面板**等你看過再按「送出」（節點跑過的話還會接續它那段對話），
**「複製提示」**則只是把提示放進剪貼簿。提示裡的 `{{params.<名稱>}}` 用最近
那一次執行的參數代進去，代不出來的原樣留著；工作目錄代不出來時會先問一次。
細節見 [`docs/WORKFLOW.md`](docs/WORKFLOW.md) 的「手動操作」。

![畫布編輯器](docs/images/UI-editor.png)

內建範本**九份**（自己存的工作流放在
`%APPDATA%\myterminal-workflow\workflows.json`，跟範本同一種格式，見
[`docs/WORKFLOW.md`](docs/WORKFLOW.md) 的「自訂工作流的儲存」）。
執行對話框選到哪一個，下面就寫那一句說明：

| 範本 | 做什麼 | 順利時幾次 CLI |
| --- | --- | --- |
| **實作 → 審查 → 批准** | 工程師做、審查者看、停下來讓你決定要不要保留 | 2 |
| **軟體開發：需求 → 設計 → 實作 → 測試 → 審查** | 拆驗收清單 → 設計 → 批准設計 → 實作 → 補測試 → 審查 → 批准 | 5 |
| **修 bug：重現 → 修正 → 驗證 → 審查** | 先寫一個會失敗的測試重現 bug，再修到它會過；重現不出來就停下來 | 3 |
| **程式碼審查（唯讀）** | 只看不改，依嚴重度列出問題與檔案行號。沒有批准節點 | 1 |
| **補測試** | 補測試跑到綠（只能改測試），再確認測試有意義 | 2 |
| **重構：方案 → 批准 → 執行 → 測試** | 先看方案與風險再動手，改完跑既有測試確認行為沒變 | 4 |
| **需求分析（只規劃不動碼）** | 兩個唯讀節點，一個檔案都不會動 | 2 |
| **交叉審查：Claude 實作，Codex 審查** | 換一雙眼睛看；兩支 CLI 都要先登入 | 2 |
| **雙 AI 互驗：Antigravity 實作，Claude 審查** | Antigravity 實作、Claude 審查並來回修正；選填 Notion 頁面可共享規格與每輪驗證紀錄 | 2 |

### Workflow 與 Terminal 互通（整合設定）

任一程式右側頁尾的 **「整合」** 按鈕可獨立開關三層互通能力（雙程式共用 `%APPDATA%\myterminal\shared\integrations.json`，Notion Token 以 Windows DPAPI 加密，三項全關時維持完全離線）：

- **本機 App 直連（Windows Named Pipe）**：工作流接手或開終端時優先送到開啟中的 `myterminal` 四格並預填輸入面板（對方未開自動降級）；Terminal 工具列可按「送到工作流」直接派工。
- **Notion 任務看板同步**：同步工作流進度與可接手 `sessionId`、支援遠端 `Approval` 批准與選擇性 `Ready` 自動撿單，並在 Terminal 側欄顯示「Notion 任務」一鍵接手清單。
- **AI 共享 Notion 上下文**：支援 `{{notion.context}}` 區塊讀寫（五支 CLI 通用）或注入 `NOTION_TOKEN` 給 Notion MCP 使用。

詳細架構、Notion Database Schema 與協定見 [`docs/NOTION-INTEGRATION.md`](docs/NOTION-INTEGRATION.md)。

#### Notion 與本機直連首次設定步驟

**1. 只想讓開啟中的 Terminal 與工作流即時互通（免 Notion、完全離線）**

1. 開啟 `myterminal` 或 `myterminal 工作流`，按右下角頁尾的 **「整合」**。
2. 勾選 **「啟用 Terminal ↔ 工作流本機直連（Named Pipe）」**（以及「工作流接手節點時優先送到已開啟的 Terminal 視窗」），按 **「儲存」**。
3. 兩個程式都開著時，狀態會顯示 **「已連線（另一端開啟中）」**：
   - 在 Terminal 工具列按 **「送到工作流」**，會自動帶入目前工作階段目錄與選取／輸入字內容直接啟動工作流。
   - 在工作流畫布按 **「接手」**、**「開終端機」** 或 **「開終端機並啟動」**，會直接送到 Terminal 四格視窗（若 Terminal 沒開會自動退回本視窗開啟）。

**2. 取得 Notion Integration Token 並授權目標頁面／資料庫**

1. 打開 [Notion Integrations](https://www.notion.so/profile/integrations)，點 **「New integration」**，類型選 **Internal**，建立後複製 **Internal Integration Secret**（通常以 `ntn_` 開頭）。
2. 在 Integration 的 **Capabilities** 確認勾選 **Read content**、**Update content**、**Insert content**。
3. **最重要的一步（避免 404）**：打開你要給程式讀寫的那個 **Notion Page** 或 **Database**，點右上角 **`···`** → **Connections** → 搜尋並加入剛建立的 Integration。

**3. 在程式裡設定並測試連線**

1. 在任一程式右下角按 **「整合」**（兩個程式共用同一份設定，只需設定一次）。
2. 把 Token 貼進 **「Integration Token」**，按 **「測試連線」**，看到 `✔ 已連線` 即表示憑證有效。
3. 依需求勾選功能並按 **「儲存」**：
   - **雙 AI 互驗共享白板（開關 3）**：勾選 **「啟用 AI 共享 Notion 頁面上下文」**。
     - 預設模式 **「由 App 讀寫區塊並注入 `{{notion.context}}`」** 五支 CLI 通用，不需另外裝 MCP；若 CLI 本身已接好 Notion MCP，可切換成 **「額外注入 `NOTION_TOKEN`」**。
     - 在工作流程式執行 **「雙 AI 互驗：Antigravity 實作，Claude 審查」** 時，把該 Notion Page 網址貼進 **「Notion 共享頁面（選填）」** 即可讓兩支 AI 讀寫同一份規格與審查紀錄。
   - **Notion 任務看板同步與遠端批准（開關 2）**：
     - 在 Notion 建一個 Database 並授權給同一個 Integration，直接複製資料庫網址貼進 **「Database ID 或網址」**（程式會自動抽出 32 碼 ID）。
     - 按 **「測試連線」** 可直接檢查資料庫標題與是否缺少建議欄位；未建齊的欄位會自動略過，不會造成同步失敗。建議建立的欄位如下：

| 欄位名稱 | Notion 類型 | 用途 |
| --- | --- | --- |
| `Title`（或任意 Title 欄） | Title | 任務標題 |
| `Status` | Select | `Draft` / `Ready` / `Running` / `Needs Approval` / `Needs Human` / `Done` / `Failed` / `Rejected` |
| `Workflow` | Rich Text 或 Select | 要執行的工作流 ID（例如 `agy-claude-cross-review`） |
| `Project Cwd` | Rich Text | 本機專案完整長路徑（避免 8.3 短路徑） |
| `Run ID` | Rich Text | 工作流執行 ID（程式自動填寫） |
| `Agent Kind` | Select | `claude` / `codex` / `agy` / `muse` / `opencode` |
| `Agent Session ID` | Rich Text | 供 Terminal 一鍵接手續聊的對話 ID |
| `Permission` | Select | `readonly` / `edit` / `full` |
| `Approval` | Select | `Pending` / `Approved` / `Rejected`（在手機或網頁改為 `Approved` / `Rejected` 即可遠端批准） |
| `Machine` | Rich Text | 認領此票的機器名稱（避免多台電腦重複撿單） |
| `Cost` / `Summary` / `Last Synced` | Rich Text / Date | 估算用量、執行摘要與最後同步時間 |

     - 勾選 **「啟用 Notion Database 任務看板與遠端批准」** 並按 **「儲存」** 後，`myterminal` 右側欄就會出現 **「Notion 任務」** 清單，點 **「接手」** 即可帶回原目錄、CLI、對話 ID 與權限繼續處理。

**常見排錯**

- **`401`**：Token 貼錯或已在 Notion 後台撤銷，請重新產生並儲存。
- **`404`**：目標 Page 或 Database 尚未加入 Integration 連線（請檢查頁面右上角 **`···` → Connections**）。
- **`403`**：Integration 的 Capabilities 缺少讀取或寫入權限。

各自的節點與座標見 [`docs/WORKFLOW.md`](docs/WORKFLOW.md) 的「內建範本」。
最早的那一份「實作 → 審查 → 批准」長這樣：

```
開始 → 實作 ──ok──→ 審查 ──ok──→ 檢查 ──PASS──→ 批准 ──批准──→ 結束
                       ↑                │
                       └──── 修正 ←─FAIL─┘
```

| 節點 | 做什麼 |
| --- | --- |
| 實作 | `claude`，**工程師**角色，**可修改檔案**，提示就是你填的任務 |
| 審查 | `claude`，**審查者**角色，唯讀，看工作目錄的變更有沒有完成任務，最後一行只輸出 `PASS` 或 `FAIL` |
| 檢查 | 看審查輸出的最後一行是不是 `PASS` |
| 修正 | `claude`，工程師角色，可修改檔案，**接續「實作」那段對話**，帶著審查意見重做，最多三次 |
| 批准 | 停下來問你「要保留這次的變更嗎？」 |

agent 節點可以指定**角色**（產品經理／架構師／工程師／測試工程師／審查者）——
一段可以重複用的系統提示前言，清單上那一列會貼一個角色標籤。
五個角色各自的職責與預設權限見
[`docs/WORKFLOW.md`](docs/WORKFLOW.md) 的「角色」。

每個 agent 節點在畫面上就是**一個普通的工作階段**（名字是「實作 → 審查 → 批准 · 實作」），
有終端機、可以開紀錄、也可以「接手」。工作流清單裡點節點那一列就切到它的終端機。

清單上每個執行顯示名稱、狀態（執行中／等待批准／完成／失敗／已取消）、累計用量
（訂閱帳號是估算，所以寫成 `≈$0.175`），以及一列一個節點的狀態點。
等待批准時出現問題與「批准」「退回」，執行中出現「取消」。
同一份執行在**畫布上**也看得到（見上面的畫布那一段）。

注意事項：

- **會用掉方案的用量**。一次順利的執行是兩次 `claude` 呼叫（實作 + 審查），
  實測估算 **≈$0.175**；審查沒過每多繞一圈再加兩次。
  執行對話框有一欄**「用量上限（估算美元）」**，**留空就是不限制** ——
  只有 CLI 是用 API 金鑰登入時才會預先填 $2（那時金額才是真的帳單）。
  有填而且超過的話，那個節點會被標成失敗並收尾。
- **每個節點有逾時**，預設 600 秒，超過就取消那次 CLI 執行，節點算失敗。
- **迴圈有上限**：「修正」最多三次，用完就結束並把執行標成失敗。
- **批准可以放著**：等待批准的執行存在 LangGraph 的 checkpoint 檔
  （`%APPDATA%\myterminal-workflow\workflow-runs\<執行 id>.json`），
  **關掉 app 再開，那筆執行還在清單上，按「批准」就繼續跑**（已實測）。
  反過來，關掉 app 時還在「執行中」的接不回去（CLI 行程已經沒了），會標成失敗。
- **工作目錄是必填的**：這個範本的 agent 真的會改檔案，不能讓它掉進家目錄。
  Windows 上**不要填 8.3 短路徑**（`C:\Users\ROBERT~1\...`）：`claude` 會把它當成
  可疑路徑要求手動核准，而無介面模式核准不了，結果是 agent 什麼檔案都寫不出來。
  見 [`docs/WORKFLOW.md`](docs/WORKFLOW.md) 的「Windows 上的坑」。
- Codex 的節點走的是同一條 `IAgentRunner`；2026-09-14 用 ChatGPT 訂閱實測可以跑，
  見 [`docs/AGENT-SPIKE.md`](docs/AGENT-SPIKE.md) 的「2026-09-14 更新」。

## CLI 設定

右側面板最下面那一行（或它右邊的 ⚙）打開「CLI 設定」，一支 CLI 一列，
每一列選**登入**或 **API 金鑰**：

| CLI | 登入 | API 金鑰（環境變數） |
| --- | --- | --- |
| Claude | `claude auth login` | `ANTHROPIC_API_KEY` |
| Codex | `codex login` | `OPENAI_API_KEY` |
| Antigravity | `agy` | `GEMINI_API_KEY`（無介面會自動補 `--settings '{"modelProvider":"gemini"}'`） |
| Muse | `muse login` | `META_API_KEY` |
| OpenCode | 沒有 | 依供應商：`ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` / `OPENROUTER_API_KEY`；選「OpenCode 免費模型」則不必金鑰 |

- **登入**：按那一列的「登入」會開一個普通的工作階段跑上面那條指令，
  瀏覽器那一段由你自己在裡面走完。工作階段結束時 app 會重新探一次登入狀態，
  晶片上的字跟著換。這個模式下 app **不會**注入任何環境變數。
- **API 金鑰**：金鑰只在存的當下送進 main，之後就留在本機，
  只以環境變數注入**那一支 CLI** 的工作階段，不會給別支、也不會回到畫面上
  （欄位只顯示「已儲存」）。晶片上會直接寫「API 金鑰」——
  工作階段本來就是拿那把金鑰在跑。

- **開機的那一次探測**：四支 CLI 各要開一個行程問，跟 Electron 自己的啟動搶 CPU
  會讓視窗晚一秒多才出來，所以是視窗畫出來之後才開始探。這段期間晶片寫「偵測中…」，
  探完才換成結果。
- **重新偵測**：頁尾那一行與「CLI 設定」標題右邊各有一顆「重新偵測」。
  在 app 外面的終端機登入或登出之後按它，四支 CLI 會重探一次，晶片上的字馬上換掉，
  不必關掉 app 再開。探測期間晶片寫「偵測中…」、兩顆按鈕都停用，連按也只會探一輪。

**OpenCode 只有 API 金鑰**：它自己沒有登入流程（`opencode auth list` 只認憑證）。
那一列多了「供應商」與「型號」；填了型號，啟動指令就變成
`opencode -m <供應商>/<型號>`。型號可以用 `opencode models <供應商>` 查。
供應商選 **「OpenCode 免費模型（不需金鑰）」** 時金鑰那一格會收起來 —— 那是 opencode
自家的免費模型，型號留空就是 `mimo-v2.5-free`（組起來是 `opencode/mimo-v2.5-free`）。

### 金鑰存在哪裡

`%APPDATA%\myterminal\cli-auth.json`（Electron 的 `userData`）。
金鑰經過 Electron `safeStorage.encryptString` 加密之後才以 base64 寫進去 ——
在 Windows 上底層就是 **DPAPI**，只有這台機器的這個使用者解得開，
把檔案複製到別台機器也還原不出來（app 會把它當成「沒有金鑰」）。
檔案本身仍是可讀的 JSON，但裡面看不到明文金鑰，log 也不會印。

### 幾個要注意的地方

- **Codex**：`codex` 確實直接讀 `OPENAI_API_KEY`，但 `~/.codex/auth.json`
  裡的 ChatGPT 登入優先。要真的用金鑰，先在終端機跑一次 `codex logout`。
- **Muse**：`META_API_KEY` 的優先度**高過** `muse login` 的帳號登入。
  所以選了「登入」時 app 一定不會設這個變數，免得你以為在用訂閱、其實在刷 API 帳單。
  Muse 跑在 WSL 基礎 shell 上時，app 會把 `META_API_KEY/u` **併進**（不是覆寫）
  `WSLENV`，變數才過得去；Windows 原生執行則不必。
- Muse 的登入憑證存在 `%USERPROFILE%\.config\muse\auth.json`
  （WSL 裡是 `~/.config/muse/auth.json`）。`muse logout` 之後檔案還在、
  `providers` 會變成空的，所以 app 判斷「有沒有登入」看的是內容而不是檔案存不存在。

## 支援的工作階段類型

| 類型 | 實際執行 |
| --- | --- |
| PowerShell | `powershell.exe -NoLogo` |
| SSH (plink) | `plink.exe -ssh -no-antispoof -P <port> <user>@<host>`，見下面的「SSH 連線」 |
| Claude | PowerShell 開起來後送出 `claude` |
| Codex | 基礎 shell 開起來後送出 `codex` |
| Antigravity | 基礎 shell 開起來後送出 `agy`（Google Antigravity CLI） |
| Muse | 基礎 shell 開起來後送出 `muse`（Meta Muse Code） |
| OpenCode | 基礎 shell 開起來後送出 `opencode`；「CLI 設定」裡填了型號就是 `opencode -m <供應商>/<型號>` |
| 自訂命令 | 自行指定執行檔與參數（參數以空白分隔，雙引號裡的空白會保留，`\"` 是一個引號） |
| Agent 任務 | 五支 CLI 的無介面模式跑一次（`claude -p`／`codex exec`／`agy -p`／`muse exec`／`opencode run`），見上面的「Agent 任務」 |

這四支 CLI 的啟動指令都可以在對話框裡改（例如加參數）。改過之後 OpenCode 的型號設定
就不再套用 —— 以你自己打的那一條為準。

## SSH 連線

「新連接」選 SSH，填主機、連接埠、使用者，實際 spawn 出來的是：

```
plink.exe -ssh -no-antispoof -P <port> <user>@<host>
```

- **刻意不加 `-batch`**：主機金鑰確認、密碼這些提示要能顯示在終端機裡讓你回答。
- **`-no-antispoof`**：在 ConPTY 底下 plink 會認為終端機不可信，密碼過了之後多印一行
  `Access granted. Press Return to begin session.`，並把你打的**第一行整個吃掉**
  當成那個 Return（打 `ls` 會什麼都不做，也不會有回應）。加上這個參數就沒有那一步，
  代價是關掉 PuTTY 的防偽提示保護。
- 密碼不由本程式處理：plink 自己問，你直接打進終端機。
  （plink 預設會先試 Pageant 與金鑰，都不成才問密碼。）

第一次連某台主機時 plink 會先問金鑰：

```
The host key is not cached for this server:
  localhost (port 2222)
...
Store key in cache? (y/n, Return cancels connection, i for more info)
```

打 `y` + Enter，金鑰會存進 `HKCU\Software\SimonTatham\PuTTY\SshHostKeys`，
之後連同一台就直接跳到 `<user>@<host>'s password:`。

### 本機 SSH 測試環境

`e2e/ssh.spec.ts` 要有一台真的 sshd 才跑得動。`scripts/wsl-sshd-setup.sh` 會在 WSL 裡開一台
（可重複執行）：

```bash
wsl.exe -u root -e bash scripts/wsl-sshd-setup.sh
```

用 `wsl.exe -u root` 是因為它不需要密碼，所以腳本裡不用 `sudo`。它會動到 WSL 的這些東西：

| 動作 | 內容 |
| --- | --- |
| 安裝套件 | `openssh-server` |
| 停用 systemd 單元 | `ssh.socket`、`ssh.service`、`sshd.service`。Ubuntu 24.04 之後預設 socket activation，`ssh.socket` 把 22 寫死在 unit 裡，`sshd_config` 的 `Port` 會被無視，所以改用獨立的 sshd 行程 |
| 新增設定檔 | `/etc/ssh/sshd_config.d/myterminal-e2e.conf`：`Port 2222`、`ListenAddress 127.0.0.1`、`PasswordAuthentication yes`、`PermitRootLogin no` |
| 新增帳號 | 本機帳號 `mtssh`，密碼 `mtssh-e2e`。**這是拋棄式的測試帳號**，只存在於這台 WSL，測完就該刪掉 |
| 啟動 | `/usr/sbin/sshd`（獨立行程，不經 systemd） |

綁 `127.0.0.1` 就夠：WSL2 NAT 模式的 localhost forwarding 會把 Windows 的
`localhost:2222` 轉進 WSL（已實測），不必為了測試對 LAN 開放。

跑測試：

```bash
npm run e2e:ssh
```

用完還原：

```bash
wsl.exe -u root -e bash scripts/wsl-sshd-teardown.sh            # 停 sshd、刪設定檔與 mtssh
wsl.exe -u root -e bash scripts/wsl-sshd-teardown.sh --purge    # 連 openssh-server 一起移除
```

不加 `--purge` 的話 `openssh-server` 會留著，systemd 的 ssh 單元維持在停用狀態
（這台機器本來就沒在跑 sshd，所以腳本不會自作主張把它們打開）。

## 前置需求

- Windows 10 / 11
- Node.js 20 以上（開發用；本專案在 Node 24 上開發）
- 依你要用的類型另外需要：
  - SSH：[PuTTY](https://www.putty.org/) 的 `plink.exe`
    （會找 `C:\Program Files\PuTTY\plink.exe`，找不到就改走 PATH）
  - Claude / Codex：`claude` 或 `codex` 要在 PATH 上
  - Muse：Meta Muse Code，Windows 有官方安裝程式，在 PowerShell 裡跑
    `irm https://dev.meta.ai/install.ps1 | iex`
    （裝到 `%LOCALAPPDATA%\Programs\muse`，安裝程式會把它加進使用者 PATH）
  - OpenCode：`npm i -g opencode-ai`

> 裝完新的 CLI 之後要**重開 myterminal**：工作階段繼承的是 app 啟動當下的 PATH，
> 開著的 app 不會看到安裝程式剛加進去的路徑。

`node-pty` 內附 `win32-x64` 的預先建置檔，搭配本專案釘住的 `electron@44.2.0`
不需要 `electron-rebuild`。

## 指令

```bash
npm install      # 安裝相依套件
npm run dev      # 開發模式（electron-vite，支援熱更新）
npm test         # 單元測試（Vitest）
npm run build    # 建置到 out/
npm run e2e      # 先 build 再跑 Playwright 端到端測試（工作階段、工具列、對話框、畫布、主題、穩定性、打包版），截圖寫到 test-results/
npm run test:coverage # 單元測試覆蓋率（v8），報告在 coverage/
npm run e2e:ssh  # SSH 端到端測試，要先開好本機 sshd，見「本機 SSH 測試環境」
npm run e2e:agent # Agent 任務端到端測試，會真的呼叫 CLI（要登入；訂閱帳號只用額度）
npm run e2e:workflow # 工作流範本端到端測試，會真的呼叫 claude（要登入；訂閱帳號只用額度）
npm run dist     # 打包 Terminal 到 dist/terminal/
npm run dist:workflow # 打包工作流程式到 dist/workflow/
```

測試分層、隔離原則、各 spec 涵蓋什麼，以及 2026-09-14 測試回合找到並修掉的問題，見 [`docs/TESTING.md`](docs/TESTING.md)。

## 打包成執行檔

```bash
npm run dist
npm run dist:workflow
```

打包會先建置 Electron，再產生 Windows 檔案。Terminal 放在 `dist/terminal/`，工作流放在 `dist/workflow/`。下表以 Terminal 的檔名為例。

| 檔案 | 每次啟動要等 | 說明 |
| --- | --- | --- |
| `myterminal-<版本>-win.zip` | 約 3～4 秒 | 解壓一次到任何資料夾，之後跑裡面的 `myterminal.exe`。不必安裝，也沒有每次啟動的解壓等待 |
| `myterminal-<版本>-setup.exe` | 幾乎不用等 | NSIS 安裝檔，安裝到目前使用者（不需要系統管理員），會建立桌面與開始功能表捷徑，並可從「應用程式與功能」移除 |
| `myterminal-<版本>-portable.exe` | **約 40 秒** | 免安裝單檔，雙擊就跑；代價是每次啟動都要重新解壓約 250 MB（見下面） |
| `dist/terminal/win-unpacked/` | 約 3～4 秒 | 未壓縮的目錄版，開發時最方便直接測（zip 裝的就是這個目錄） |

打包設定在 [`electron-builder.yml`](electron-builder.yml)。`dist/` 已經在 `.gitignore` 裡，不要 commit 產物。

注意事項：

- **`npmRebuild: false`**：electron-builder 預設會用 `@electron/rebuild` 從原始碼重建原生模組，
  在沒有裝 Visual Studio 的機器上會直接失敗。`node-pty` 1.1.0 本來就內附
  `win32-x64` 預先建置檔且與 `electron@44.2.0` 的 ABI 相容，所以關掉重建。
- **`asarUnpack: node_modules/node-pty/**`**：`pty.node`、`conpty.dll`、`OpenConsole.exe`
  以及 node-pty 會 fork 出來的 `conpty_console_list_agent.js` 都必須是真實檔案，
  留在 asar 裡會載入失敗。
- **portable 版每次啟動都要等**：單檔 exe 會先把約 250 MB 的內容解壓到
  `%TEMP%\<亂數目錄>\` 再啟動，實測從雙擊到視窗出現約 40 秒，而且**不只第一次** ——
  關掉時那個目錄會被清乾淨，所以下次啟動整段重來。這是 electron-builder 的
  portable 目標本來的行為，不是 app 裡的東西。想要單檔就接受這 40 秒；
  不想等就用 zip 或安裝版，它們啟動都是 3～4 秒。
- **沒有簽章、沒有自訂圖示**：用 Electron 預設圖示；未簽章的 exe 第一次執行
  Windows SmartScreen 會跳警告，選「仍要執行」即可。

`e2e/editor.spec.ts` 是畫布編輯器的端到端：加一個 agent 節點、設角色、用滑鼠把
三個節點接起來、儲存，再確認執行對話框的「自訂」分組看得到它。它不呼叫任何 CLI，
所以不花錢，跟冒煙測試一樣屬於預設的 `npm run e2e`（截圖在 `test-results/editor.png`）。

`e2e/packaged.spec.ts` 會用 `dist/terminal/win-unpacked/myterminal.exe` 重跑一次冒煙測試，
確認 asar 外面的 node-pty 真的能開出 PowerShell；沒有打包過的話這個測試會自動 skip。

## 怎麼加一種新的工作階段類型

架構刻意把「類型知識」集中在少數幾個地方，加一種新類型只要動這五處：

1. `src/shared/profile.ts`：在 `ConnectionProfile` 判別聯集加一個成員，
   並在 `TYPE_LABELS` 補上顯示名稱（互動式 CLI 再加進 `CLI_TYPES`）。
2. `src/main/shell-factory.ts`：在 `create()` 的 `switch` 加一個 `case`，
   回傳 `{ file, args, cwd, env, startupCommand? }`。TypeScript 會強迫你補齊。
3. `src/shared/validate-profile.ts`：如果有必填欄位就加驗證規則。
4. `src/renderer/index.html` + `new-connection-dialog.ts`：
   在 `<select id="f-type">` 加一個選項，需要額外欄位就加一組
   `<div class="field-group" data-for="...">` 並在 `GROUP_FOR` 對應上去。
5. `src/renderer/profile-list-view.ts`：`profileMeta()` 的 `switch` 加一個 `case`，
   決定「已儲存連線」那一列要顯示什麼。TypeScript 一樣會強迫你補齊。

`SessionManager`、IPC、renderer 的其他部分都不必改。

唯一的例外是 **Agent 任務**：它不開 shell，所以不走 `ShellFactory`，
而是由 `SessionManager` 交給 `IAgentRunner`，見
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 的「Agent 任務」。

架構細節見 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。
