import '@xterm/xterm/css/xterm.css';
import './styles.css';

import { AppState, MAX_VISIBLE_TERMINALS } from './app-state';
import type { TerminalPlacement } from './app-state';
import { DEFAULT_TERMINAL_FONT_SIZE, TerminalView } from './terminal-view';
import { SessionListView } from './session-list-view';
import { ProfileListView } from './profile-list-view';
import { NotionTaskListView } from './notion-task-list-view';
import { CliStatusView } from './cli-status-view';
import { NewConnectionDialog } from './new-connection-dialog';
import type { NewConnectionType } from './new-connection-dialog';
import { CliSettingsDialog, cliCanOpen } from './cli-settings-dialog';
import { IntegrationSettingsDialog } from './integration-settings-dialog';
import { SendToWorkflowDialog } from './send-to-workflow-dialog';
import { RolePickerDialog } from './role-picker-dialog';
import { InputPanel } from './input-panel';
import { AssistantPanel } from './assistant-panel';
import { Toolbar } from './toolbar';
import { LayoutResizer } from './layout-resizer';
import {
  NewConnectionCommand,
  ToggleInputPanelCommand,
  CopySelectionCommand,
  PasteCommand,
  ToggleLogCommand,
  ClearScreenCommand,
  SendInputCommand,
  SwitchThemeCommand,
  ConnectFromProfileCommand,
  RemoveProfileCommand,
  TakeOverCommand,
  OpenCliSettingsCommand,
  RefreshCliAuthCommand,
  ToggleAssistantCommand,
  AskAssistantCommand,
  ResetAssistantCommand,
  CancelAssistantCommand,
  errorText,
} from './commands';
import { ThemeStore } from './theme';
import type { ClipboardPort, ConfirmPort } from './ports';
import { isCliType, TYPE_LABELS } from '../shared/profile';
import type { ConnectionProfile, SavedProfile } from '../shared/profile';
import type { AgentPermission } from '../shared/agent';
import type { CliId } from '../shared/cli-auth';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`找不到元素 #${id}`);
  return el as T;
};

// 主題要在畫面畫出來之前就套上去，所以是第一件事。
const themeStore = new ThemeStore();
new LayoutResizer();

const api = window.myterminal;
const isWorkflow = api.appKind === 'workflow';
document.documentElement.dataset.app = api.appKind;
if (isWorkflow) document.title = 'myterminal 工作流';
const state = new AppState();

/** sessionId -> TerminalView。最多四個檢視會同時顯示。*/
const terminals = new Map<string, TerminalView>();
/**
 * 還沒認領的輸出。main 送 session:data 可能比 createSession 的回覆更早到
 * (agent 任務的第一行標題就是同步發出的)，那時還不知道 id 對應哪個 TerminalView。
 */
const pendingData = new Map<string, string>();
const terminalsEl = $<HTMLDivElement>('terminals');
const emptyHint = $<HTMLDivElement>('empty-hint');
const addPane = $<HTMLButtonElement>('btn-add-pane');
const launchFeedback = $<HTMLElement>('launch-feedback');
const continueCliLaunch = $<HTMLButtonElement>('continue-cli-launch');
const fontSizeSelect = $<HTMLSelectElement>('terminal-font-size');
const fontSizeKey = 'myterminal.terminalFontSize';
const savedFontSize = localStorage.getItem(fontSizeKey) ?? '';
fontSizeSelect.value = Array.from(fontSizeSelect.options).some((option) => option.value === savedFontSize)
  ? savedFontSize : String(DEFAULT_TERMINAL_FONT_SIZE);
fontSizeSelect.addEventListener('change', () => {
  const size = Number(fontSizeSelect.value);
  if (!Number.isInteger(size) || size < 10 || size > 16) return;
  localStorage.setItem(fontSizeKey, String(size));
  for (const view of terminals.values()) view.setFontSize(size);
});

