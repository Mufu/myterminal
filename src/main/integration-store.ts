import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Cipher } from './cli-auth-store';
import type {
  IntegrationSettings,
  SaveIntegrationSettingsRequest,
} from '../shared/integrations';
import {
  DEFAULT_POLL_INTERVAL_SEC,
  MAX_POLL_INTERVAL_SEC,
  MIN_POLL_INTERVAL_SEC,
  defaultIntegrationSettings,
  isNotionAgentContextMode,
  parseNotionId,
} from '../shared/integrations';

/** 讀檔縫線：回傳完整文字，檔案不存在時回傳 null。 */
export type IntegrationReader = () => string | null;
/** 寫檔縫線：每次原子覆寫整份檔案。 */
export type IntegrationWriter = (content: string) => void;

interface StoredIntegrations {
  version: 1;
  encryptedNotionToken?: string;
  localBridge?: Partial<IntegrationSettings['localBridge']>;
  notionHub?: Partial<IntegrationSettings['notionHub']>;
  notionAgentContext?: Partial<IntegrationSettings['notionAgentContext']>;
}

/**
 * 決定共用整合設定檔的位置：
 * - 正式環境：兩個 App 共用 `%APPDATA%\myterminal\shared\integrations.json`，不必重複輸入 Token。
 * - E2E 測試（有指定 --user-data-dir）：改存於隔離的 userData 底下，絕不碰正式設定。
 */
export function integrationSettingsPath(
  appData: string,
  userData: string,
  userDataOverride: string,
): string {
  if (userDataOverride.trim()) return join(userData, 'integrations.json');
  return join(appData, 'myterminal', 'shared', 'integrations.json');
}

/**
 * IntegrationStore — 互通與 Notion 整合設定的 Repository。
 * 沿用 CliAuthStore 的手法：整份讀寫、寬容壞檔、Token 經 Cipher (Windows DPAPI)
 * 加密落盤，只在 notionToken() 被解開，永遠不進 IPC 也不進 log。
 */
export class IntegrationStore {
  constructor(
    private readonly read: IntegrationReader,
    private readonly write: IntegrationWriter,
    private readonly cipher: Cipher,
    private readonly defaultMachine = '',
  ) {}

  get(): IntegrationSettings {
    return this.toSettings(this.load());
  }

  save(input: SaveIntegrationSettingsRequest): IntegrationSettings {
    const current = this.load();
    const rawToken = input.notionToken?.trim();
    const encryptedNotionToken = input.clearNotionToken
      ? undefined
      : rawToken
        ? this.cipher.encrypt(rawToken)
        : current.encryptedNotionToken;

    const normalizedDb = parseNotionId(input.notionHub.databaseId) ?? input.notionHub.databaseId.trim();
    const poll = clampPoll(input.notionHub.pollIntervalSec);

    const next: StoredIntegrations = {
      version: 1,
      ...(encryptedNotionToken ? { encryptedNotionToken } : {}),
      localBridge: {
        enabled: Boolean(input.localBridge.enabled),
        preferTerminalForHandoff: Boolean(input.localBridge.preferTerminalForHandoff),
      },
      notionHub: {
        enabled: Boolean(input.notionHub.enabled),
        databaseId: normalizedDb,
        pollIntervalSec: poll,
        syncWorkflowRuns: Boolean(input.notionHub.syncWorkflowRuns),
        autoClaimReadyTasks: Boolean(input.notionHub.autoClaimReadyTasks),
        remoteApproval: Boolean(input.notionHub.remoteApproval),
        machineName: input.notionHub.machineName.trim() || this.defaultMachine,
      },
      notionAgentContext: {
        enabled: Boolean(input.notionAgentContext.enabled),
        mode: isNotionAgentContextMode(input.notionAgentContext.mode)
          ? input.notionAgentContext.mode
          : 'app-managed',
        appendNodeSummary: Boolean(input.notionAgentContext.appendNodeSummary),
      },
    };
    this.write(`${JSON.stringify(next, null, 2)}\n`);
    return this.toSettings(next);
  }

