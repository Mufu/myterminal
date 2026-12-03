import type { AgentKind, AgentPermission } from './agent';
import type { AgentRole } from './roles';

/**
 * 連線設定檔 (ConnectionProfile)：純資料，沒有任何行為。
 * 以 `type` 作為判別聯集 (discriminated union) 的判別欄位，
 * 讓 ShellFactory 可以用 exhaustive switch 產生 spawn 規格。
 */

export type SessionType =
  | 'powershell'
  | 'wsl'
  | 'ssh'
  | 'claude'
  | 'codex'
  | 'agy'
  | 'muse'
  | 'opencode'
  | 'custom'
  | 'agent';

/** 開一個互動式 CLI 的工作階段型別；也是「CLI 設定」那一頁的五個列。*/
export type CliSessionType = 'claude' | 'codex' | 'agy' | 'muse' | 'opencode';

export const CLI_TYPES: readonly CliSessionType[] = ['claude', 'codex', 'agy', 'muse', 'opencode'];

export const isCliType = (type: SessionType): type is CliSessionType =>
  (CLI_TYPES as readonly SessionType[]).includes(type);

/** Claude / Codex 這類 agent 工作階段所依附的基礎 shell。*/
export type BaseShell = 'powershell' | 'wsl';

interface ProfileBase {
  /** 顯示名稱；留空時由 SessionManager 自動產生 (例如 "PowerShell 1")。*/
  name?: string;
  /** 工作目錄；留空時使用 Electron 行程的預設目錄。*/
  cwd?: string;
}

export interface PowerShellProfile extends ProfileBase {
  type: 'powershell';
}

export interface WslProfile extends ProfileBase {
  type: 'wsl';
  /** WSL 發行版名稱，例如 "Ubuntu"。留空代表預設發行版。*/
  distro?: string;
}

export interface SshProfile extends ProfileBase {
  type: 'ssh';
  host: string;
  port?: number;
  user: string;
}

export interface AgentProfile extends ProfileBase {
  type: CliSessionType;
  /** 要在哪個 shell 裡執行 agent。*/
  baseShell: BaseShell;
  /** 互動式 CLI 的權限等級；省略代表沿用 CLI 自己的互動預設。*/
  permission?: AgentPermission;
  /** spawn 之後立刻寫進 pty 的啟動指令，預設就是 CLI 的名字，使用者可改。*/
  startupCommand?: string;
}

/**
 * Agent 任務 (spike)：不是開一個 shell，而是把 claude / codex 的無介面模式
 * 跑一次。不經過 ShellFactory，由 SessionManager 交給 IAgentRunner。
 */
export interface AgentTaskProfile extends ProfileBase {
  type: 'agent';
  kind: AgentKind;
  prompt: string;
  /** 給 CLI 多少權限；預設是唯讀。*/
  permission: AgentPermission;
  /** 角色：前置指示在 shared/roles.ts，這裡只存 id。*/
  role?: AgentRole;
}

export interface CustomProfile extends ProfileBase {
  type: 'custom';
  file: string;
  args?: string[];
}

export type ConnectionProfile =
  | PowerShellProfile
  | WslProfile
  | SshProfile
  | AgentProfile
  | AgentTaskProfile
  | CustomProfile;

/** 已儲存的連線設定：名稱是必填的，因為清單與刪除都以名稱為鍵。*/
export type SavedProfile = ConnectionProfile & { name: string };

/** 每個型別的預設顯示前綴，供 SessionManager 產生名稱時使用。*/
export const TYPE_LABELS: Record<SessionType, string> = {
  powershell: 'PowerShell',
  wsl: 'WSL',
  ssh: 'SSH',
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity',
  muse: 'Muse',
  opencode: 'OpenCode',
  custom: '自訂',
  agent: 'Agent',
};

export const DEFAULT_SSH_PORT = 22;

/** 互動式 CLI 各權限等級對應的旗標；沒有旗標 (例如 opencode edit) 就是空字串。*/
const CLI_PERMISSION_FLAGS: Record<CliSessionType, Record<AgentPermission, string>> = {
  claude: {
    readonly: '--permission-mode plan',
    edit: '--permission-mode acceptEdits',
    full: '--dangerously-skip-permissions',
  },
  codex: {
    readonly: '--sandbox read-only',
    edit: '--sandbox workspace-write',
    full: '--sandbox danger-full-access',
  },
  agy: {
    readonly: '--mode plan',
    edit: '--mode accept-edits',
    full: '--dangerously-skip-permissions',
  },
  muse: {
    readonly: '--approval-mode untrusted --disable-write',
    edit: '--approval-mode never',
    full: '--approval-mode never',
  },
  opencode: {
    readonly: '--agent plan',
    edit: '',
    full: '--auto',
  },
};

export function cliPermissionFlags(
  type: CliSessionType,
  permission?: AgentPermission,
): string {
  return permission ? CLI_PERMISSION_FLAGS[type][permission] : '';
}

export function defaultStartupCommand(
  type: CliSessionType,
  permission?: AgentPermission,
): string {
  const flags = cliPermissionFlags(type, permission);
  return flags ? `${type} ${flags}` : type;
}