const activeTerminal = (): TerminalView | null =>
  state.activeSessionId ? (terminals.get(state.activeSessionId) ?? null) : null;

const clipboard: ClipboardPort = {
  readText: () => api.readClipboardText(),
  writeText: (text) => api.writeClipboardText(text),
};

/**
 * 還沒收到 id 的 createSession 個數。main 自己開的工作階段要補一個終端機檢視
 * (見 adoptTerminal)，但這期間 state 裡可能已經有一個「檢視還沒認領 id」的
 * 工作階段，補下去會變成同一個 id 兩個檢視。
 */
let pendingCreates = 0;
const pendingPlacements = new Map<string, string>();

function syncLaunchFeedback(): void {
  launchFeedback.hidden = pendingPlacements.size === 0;
  launchFeedback.textContent = [...pendingPlacements.values()].join(' · ');
}

/** 建立工作階段。先用保守的初始尺寸 spawn，拿到 id 後才掛入可見格子。 */
async function createSession(profile: ConnectionProfile, placement?: TerminalPlacement): Promise<void> {
  const target = typeof placement === 'object' ? placement.replace : placement;
  if (target && pendingPlacements.has(target)) return;
  if (target) {
    const name = state.sessions.find((session) => session.id === target)?.name;
    const destination = name ? `（${name}）` : target === 'background' ? '（背景）' : '';
    pendingPlacements.set(target, `正在開啟 ${TYPE_LABELS[profile.type]}${destination}…`);
    syncLaunchFeedback();
  }
  pendingCreates += 1;

  try {
    // Do not insert an anonymous pane before main returns its id.  Otherwise a created
    // event can temporarily show five panes, or claim output for the wrong create call.
    const info = await api.createSession(profile, 80, 24);
    const view = adoptTerminal(info.id);
    // main 的 created 事件「通常」比 invoke 的回覆更早到，但兩者走不同的 IPC 佇列，
    // 順序沒有保證。反過來的時候 state.sessions 還看不到這個 id，
    // 下面的 syncTerminals() 就會把剛建好的 view 當成殘留的清掉 (畫面一片空白)。
    if (!state.sessions.some((s) => s.id === info.id)) {
      state.setSessions([...state.sessions, info], !placement);
    }
    if (placement) state.placeSession(info.id, placement);
    else state.setActive(info.id);
    // 在畫布上開的新連接也要看得到；畫布上沒存的東西留著，只是不顯示。
    if (placement !== 'background') state.showTerminal();
    syncTerminals();
    // The pane starts hidden so it cannot become an anonymous fifth grid cell.
    // Force one resize after it is visible; FitAddon otherwise may keep the 80x24
    // spawn dimensions when its first measured size happens to match the new grid.
    view.resize(true);
  } catch (error) {
    alert(`建立工作階段失敗：${errorText(error)}`);
  } finally {
    if (target) pendingPlacements.delete(target);
    syncLaunchFeedback();
    pendingCreates -= 1;
    syncTerminals();
  }
}

/**
 * main 自己開的工作階段 (工作流的節點) 沒有經過 createSession，
 * 所以第一次在清單裡看到它的時候要補一個終端機檢視，
 * 點節點那一列才有東西可以看。
 */
function adoptTerminal(id: string): TerminalView {
  const view = new TerminalView(
    terminalsEl,
    {
      onInput: (data) => void api.write(id, data),
      onResize: (cols, rows) => void api.resize(id, cols, rows),
      onActivate: () => state.setActive(id),
      onHide: () => state.removeVisibleSession(id),
    },
    themeStore,
    Number(fontSizeSelect.value),
    clipboard,
  );
  view.setSessionId(id);
  view.hide();
  terminals.set(id, view);

  const buffered = pendingData.get(id);
  if (buffered !== undefined) {
    view.write(buffered);
    pendingData.delete(id);
  }
  return view;
}