  /**
   * 只有真正要呼叫 Notion API 或注入 MCP 環境變數時才解開 Token。
   * 解不開（例如設定檔搬到別台機器）回傳 undefined，不讓程式崩潰。
   */
  notionToken(): string | undefined {
    const encrypted = this.load().encryptedNotionToken;
    if (!encrypted) return undefined;
    try {
      return this.cipher.decrypt(encrypted).trim() || undefined;
    } catch {
      return undefined;
    }
  }

  private load(): StoredIntegrations {
    const raw = this.read();
    if (!raw) return { version: 1 };
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) return { version: 1 };
      const data = parsed as Partial<StoredIntegrations>;
      return {
        version: 1,
        encryptedNotionToken:
          typeof data.encryptedNotionToken === 'string' && data.encryptedNotionToken
            ? data.encryptedNotionToken
            : undefined,
        localBridge: isRecord(data.localBridge) ? data.localBridge : undefined,
        notionHub: isRecord(data.notionHub) ? data.notionHub : undefined,
        notionAgentContext: isRecord(data.notionAgentContext) ? data.notionAgentContext : undefined,
      };
    } catch {
      return { version: 1 };
    }
  }

  private toSettings(stored: StoredIntegrations): IntegrationSettings {
    const defaults = defaultIntegrationSettings(this.defaultMachine);
    const lb = stored.localBridge ?? {};
    const hub = stored.notionHub ?? {};
    const ctx = stored.notionAgentContext ?? {};
    return {
      version: 1,
      hasNotionToken: Boolean(stored.encryptedNotionToken),
      localBridge: {
        enabled: typeof lb.enabled === 'boolean' ? lb.enabled : defaults.localBridge.enabled,
        preferTerminalForHandoff:
          typeof lb.preferTerminalForHandoff === 'boolean'
            ? lb.preferTerminalForHandoff
            : defaults.localBridge.preferTerminalForHandoff,
      },
      notionHub: {
        enabled: typeof hub.enabled === 'boolean' ? hub.enabled : defaults.notionHub.enabled,
        databaseId: typeof hub.databaseId === 'string' ? hub.databaseId : defaults.notionHub.databaseId,
        pollIntervalSec:
          typeof hub.pollIntervalSec === 'number'
            ? clampPoll(hub.pollIntervalSec)
            : defaults.notionHub.pollIntervalSec,
        syncWorkflowRuns:
          typeof hub.syncWorkflowRuns === 'boolean'
            ? hub.syncWorkflowRuns
            : defaults.notionHub.syncWorkflowRuns,
        autoClaimReadyTasks:
          typeof hub.autoClaimReadyTasks === 'boolean'
            ? hub.autoClaimReadyTasks
            : defaults.notionHub.autoClaimReadyTasks,
        remoteApproval:
          typeof hub.remoteApproval === 'boolean'
            ? hub.remoteApproval
            : defaults.notionHub.remoteApproval,
        machineName:
          typeof hub.machineName === 'string' && hub.machineName.trim()
            ? hub.machineName.trim()
            : defaults.notionHub.machineName,
      },
      notionAgentContext: {
        enabled: typeof ctx.enabled === 'boolean' ? ctx.enabled : defaults.notionAgentContext.enabled,
        mode: isNotionAgentContextMode(ctx.mode) ? ctx.mode : defaults.notionAgentContext.mode,
        appendNodeSummary:
          typeof ctx.appendNodeSummary === 'boolean'
            ? ctx.appendNodeSummary
            : defaults.notionAgentContext.appendNodeSummary,
      },
    };
  }
}

function clampPoll(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_POLL_INTERVAL_SEC;
  const rounded = Math.round(value);
  return Math.max(MIN_POLL_INTERVAL_SEC, Math.min(MAX_POLL_INTERVAL_SEC, rounded));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 正式環境：採暫存檔＋rename 原子寫入，避免兩個 App 同時讀寫看到半殘 JSON。 */
export function fileIntegrationStore(
  path: string,
  cipher: Cipher,
  defaultMachine = '',
): IntegrationStore {
  return new IntegrationStore(
    () => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return null;
      }
    },
    (content) => {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, content, 'utf8');
      try {
        renameSync(tmp, path);
      } catch {
        writeFileSync(path, content, 'utf8');
      }
    },
    cipher,
    defaultMachine,
  );
}
