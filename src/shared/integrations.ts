import type { AgentKind, AgentPermission } from './agent';

/**
 * Workflow 與 Terminal 互通及 Notion 整合的設定型別與驗證規則。
 * 純資料 + 純函式，main / preload / renderer 三方共用。
 * 設計規格見 docs/NOTION-INTEGRATION.md。
 */

export type NotionTaskStatus =
  | 'Draft'
  | 'Ready'
  | 'Running'
  | 'Needs Approval'
  | 'Needs Human'
  | 'Done'
  | 'Failed'
  | 'Rejected';

export type NotionApprovalState = 'Pending' | 'Approved' | 'Rejected';

/** Terminal 側欄與同步服務共用的 Notion 任務摘要。 */
export interface NotionTaskSummary {
  pageId: string;
  url?: string;
  title: string;
  status: NotionTaskStatus | string;
  workflowId?: string;
  cwd?: string;
  runId?: string;
  agentKind?: AgentKind;
  agentSessionId?: string;
  permission?: AgentPermission;
  approval?: NotionApprovalState;
  machine?: string;
  cost?: string;
  summary?: string;
  lastSynced?: string;
}

export interface NotionSyncRuntimeStatus {
  state: 'disabled' | 'idle' | 'syncing' | 'error';
  lastSyncedAt?: number;
  error?: string;
}

export interface LocalBridgeSettings {
  /** 開關 1：啟用 Terminal 與 Workflow 本機 Named Pipe 直連。 */
  enabled: boolean;
  /** Workflow 接手或手動開終端時，若 Terminal 已開啟則優先送到 Terminal。 */
  preferTerminalForHandoff: boolean;
}

export interface NotionHubSettings {
  /** 開關 2：啟用 Notion Database 任務看板與狀態同步。 */
  enabled: boolean;
  /** 目標 Notion Database ID（正規化 UUID 或使用者貼上的 32 碼 hex / 網址）。 */
  databaseId: string;
  /** 輪詢間隔（秒），介於 5 與 300 之間。 */
  pollIntervalSec: number;
  /** Workflow 啟動、節點更新、收尾時自動回寫 Database 屬性。 */
  syncWorkflowRuns: boolean;
  /** 輪詢 Status = Ready 的票並自動觸發對應工作流。 */
  autoClaimReadyTasks: boolean;
  /** 輪詢 Approval 欄位變更，自動呼叫 WorkflowService.resume()。 */
  remoteApproval: boolean;
  /** 本機識別名稱，寫入 Machine 欄位避免多機重複撿單。 */
  machineName: string;
}

export type NotionAgentContextMode = 'app-managed' | 'mcp-env';