/**
 * 上一次把焦點交出去的工作階段。syncTerminals() 每次狀態變動都會跑，
 * 每次都 focus() 會把使用者正在輸入字面板裡打的字 (含 IME 正在組的字) 搶走，
 * 所以只有真的換了工作階段才搶。
 */
let focusedSessionId: string | null = null;

/** 讓畫面上顯示的終端機與 AppState 一致，並清掉已關閉工作階段的檢視。*/
function syncTerminals(): void {
  const alive = new Set(state.sessions.map((s) => s.id));
  const visible = new Set(state.visibleSessionIds);
  terminalsEl.dataset.count = String(visible.size);
  addPane.hidden = visible.size !== MAX_VISIBLE_TERMINALS - 1;
  if (pendingCreates === 0) {
    for (const id of alive) if (!terminals.has(id)) adoptTerminal(id);
  }
  for (const [id, view] of terminals) {
    if (!alive.has(id)) {
      view.dispose();
      terminals.delete(id);
      continue;
    }
    if (visible.has(id)) {
      view.element.style.order = String(state.visibleSessionIds.indexOf(id));
      view.setLabel(state.sessions.find((session) => session.id === id)?.name ?? id);
      view.setActive(id === state.activeSessionId);
      view.show();
      if (id === state.activeSessionId && focusedSessionId !== id && state.view === 'terminal') {
        const focused = document.activeElement;
        const editing = focused?.closest('#input-panel, #assistant-panel, dialog, [contenteditable="true"]') !== null;
        focusedSessionId = id;
        if (!editing) view.focus();
      }
    } else {
      view.setActive(false);
      view.hide();
    }
  }
  if (state.activeSessionId === null) focusedSessionId = null;
  emptyHint.hidden = visible.size > 0;
  syncCliContinuation();
}

const confirmRemove: ConfirmPort = (message) => window.confirm(message);

// 角色選擇器：新連接對話框與畫布的屬性面板共用同一個。
const rolePicker = new RolePickerDialog(state, api);

let advancedPlacement: TerminalPlacement | undefined;
const dialog = new NewConnectionDialog((profile, save) => {
  // 勾了儲存時 validateProfile 已經確保名稱不是空的，所以這裡的轉型是安全的。
  // 存不進去 (例如目錄唯讀) 要讓使用者知道，不能默默失敗。
  if (save) {
    void api
      .saveProfile(profile as SavedProfile)
      .catch((error: unknown) => alert(`儲存連線設定失敗：${errorText(error)}`));
  }
  void createSession(profile, advancedPlacement);
}, rolePicker, api, () => state.roles);

const inputPanel = new InputPanel(
  {
    panel: $<HTMLElement>('input-panel'),
    textarea: $<HTMLTextAreaElement>('input-text'),
    targetName: $<HTMLElement>('input-target-name'),
    targetDot: $<HTMLElement>('input-target-dot'),
    keep: $<HTMLInputElement>('input-keep'),
  },
  state,
  // Ctrl+Enter 跟工具列的「送出」是同一件事；sendInput 在下面才建得出來
  // (它需要這個面板)，所以這裡用一個晚一點才會被呼叫的函式繞開。
  () => void sendInput.execute(),
  (visible) => {
    const terminal = activeTerminal();
    terminal?.resize();
    // 收起來的時候焦點要還給終端機；打開的時候留在輸入區 (面板自己會 focus)。
    if (!visible) terminal?.focus();
  },
  // 輸入區被拉高 / 拉矮之後終端機少了 / 多了那幾個 row。
  () => activeTerminal()?.resize(),
);

const sendInput = new SendInputCommand(state, api, inputPanel, activeTerminal);

