import { EventEmitter } from 'node:events';
import type {
  NotionSyncRuntimeStatus,
  NotionTaskSummary,
} from '../../shared/integrations';
import { parseNotionId } from '../../shared/integrations';
import type { IntegrationStore } from '../integration-store';
import type { Timers } from '../workflow/graph-compiler';
import { realTimers } from '../workflow/graph-compiler';
import type { DatabaseSchemaInfo, INotionDatabaseClient } from './notion-client';
import { NotionHttpClient } from './notion-client';
import { buildMarkDoneProperties } from './notion-mapper';

const BOARD_STATUSES = ['Needs Human', 'Needs Approval', 'Running', 'Ready'] as const;

export interface NotionTaskBoardDeps {
  store: IntegrationStore;
  clientFactory?: (token: string) => INotionDatabaseClient;
  timers?: Timers;
  now?: () => number;
}

type BoardEvents = {
  changed: [NotionTaskSummary[]];
  status: [NotionSyncRuntimeStatus];
};

/**
 * NotionTaskBoardService — 執行於 Terminal 程式（myterminal）的開關 2 服務。
 * 負責拉取待處理／進行中的 Notion 任務清單供右側面板顯示與一鍵接手，並支援標記完成。
 */
export class NotionTaskBoardService extends EventEmitter<BoardEvents> {
  private readonly timers: Timers;
  private readonly now: () => number;
  private readonly clientFactory: (token: string) => INotionDatabaseClient;

  private _tasks: NotionTaskSummary[] = [];
  private _status: NotionSyncRuntimeStatus = { state: 'disabled' };
  private pollTimer: unknown;
  private running = false;
  private cachedToken?: string;
  private cachedClient?: INotionDatabaseClient;
  private cachedSchema?: { databaseId: string; info: DatabaseSchemaInfo };

  constructor(private readonly deps: NotionTaskBoardDeps) {
    super();
    this.timers = deps.timers ?? realTimers;
    this.now = deps.now ?? Date.now;
    this.clientFactory = deps.clientFactory ?? ((token) => new NotionHttpClient(token));
  }

  tasks(): NotionTaskSummary[] {
    return this._tasks.map((task) => ({ ...task }));
  }

  status(): NotionSyncRuntimeStatus {
    return { ...this._status };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.reload();
  }

  reload(): void {
    this.clearPollTimer();
    this.cachedSchema = undefined;
    const active = this.activeConfig();
    if (!active) {
      this._tasks = [];
      this.emit('changed', []);
      this.setStatus({ state: 'disabled' });
      return;
    }
    void this.refresh();
    this.schedulePoll(active.pollMs);
  }

  stop(): void {
    this.running = false;
    this.clearPollTimer();
  }

  async refresh(): Promise<NotionTaskSummary[]> {
    const active = this.activeConfig();
    if (!active) {
      this._tasks = [];
      this.emit('changed', []);
      this.setStatus({ state: 'disabled' });
      return [];
    }

    this.setStatus({ state: 'syncing', lastSyncedAt: this._status.lastSyncedAt });
    try {
      const list = await active.client.queryDatabaseTasks(active.databaseId, {
        statuses: BOARD_STATUSES,
      });
      this._tasks = list;
      this.emit('changed', this.tasks());
      this.setStatus({ state: 'idle', lastSyncedAt: this.now() });
      return this.tasks();
    } catch (error) {
      this.setStatus({
        state: 'error',
        lastSyncedAt: this._status.lastSyncedAt,
        error: error instanceof Error ? error.message : String(error),
      });
      return this.tasks();
    }
  }

  async markDone(pageId: string, summary?: string): Promise<NotionTaskSummary[]> {
    const active = this.activeConfig();
    if (!active) throw new Error('尚未啟用 Notion 看板同步');
    const schema = await this.schemaFor(active.client, active.databaseId);
    const props = buildMarkDoneProperties(
      summary,
      new Date(this.now()).toISOString(),
      schema.properties,
    );
    await active.client.updatePageProperties(pageId, props);
    return this.refresh();
  }

  private async schemaFor(
    client: INotionDatabaseClient,
    databaseId: string,
  ): Promise<DatabaseSchemaInfo> {
    if (this.cachedSchema && this.cachedSchema.databaseId === databaseId) {
      return this.cachedSchema.info;
    }
    const info = await client.getDatabaseSchema(databaseId);
    this.cachedSchema = { databaseId, info };
    return info;
  }

  private activeConfig(): {
    client: INotionDatabaseClient;
    databaseId: string;
    pollMs: number;
  } | null {
    const { notionHub } = this.deps.store.get();
    if (!notionHub.enabled) return null;
    const databaseId = parseNotionId(notionHub.databaseId);
    const token = this.deps.store.notionToken();
    if (!databaseId || !token) return null;

    if (!this.cachedClient || this.cachedToken !== token) {
      this.cachedToken = token;
      this.cachedClient = this.clientFactory(token);
    }
    return {
      client: this.cachedClient,
      databaseId,
      pollMs: Math.max(5, notionHub.pollIntervalSec) * 1000,
    };
  }

  private schedulePoll(ms: number): void {
    if (!this.running) return;
    this.clearPollTimer();
    this.pollTimer = this.timers.setTimeout(() => {
      void this.refresh().finally(() => {
        const active = this.activeConfig();
        if (this.running && active) this.schedulePoll(active.pollMs);
      });
    }, ms);
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== undefined) {
      this.timers.clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private setStatus(next: NotionSyncRuntimeStatus): void {
    this._status = next;
    this.emit('status', this.status());
  }
}
