import type { SessionInfo } from '../shared/session';
import type { SavedProfile } from '../shared/profile';
import type { RunState } from '../shared/workflow';
import type { CliAuthSetting, CliAuthStatus, CliId } from '../shared/cli-auth';
import type {
  IntegrationSettings,
  NotionSyncRuntimeStatus,
  NotionTaskSummary,
} from '../shared/integrations';
import type { RoleInfo } from '../shared/roles';
import { ROLES } from '../shared/roles';

type Listener = () => void;

export type MainView = 'terminal' | 'editor' | 'roles';
export const MAX_VISIBLE_TERMINALS = 4;
export type TerminalPlacement = 'split' | 'background' | { replace: string };

/**
 * AppState — renderer 端唯一的狀態來源，Observer。
 * 各個 View 訂閱它並在通知時重畫；Command 只透過它讀取目前作用中的工作階段。
 */
export class AppState {
  private listeners = new Set<Listener>();
  private _sessions: SessionInfo[] = [];
  private _activeSessionId: string | null = null;
  private _visibleSessionIds: string[] = [];
  private _inputPanelVisible = false;
  private _profiles: SavedProfile[] = [];
  private _runs: RunState[] = [];
  private _cliAuth: CliAuthStatus | null = null;
  private _cliSettings: Record<CliId, CliAuthSetting> | null = null;
  private _cliProbing = false;
  private _integrationSettings: IntegrationSettings | null = null;
  private _notionTasks: NotionTaskSummary[] = [];
  private _notionStatus: NotionSyncRuntimeStatus = { state: 'disabled' };
  private _view: MainView = 'terminal';
  private _assistantOpen = false;
  private _assistantBusy = false;
  // 開機時先給內建那五個，roles:list 回來之後才接上角色庫。
  private _roles: RoleInfo[] = [...ROLES];

  get sessions(): SessionInfo[] {
    return this._sessions;
  }

  get activeSessionId(): string | null {
    return this._activeSessionId;
  }

  get visibleSessionIds(): readonly string[] {
    return this._visibleSessionIds;
  }

  get inputPanelVisible(): boolean {
    return this._inputPanelVisible;
  }

  get profiles(): SavedProfile[] {
    return this._profiles;
  }

  get runs(): RunState[] {
    return this._runs;
  }

  /** 內建 + 角色庫；角色晶片、選擇器與驗證都只看這一份。*/
  get roles(): RoleInfo[] {
    return this._roles;
  }

  /** 四支 CLI 實際的登入狀態；探測回來之前是 null。*/
  get cliAuth(): CliAuthStatus | null {
    return this._cliAuth;
  }

  /** 使用者在「CLI 設定」裡選的登入方式；讀回來之前是 null。*/
  get cliSettings(): Record<CliId, CliAuthSetting> | null {
    return this._cliSettings;
  }

  /** 正在探四支 CLI 的登入狀態；這段期間晶片上寫「偵測中…」。*/
  get cliProbing(): boolean {
    return this._cliProbing;
  }

  /** 互通與 Notion 整合設定；讀回來之前是 null。*/
  get integrationSettings(): IntegrationSettings | null {
    return this._integrationSettings;
  }

  /** Terminal 側欄顯示的 Notion 任務清單。*/
  get notionTasks(): NotionTaskSummary[] {
    return this._notionTasks;
  }

  /** Notion 看板同步執行狀態。*/
  get notionStatus(): NotionSyncRuntimeStatus {
    return this._notionStatus;
  }

  get view(): MainView {
    return this._view;
  }

  /** 「助理」那一格開著沒有；關起來不會清掉對話。*/
  get assistantOpen(): boolean {
    return this._assistantOpen;
  }