const toggleAssistant = new ToggleAssistantCommand(state);
if (!isWorkflow) {
  /**
   * 助理：右下角那一格。同一個元素開開關關，關掉不會清掉對話。
   * askAssistant 在下面才建得出來 (它需要這個面板)，所以用晚一點才呼叫的函式繞開。
   */
  const assistantPanel = new AssistantPanel(
    {
      panel: $<HTMLElement>('assistant-panel'),
      messages: $<HTMLElement>('assistant-messages'),
      empty: $<HTMLElement>('assistant-empty'),
      chips: [...document.querySelectorAll<HTMLButtonElement>('.assistant-chip')],
      input: $<HTMLTextAreaElement>('assistant-input'),
      send: $<HTMLButtonElement>('assistant-send'),
      cancel: $<HTMLButtonElement>('assistant-cancel'),
      status: $<HTMLElement>('assistant-status'),
    },
    state,
    () => void askAssistant.execute(),
  );

  const askAssistant = new AskAssistantCommand(api, state, assistantPanel);

  $<HTMLButtonElement>('assistant-close').addEventListener('click', () => toggleAssistant.execute());
  $<HTMLButtonElement>('assistant-reset').addEventListener('click', () => {
    void new ResetAssistantCommand(api, assistantPanel).execute();
  });
  $<HTMLButtonElement>('assistant-cancel').addEventListener('click', () => {
    void new CancelAssistantCommand(api).execute();
  });
  api.onAssistantEvent((event) => assistantPanel.handle(event));
} else {
  $('assistant-panel').remove();
}

const themeSelect = $<HTMLSelectElement>('theme-select');
themeSelect.value = themeStore.get();

new Toolbar(state, {
  newConnection: new NewConnectionCommand({ open: () => {
    advancedPlacement = undefined;
    dialog.open();
  } }),
  toggleInput: new ToggleInputPanelCommand(state),
  copy: new CopySelectionCommand(activeTerminal, clipboard),
  paste: new PasteCommand(activeTerminal, clipboard),
  toggleLog: new ToggleLogCommand(state, api),
  clear: new ClearScreenCommand(activeTerminal),
  send: sendInput,
  switchTheme: new SwitchThemeCommand(themeStore, () => themeSelect.value),
  toggleAssistant,
});

new SessionListView(
  $<HTMLUListElement>('session-list'),
  $<HTMLElement>('session-count'),
  state,
  (id) => void api.close(id),
  (session) =>
    new TakeOverCommand((p) => {
      if (!isWorkflow) {
        void createSession(p);
        return;
      }
      void api
        .bridgeSendToTerminal({ profile: p })
        .then((res) => {
          if (res.delivered !== 'terminal') void createSession(p);
        })
        .catch(() => void createSession(p));
    }, session).execute(),
  (id) => state.addVisibleSession(id),
  (id) => state.removeVisibleSession(id),
);

if (!isWorkflow) {
  new ProfileListView(
    $<HTMLUListElement>('profile-list'),
    $<HTMLElement>('profile-count'),
    state,
    (profile) => new ConnectFromProfileCommand((p) => void createSession(p), profile).execute(),
    (name) => void new RemoveProfileCommand(api, confirmRemove, name).execute(),
  );
  new NotionTaskListView(
    $<HTMLElement>('notion-panel-head'),
    $<HTMLUListElement>('notion-task-list'),
    $<HTMLElement>('notion-count'),
    $<HTMLButtonElement>('btn-notion-refresh'),
    state,
    {
      onTakeOver: (profile) => void createSession(profile, currentPlacement()),
      onRefresh: () => void api.refreshNotionTasks().then((tasks) => state.setNotionTasks(tasks)),
      onMarkDone: (task) =>
        void api
          .markNotionTaskDone(task.pageId)
          .then((tasks) => state.setNotionTasks(tasks))
          .catch((error) => alert(`更新 Notion 任務失敗：${errorText(error)}`)),
      onOpenUrl: (url) => void api.openNotionUrl(url),
    },
  );
  api.onProfilesChanged((profiles) => state.setProfiles(profiles));
  api.onNotionTasksChanged((tasks) => state.setNotionTasks(tasks));
  api.onNotionStatusChanged((status) => state.setNotionStatus(status));
  void api.listProfiles().then((profiles) => state.setProfiles(profiles));
  void api.notionTasks().then((tasks) => state.setNotionTasks(tasks));
} else {
  $('profile-panel-head').remove();
  $('profile-list').remove();
  $('notion-panel-head').remove();
  $('notion-task-list').remove();
}

