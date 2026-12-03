import { describe, it, expect, beforeEach } from 'vitest';
import { AppState } from '../src/renderer/app-state';
import type { RoleInfo } from '../src/shared/roles';
import { ROLES } from '../src/shared/roles';
import type { SessionInfo } from '../src/shared/session';
import type { SavedProfile } from '../src/shared/profile';
import type { RunState } from '../src/shared/workflow';
import type { CliAuthStatus } from '../src/shared/cli-auth';

const session = (id: string, over: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  name: id.toUpperCase(),
  type: 'powershell',
  state: 'running',
  logging: false,
  ...over,
});

let state: AppState;

beforeEach(() => {
  state = new AppState();
});

describe('AppState 訂閱', () => {
  it('狀態改變時通知訂閱者 (Observer)', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));
    state.setSessions([session('a')]);
    expect(notified).toBe(1);
  });

  it('unsubscribe 之後不再收到通知', () => {
    let notified = 0;
    const off = state.subscribe(() => (notified += 1));
    off();
    state.setSessions([session('a')]);
    expect(notified).toBe(0);
  });
});

describe('AppState 工作階段清單', () => {
  it('初始沒有工作階段也沒有作用中的 id', () => {
    expect(state.sessions).toEqual([]);
    expect(state.activeSessionId).toBeNull();
    expect(state.activeSession()).toBeNull();
  });

  it('第一次收到清單時自動選取最後一個', () => {
    state.setSessions([session('a'), session('b')]);
    expect(state.activeSessionId).toBe('b');
  });

  it('已有作用中的工作階段時，更新清單不會亂跳', () => {
    state.setSessions([session('a'), session('b')]);
    state.setActive('a');
    state.setSessions([session('a'), session('b'), session('c')]);
    expect(state.activeSessionId).toBe('a');
  });

  it('作用中的工作階段被移除後改選最後一個', () => {
    state.setSessions([session('a'), session('b')]);
    state.setActive('a');
    state.setSessions([session('b')]);
    expect(state.activeSessionId).toBe('b');
  });

  it('清單清空後作用中的 id 變回 null', () => {
    state.setSessions([session('a')]);
    state.setSessions([]);
    expect(state.activeSessionId).toBeNull();
  });

  it('activeSession 回傳完整資訊', () => {
    state.setSessions([session('a', { logging: true })]);
    expect(state.activeSession()?.logging).toBe(true);
  });

  it('setActive 到不存在的 id 會被忽略', () => {
    state.setSessions([session('a')]);
    state.setActive('nope');
    expect(state.activeSessionId).toBe('a');
  });

  it('setActive 到同一個 id 不會重複通知', () => {
    state.setSessions([session('a')]);
    let notified = 0;
    state.subscribe(() => (notified += 1));
    state.setActive('a');
    expect(notified).toBe(0);
  });
});

describe('AppState 輸入面板', () => {
  it('預設隱藏，toggle 會切換並通知', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));
    expect(state.inputPanelVisible).toBe(false);
    state.toggleInputPanel();
    expect(state.inputPanelVisible).toBe(true);
    state.toggleInputPanel();
    expect(state.inputPanelVisible).toBe(false);
    expect(notified).toBe(2);
  });
});

describe('AppState 助理', () => {
  it('預設關著，toggle 會切換並通知', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));
    expect(state.assistantOpen).toBe(false);
    state.toggleAssistant();
    expect(state.assistantOpen).toBe(true);
    state.toggleAssistant();
    expect(state.assistantOpen).toBe(false);
    expect(notified).toBe(2);
  });

  it('回答中的旗標只有真的變了才通知', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));
    expect(state.assistantBusy).toBe(false);
    state.setAssistantBusy(true);
    state.setAssistantBusy(true);
    expect(state.assistantBusy).toBe(true);
    expect(notified).toBe(1);
  });
});

describe('AppState 主畫面', () => {
  it('預設是終端機，切到畫布編輯器會通知', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));
    expect(state.view).toBe('terminal');
    state.showEditor();
    expect(state.view).toBe('editor');
    state.showTerminal();
    expect(state.view).toBe('terminal');
    expect(notified).toBe(2);
  });

  it('切到同一個畫面不重複通知', () => {
    state.showEditor();
    let notified = 0;
    state.subscribe(() => (notified += 1));
    state.showEditor();
    expect(notified).toBe(0);
  });
});

describe('AppState 已儲存連線', () => {
  const profile: SavedProfile = { type: 'powershell', name: '我的 PS' };

  it('初始是空清單', () => {
    expect(state.profiles).toEqual([]);
  });

  it('setProfiles 換掉清單並通知訂閱者 (Observer)', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));
    state.setProfiles([profile]);
    expect(state.profiles).toEqual([profile]);
    expect(notified).toBe(1);
  });

  it('已儲存連線與工作階段互不影響', () => {
    state.setProfiles([profile]);
    state.setSessions([session('a')]);
    expect(state.profiles).toEqual([profile]);
    expect(state.activeSessionId).toBe('a');
  });
});