  /** 助理正在回答：這段期間輸入框與「送出」停用，改成顯示「取消」。*/
  get assistantBusy(): boolean {
    return this._assistantBusy;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setSessions(sessions: SessionInfo[], selectFallback = true): void {
    this._sessions = sessions;
    const alive = new Set(sessions.map((session) => session.id));
    this._visibleSessionIds = this._visibleSessionIds.filter(
      (id, index, ids) => alive.has(id) && ids.indexOf(id) === index,
    ).slice(0, MAX_VISIBLE_TERMINALS);
    // 作用中的工作階段不見了 (或還沒選) 就改選最後一個 —— 新建的通常在最後。
    if (!sessions.some((s) => s.id === this._activeSessionId)) {
      this._activeSessionId = this._visibleSessionIds.at(-1)
        ?? (selectFallback ? sessions.at(-1)?.id : undefined) ?? null;
    }
    this.ensureActiveVisible();
    this.notify();
  }

  placeSession(id: string, placement: TerminalPlacement): void {
    if (placement === 'background' || !this._sessions.some((session) => session.id === id)) return;
    if (typeof placement === 'object') {
      const slot = this._visibleSessionIds.indexOf(placement.replace);
      if (slot >= 0 && !this._visibleSessionIds.includes(id)) {
        this._visibleSessionIds[slot] = id;
        this._activeSessionId = id;
        this.notify();
        return;
      }
    }
    this.addVisibleSession(id);
  }

  setActive(id: string): void {
    if (!this._sessions.some((s) => s.id === id)) return;
    if (id === this._activeSessionId) {
      const changed = this.ensureActiveVisible();
      if (changed) this.notify();
      return;
    }
    if (!this._visibleSessionIds.includes(id)) {
      const slot = this._visibleSessionIds.indexOf(this._activeSessionId ?? '');
      if (slot >= 0) this._visibleSessionIds[slot] = id;
      else this._visibleSessionIds.push(id);
    }
    this._activeSessionId = id;
    this.notify();
  }

  /** 把工作階段加到分割畫面；最多四格，並讓新的一格接受輸入。 */
  addVisibleSession(id: string): void {
    if (!this._sessions.some((s) => s.id === id)) return;
    if (this._visibleSessionIds.includes(id)) {
      this.setActive(id);
      return;
    }
    if (this._visibleSessionIds.length >= MAX_VISIBLE_TERMINALS) return;
    this._visibleSessionIds.push(id);
    this._activeSessionId = id;
    this.notify();
  }

  /** 移出分割畫面只影響顯示，不會關掉工作階段。 */
  removeVisibleSession(id: string): void {
    if (!this._visibleSessionIds.includes(id) || this._visibleSessionIds.length <= 1) return;
    this._visibleSessionIds = this._visibleSessionIds.filter((visible) => visible !== id);
    if (this._activeSessionId === id) {
      this._activeSessionId = this._visibleSessionIds.at(-1) ?? null;
    }
    this.notify();
  }

  /** Keep the active terminal in the grid while preserving the four-pane limit. */
  private ensureActiveVisible(): boolean {
    const id = this._activeSessionId;
    if (!id || this._visibleSessionIds.includes(id)) return false;
    if (this._visibleSessionIds.length < MAX_VISIBLE_TERMINALS) {
      this._visibleSessionIds.push(id);
    } else {
      // This only occurs after an external session refresh. Normal activation replaces
      // the old active slot in setActive(), so the other visible panes stay in place.
      this._visibleSessionIds[this._visibleSessionIds.length - 1] = id;
    }
    return true;
  }

  activeSession(): SessionInfo | null {
    return this._sessions.find((s) => s.id === this._activeSessionId) ?? null;
  }

  setProfiles(profiles: SavedProfile[]): void {
    this._profiles = profiles;
    this.notify();
  }

  setRuns(runs: RunState[]): void {
    this._runs = runs;
    this.notify();
  }

  setRoles(roles: RoleInfo[]): void {
    this._roles = roles;
    this.notify();
  }

  setCliAuth(status: CliAuthStatus): void {
    this._cliAuth = status;
    this.notify();
  }

  setCliSettings(settings: Record<CliId, CliAuthSetting>): void {
    this._cliSettings = settings;
    this.notify();
  }

  setCliProbing(probing: boolean): void {
    if (probing === this._cliProbing) return;
    this._cliProbing = probing;
    this.notify();
  }

  setIntegrationSettings(settings: IntegrationSettings): void {
    this._integrationSettings = settings;
    this.notify();
  }

  setNotionTasks(tasks: NotionTaskSummary[]): void {
    this._notionTasks = tasks;
    this.notify();
  }

  setNotionStatus(status: NotionSyncRuntimeStatus): void {
    this._notionStatus = status;
    this.notify();
  }

  showEditor(): void {
    this.setView('editor');
  }

  showRoles(): void {
    this.setView('roles');
  }

  showTerminal(): void {
    this.setView('terminal');
  }

  /** 面板要用的時候就打開它；已經開著就什麼都不做。*/
  showInputPanel(): void {
    if (this._inputPanelVisible) return;
    this._inputPanelVisible = true;
    this.notify();
  }

  toggleInputPanel(): void {
    this._inputPanelVisible = !this._inputPanelVisible;
    this.notify();
  }

  toggleAssistant(): void {
    this._assistantOpen = !this._assistantOpen;
    this.notify();
  }

  setAssistantBusy(busy: boolean): void {
    if (busy === this._assistantBusy) return;
    this._assistantBusy = busy;
    this.notify();
  }

  private setView(view: MainView): void {
    if (view === this._view) return;
    this._view = view;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