const refreshCliAuth = new RefreshCliAuthCommand(api, state);
const refreshCliButton = $<HTMLButtonElement>('btn-cli-refresh');
// 整條頁尾就是「CLI 設定」的入口，所以這顆按鈕不能讓事件冒上去開對話框。
refreshCliButton.addEventListener('click', (event) => {
  event.stopPropagation();
  void refreshCliAuth.execute();
});

const integrationSettingsDialog = new IntegrationSettingsDialog(state, api);
$<HTMLButtonElement>('btn-integrations').addEventListener('click', (event) => {
  event.stopPropagation();
  integrationSettingsDialog.open();
});

const sendToWorkflowButton = $<HTMLButtonElement>('btn-send-workflow');
if (!isWorkflow) {
  const sendToWorkflowDialog = new SendToWorkflowDialog(api);
  const syncBridgeButton = (): void => {
    sendToWorkflowButton.hidden = !state.integrationSettings?.localBridge.enabled;
  };
  state.subscribe(syncBridgeButton);
  syncBridgeButton();
  sendToWorkflowButton.addEventListener('click', () => {
    const active = state.activeSession();
    const selection = activeTerminal()?.getSelection().trim() ?? '';
    const task = selection || inputPanel.getText().trim();
    void sendToWorkflowDialog.open({ cwd: active?.cwd, task });
  });
} else {
  sendToWorkflowButton.remove();
  $('send-to-workflow').remove();
}

new CliStatusView(
  {
    claude: $<HTMLElement>('cli-claude'),
    codex: $<HTMLElement>('cli-codex'),
    agy: $<HTMLElement>('cli-agy'),
    muse: $<HTMLElement>('cli-muse'),
    opencode: $<HTMLElement>('cli-opencode'),
  },
  refreshCliButton,
  state,
);

let cliLaunchPlacement: TerminalPlacement | undefined;
let cliLaunchCwd: string | undefined;
let cliLaunchPermission: AgentPermission | undefined;
let pendingCliLogin: {
  id: CliId;
  sessionId: string;
  placement: TerminalPlacement;
  cwd?: string;
  permission?: AgentPermission;
} | undefined;

function currentPlacement(): TerminalPlacement {
  const id = state.activeSessionId;
  return state.visibleSessionIds.length === MAX_VISIBLE_TERMINALS && id ? { replace: id } : 'split';
}

function createCliSession(
  id: CliId,
  placement: TerminalPlacement,
  cwd?: string,
  permission?: AgentPermission,
): void {
  void createSession({ type: id, baseShell: 'powershell', cwd, permission }, placement);
}

const cliSettingsDialog = new CliSettingsDialog(state, api, async (sessionId, id) => {
  const placement = cliLaunchPlacement ?? currentPlacement();
  if (cliLaunchPlacement) {
    pendingCliLogin = { id, sessionId, placement, cwd: cliLaunchCwd, permission: cliLaunchPermission };
  }
  cliLaunchPlacement = undefined;
  cliLaunchCwd = undefined;
  cliLaunchPermission = undefined;
  // 登入由 main 建立。先同步清單，再將它放到選定的格子。
  state.setSessions(await api.list(), false);
  if (placement === 'background') state.setActive(sessionId);
  else if (typeof placement === 'object' || state.visibleSessionIds.length < MAX_VISIBLE_TERMINALS) {
    state.placeSession(sessionId, placement);
  } else {
    state.setActive(sessionId);
  }
  state.showTerminal();
}, (id) => {
  createCliSession(id, currentPlacement());
});
const openCliSettings = new OpenCliSettingsCommand(cliSettingsDialog);
$<HTMLElement>('cli-status').addEventListener('click', () => {
  cliLaunchPlacement = undefined;
  cliLaunchCwd = undefined;
  cliLaunchPermission = undefined;
  openCliSettings.execute();
});