describe('AppState CLI 登入方式', () => {
  const status: CliAuthStatus = {
    claude: { loggedIn: true, mode: 'subscription', plan: 'max', label: 'Max 訂閱' },
    codex: { loggedIn: false, mode: 'unknown', label: '未登入' },
    agy: { loggedIn: true, mode: 'subscription', plan: 'Google', label: 'Google 帳號' },
    muse: { loggedIn: false, mode: 'unknown', label: '未登入' },
    opencode: { loggedIn: false, mode: 'unknown', label: '未登入' },
  };

  it('探測回來之前是 null', () => {
    expect(state.cliAuth).toBeNull();
  });

  it('setCliAuth 存下來並通知訂閱者 (Observer)', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));
    state.setCliAuth(status);
    expect(state.cliAuth).toEqual(status);
    expect(notified).toBe(1);
  });

  it('探測中的旗標會通知訂閱者，重複設成同一個值則不會', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));

    expect(state.cliProbing).toBe(false);
    state.setCliProbing(true);
    state.setCliProbing(true);

    expect(state.cliProbing).toBe(true);
    expect(notified).toBe(1);
  });
});

describe('AppState 工作流', () => {
  const run: RunState = {
    runId: 'run-1',
    workflowId: 'w',
    name: '實作 → 審查 → 批准',
    status: 'waiting_approval',
    params: {},
    question: '要保留這次的變更嗎？',
    nodes: { implement: { label: '實作', status: 'done', attempts: 1 } },
    totalCostUsd: 0.27,
    startedAt: 1,
  };

  it('初始是空清單', () => {
    expect(state.runs).toEqual([]);
  });

  it('setRuns 換掉清單並通知訂閱者 (Observer)', () => {
    let notified = 0;
    state.subscribe(() => (notified += 1));
    state.setRuns([run]);
    expect(state.runs).toEqual([run]);
    expect(notified).toBe(1);
  });

  it('工作流不影響工作階段與已儲存連線', () => {
    state.setRuns([run]);
    state.setSessions([session('a')]);
    expect(state.runs).toEqual([run]);
    expect(state.activeSessionId).toBe('a');
  });
});

describe('AppState 角色', () => {
  it('開機先給內建那五個，roles:list 回來才接上角色庫', () => {
    const state = new AppState();
    expect(state.roles).toEqual([...ROLES]);

    let notified = 0;
    state.subscribe(() => (notified += 1));

    const libRole: RoleInfo = {
      id: 'lib:engineering/code-reviewer',
      label: 'Code Reviewer',
      systemPrompt: 'You are Code Reviewer.',
      defaultPermission: 'readonly',
      source: 'library',
    };
    state.setRoles([...ROLES, libRole]);

    expect(state.roles.at(-1)).toEqual(libRole);
    expect(notified).toBe(1);
  });
});

describe('AppState split terminal visibility', () => {
  beforeEach(() => {
    state.setSessions(['a', 'b', 'c', 'd', 'e'].map((id) => session(id)));
  });

  it('keeps ids unique and allows at most four panes', () => {
    state.addVisibleSession('a');
    state.addVisibleSession('b');
    state.addVisibleSession('c');
    state.addVisibleSession('d');
    expect(state.visibleSessionIds).toEqual(['e', 'a', 'b', 'c']);
    expect(new Set(state.visibleSessionIds).size).toBe(state.visibleSessionIds.length);
    expect(state.activeSessionId).toBe('c');
  });

  it('replaces only the active slot when selecting a session outside the grid', () => {
    state.setActive('a');
    state.addVisibleSession('b');
    state.addVisibleSession('c');
    state.addVisibleSession('d');
    state.setActive('e');
    expect(state.visibleSessionIds).toEqual(['a', 'b', 'c', 'e']);
    expect(state.activeSessionId).toBe('e');
  });

  it('removes an inactive or active pane without closing the session', () => {
    state.setActive('a');
    state.addVisibleSession('b');
    state.addVisibleSession('c');
    state.removeVisibleSession('b');
    expect(state.visibleSessionIds).toEqual(['a', 'c']);
    expect(state.activeSessionId).toBe('c');
    state.removeVisibleSession('c');
    expect(state.visibleSessionIds).toEqual(['a']);
    expect(state.activeSessionId).toBe('a');
    expect(state.sessions.map((item) => item.id)).toContain('c');
  });

  it('does not remove the final pane and clears visible panes after all sessions close', () => {
    state.setActive('a');
    state.removeVisibleSession('a');
    expect(state.visibleSessionIds).toEqual(['a']);
    state.setSessions([]);
    expect(state.visibleSessionIds).toEqual([]);
    expect(state.activeSessionId).toBeNull();
  });
});