export interface NotionAgentContextSettings {
  /** 開關 3：允許 AI Agent 透過 Notion 共享同一頁上下文與互驗筆記。 */
  enabled: boolean;
  /**
   * - 'app-managed'：由 App 讀寫指定 Notion Page 區塊並注入 {{notion.context}}（五支 CLI 通用）。
   * - 'mcp-env'：除樣板注入外，亦於 CLI 環境變數注入 NOTION_TOKEN（供已設定 Notion MCP 的 CLI 使用）。
   */
  mode: NotionAgentContextMode;
  /** 節點完成時是否自動把輸出摘要附加為 Page 內文區塊。 */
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

export interface TestNotionConnectionRequest {
  /** 若提供就拿這把測試（方便儲存前驗證），留空則使用已儲存的 Token。 */
  notionToken?: string;
  /** 選填：若提供則順便檢查 Database 可存取性與欄位結構。 */
  databaseId?: string;
  /** 選填：若提供則順便檢查 Page 可讀取性。 */
  pageId?: string;
}

export interface TestNotionConnectionResult {
  ok: boolean;
  botName?: string;
  databaseTitle?: string;
  pageTitle?: string;
  missingProperties?: string[];
  error?: string;
}

export const MIN_POLL_INTERVAL_SEC = 5;
export const MAX_POLL_INTERVAL_SEC = 300;
export const DEFAULT_POLL_INTERVAL_SEC = 15;

export function defaultIntegrationSettings(machineName = ''): IntegrationSettings {
  return {
    version: 1,
    hasNotionToken: false,
    localBridge: {
      enabled: false,
      preferTerminalForHandoff: true,
    },
    notionHub: {
      enabled: false,
      databaseId: '',
      pollIntervalSec: DEFAULT_POLL_INTERVAL_SEC,
      syncWorkflowRuns: true,
      autoClaimReadyTasks: false,
      remoteApproval: true,
      machineName,
    },
    notionAgentContext: {
      enabled: false,
      mode: 'app-managed',
      appendNodeSummary: true,
    },
  };
}

const UUID_DASHED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_32 = /^[0-9a-f]{32}$/i;
const URL_HEX_32 = /([0-9a-f]{32})(?:[?#]|$)/i;
const URL_UUID_DASHED =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?#]|$)/i;

function formatUuid(hex32: string): string {
  const s = hex32.toLowerCase();
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

/**
 * 從純 32 碼 hex、帶連字號的 UUID、或 Notion 網頁網址中抽取出正規化的 UUID。
 * 抽不出來回傳 undefined。
 */
export function parseNotionId(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (UUID_DASHED.test(trimmed)) return trimmed.toLowerCase();
  if (HEX_32.test(trimmed)) return formatUuid(trimmed);

  // Notion URL 常見形式：
  // https://www.notion.so/workspace/My-Page-0123456789abcdef0123456789abcdef?v=...
  // https://www.notion.so/01234567-89ab-cdef-0123-456789abcdef
  try {
    const url = new URL(trimmed);
    const path = url.pathname.replace(/\/+$/, '');
    const dashed = path.match(URL_UUID_DASHED);
    if (dashed) return dashed[1].toLowerCase();
    const compact = path.match(URL_HEX_32);
    if (compact) return formatUuid(compact[1]);
  } catch {
    // 非 URL：再試一次從尾端抽取 32 碼 hex（例如 "Page-Title-0123...cdef"）。
    const dashed = trimmed.match(URL_UUID_DASHED);
    if (dashed) return dashed[1].toLowerCase();
    const compact = trimmed.match(URL_HEX_32);
    if (compact) return formatUuid(compact[1]);
  }
  return undefined;
}

export function isNotionAgentContextMode(value: unknown): value is NotionAgentContextMode {
  return value === 'app-managed' || value === 'mcp-env';
}

/**
 * 驗證要儲存的整合設定；回傳錯誤訊息陣列，空陣列代表合法。
 * renderer 送出前與 main 落盤前共用同一份規則。
 */
export function validateIntegrationSettings(
  req: SaveIntegrationSettingsRequest,
  hasStoredToken: boolean,
): string[] {
  const errors: string[] = [];
  const willHaveToken =
    !req.clearNotionToken && (Boolean(req.notionToken?.trim()) || hasStoredToken);

  if (req.notionHub.enabled) {
    if (!willHaveToken) {
      errors.push('啟用 Notion 看板同步前請先設定 Notion Token');
    }
    if (!parseNotionId(req.notionHub.databaseId)) {
      errors.push('請輸入有效的 Notion Database ID 或網址');
    }
    const poll = req.notionHub.pollIntervalSec;
    if (!Number.isInteger(poll) || poll < MIN_POLL_INTERVAL_SEC || poll > MAX_POLL_INTERVAL_SEC) {
      errors.push(`輪詢間隔必須是 ${MIN_POLL_INTERVAL_SEC} 到 ${MAX_POLL_INTERVAL_SEC} 之間的整數秒`);
    }
  }

  if (req.notionAgentContext.enabled) {
    if (!willHaveToken) {
      errors.push('啟用 AI 共享 Notion 上下文前請先設定 Notion Token');
    }
    if (!isNotionAgentContextMode(req.notionAgentContext.mode)) {
      errors.push('無效的 Notion 上下文整合模式');
    }
  }

  return errors;
}