function openCliIn(
  id: CliId,
  placement: TerminalPlacement,
  cwd?: string,
  permission?: AgentPermission,
): void {
  if (cliCanOpen(state, id)) {
    createCliSession(id, placement, cwd, permission);
    return;
  }
  cliLaunchPlacement = placement;
  cliLaunchCwd = cwd;
  cliLaunchPermission = permission;
  cliSettingsDialog.open(id, (selected) => {
    cliLaunchPlacement = undefined;
    cliLaunchCwd = undefined;
    cliLaunchPermission = undefined;
    createCliSession(selected, placement, cwd, permission);
  });
}

function syncCliContinuation(): void {
  const login = pendingCliLogin;
  continueCliLaunch.hidden = !login;
  if (!login) return;
  const running = state.sessions.find((session) => session.id === login.sessionId)?.state === 'running';
  continueCliLaunch.disabled = running || state.cliProbing;
  continueCliLaunch.textContent = running
    ? `完成登入後可繼續開啟 ${TYPE_LABELS[login.id]}`
    : `繼續開啟 ${TYPE_LABELS[login.id]}`;
}

continueCliLaunch.addEventListener('click', async () => {
  const login = pendingCliLogin;
  if (!login) return;
  try {
    await refreshCliAuth.execute();
  } catch (error) {
    alert(`重新偵測失敗：${errorText(error)}`);
    return;
  }
  pendingCliLogin = undefined;
  syncCliContinuation();
  const placement = login.placement !== 'background' && state.visibleSessionIds.includes(login.sessionId)
    ? { replace: login.sessionId } : login.placement;
  openCliIn(login.id, placement, login.cwd, login.permission);
});

const quickLaunch = $<HTMLDialogElement>('quick-launch');
const launchPlacement = $<HTMLFieldSetElement>('launch-placement');
const launchCwd = $<HTMLInputElement>('launch-cwd');
const launchCwdPath = $<HTMLOutputElement>('launch-cwd-path');
const launchCwdBrowse = $<HTMLButtonElement>('launch-cwd-browse');
const launchPermissionSelect = $<HTMLSelectElement>('launch-permission');
let quickPlacement: TerminalPlacement = 'split';
let launchDirectoryRevision = 0;

function launchDirectory(): string | undefined {
  return launchCwd.value.trim() || undefined;
}

function launchPermission(): AgentPermission | undefined {
  return (launchPermissionSelect.value || undefined) as AgentPermission | undefined;
}

function resolveLaunchDirectory(): Promise<string> {
  return api.connectionDirectory({ cwd: launchCwd.value.trim(), useHome: false });
}

async function refreshLaunchDirectory(): Promise<void> {
  const revision = ++launchDirectoryRevision;
  const path = await resolveLaunchDirectory().catch(() => '無法取得啟動目錄');
  if (revision === launchDirectoryRevision && quickLaunch.open) launchCwdPath.textContent = path;
}

async function browseLaunchDirectory(): Promise<void> {
  launchCwdBrowse.disabled = true;
  try {
    const path = await api.pickConnectionDirectory(await resolveLaunchDirectory());
    if (!path || !quickLaunch.open) return;
    launchCwd.value = path;
    void refreshLaunchDirectory();
    launchCwd.focus();
  } catch {
    alert('無法開啟資料夾選擇器');
  } finally {
    launchCwdBrowse.disabled = false;
  }
}

launchCwd.addEventListener('input', () => void refreshLaunchDirectory());
launchCwd.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') event.preventDefault();
});
launchCwdBrowse.addEventListener('click', () => void browseLaunchDirectory());

function showQuickLaunch(): void {
  quickPlacement = currentPlacement();
  launchPlacement.hidden = typeof quickPlacement !== 'object';
  $<HTMLInputElement>('launch-replace').checked = true;
  $('launch-target').textContent = launchPlacement.hidden ? '' : state.activeSession()?.name ?? '';
  $<HTMLDetailsElement>('launch-more').open = false;
  quickLaunch.showModal();
  void refreshLaunchDirectory();
}

function selectedPlacement(): TerminalPlacement {
  if (!launchPlacement.hidden && $<HTMLInputElement>('launch-background').checked) {
    return 'background';
  }
  return quickPlacement;
}

function openAdvanced(type?: NewConnectionType): void {
  advancedPlacement = selectedPlacement();
  const cwd = launchCwd.value.trim();
  const permission = launchPermissionSelect.value as AgentPermission | '';
  quickLaunch.close();
  dialog.open(type, cwd, permission);
}

for (const button of quickLaunch.querySelectorAll<HTMLButtonElement>('button[data-launch]')) {
  button.addEventListener('click', () => {
    const type = button.dataset.launch as NewConnectionType;
    if (type !== 'powershell' && !isCliType(type)) {
      openAdvanced(type);
      return;
    }
    const placement = selectedPlacement();
    const cwd = launchDirectory();
    const permission = launchPermission();
    quickLaunch.close();
    if (isCliType(type)) openCliIn(type, placement, cwd, permission);
    else void createSession({ type, cwd }, placement);
  });
}
$('launch-advanced').addEventListener('click', () => openAdvanced());
for (const id of ['btn-quick-launch', 'btn-first-pane', 'btn-add-pane']) {
  $(id).addEventListener('click', showQuickLaunch);
}

async function initialize(): Promise<void> {
  if (isWorkflow) {
    const { mountWorkflow } = await import('./workflow-workspace');
    mountWorkflow({
      api, state, clipboard, confirmRemove, rolePicker, inputPanel, createSession,
      onRoleScan: (result) => rolePicker.showScan(result),
    });
  }

  state.subscribe(syncTerminals);
  api.onSessionsChanged((sessions) => state.setSessions(sessions, pendingPlacements.size === 0));
  // 登入流程跑完之後 main 重探的結果。
  api.onCliAuthChanged((auth) => state.setCliAuth(auth));
  api.onIntegrationsChanged((settings) => state.setIntegrationSettings(settings));
  api.onBridgeSessionOpened(({ sessionId, prefillInput }) => {
    void api.list().then((sessions) => {
      state.setSessions(sessions, false);
      state.placeSession(sessionId, currentPlacement());
      state.showTerminal();
      syncTerminals();
      terminals.get(sessionId)?.resize(true);
      if (prefillInput) {
        state.showInputPanel();
        inputPanel.setText(prefillInput);
      }
    });
  });
  api.onBridgeFocusSession(({ sessionId }) => {
    if (!sessionId) return;
    state.setActive(sessionId);
    state.showTerminal();
    syncTerminals();
  });
  api.onData(({ id, data }) => {
    const view = terminals.get(id);
    if (view) view.write(data);
    else pendingData.set(id, (pendingData.get(id) ?? '') + data);
  });
  api.onExit(({ id }) => terminals.get(id)?.write('\r\n\x1b[33m[工作階段已結束]\x1b[0m\r\n'));

  window.addEventListener('resize', () => {
    for (const id of state.visibleSessionIds) terminals.get(id)?.resize();
  });

  void api.list().then((sessions) => state.setSessions(sessions));
  void api.cliAuth().then((auth) => state.setCliAuth(auth));
  // 使用者自己選的登入方式：晶片上的字以它為準 (選了金鑰就是拿金鑰在跑)。
  void api.cliSettings().then((settings) => state.setCliSettings(settings));
  void api.integrationSettings().then((settings) => state.setIntegrationSettings(settings));
  // 角色庫：開機掃一次，選擇器的標頭 (資料夾、掃出幾個) 也是同一份結果。
  void api.listRoles().then((result) => {
    state.setRoles(result.roles);
    rolePicker.showScan(result);
  });
}

void initialize();
