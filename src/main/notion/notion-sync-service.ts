import { EventEmitter } from 'node:events';
import type {
  NotionSyncRuntimeStatus,
  NotionTaskSummary,
} from '../../shared/integrations';
import { parseNotionId } from '../../shared/integrations';
import type { RunState, WorkflowDefinition } from '../../shared/workflow';
import type { IntegrationStore } from '../integration-store';
import type { Timers } from '../workflow/graph-compiler';
import { realTimers } from '../workflow/graph-compiler';
import type { DatabaseSchemaInfo, INotionDatabaseClient } from './notion-client';
import { NotionHttpClient } from './notion-client';
import {
  buildRunNotionProperties,
  pickHandoffNode,
  runStateToNotionStatus,
} from './notion-mapper';

const DEBOUNCE_SYNC_MS = 1_500;

/** WorkflowService 暴露給同步服務的最小介面，方便單元測試注入假物件。 */
export interface WorkflowSyncTarget {
  list(): RunState[];
  on(event: 'changed', listener: (runs: RunState[]) => void): unknown;
  off?(event: 'changed', listener: (runs: RunState[]) => void): unknown;
  start(definition: WorkflowDefinition, params: Record<string, string>): string;
  resume(runId: string, answer: { approved: boolean }): void;
}

export interface NotionSyncDeps {
  store: IntegrationStore;
  workflows: WorkflowSyncTarget;
  findWorkflow: (id: string) => WorkflowDefinition | undefined;
  clientFactory?: (token: string) => INotionDatabaseClient;
  timers?: Timers;
  now?: () => number;
}

type SyncEvents = {
  status: [NotionSyncRuntimeStatus];
};

/**
 * NotionSyncService — 執行於工作流程式（myterminal-workflow）的開關 2 服務。
 * 負責：
 * 1. 訂閱 WorkflowService.changed，防抖回寫 RunState 到 Notion Database（終端／批准狀態即時寫入）。
 * 2. 輪詢等待批准的頁面，若遠端改為 Approved / Rejected 則呼叫 WorkflowService.resume()。
 * 3. （選用）輪詢 Status = Ready 的頁面，以 Machine 樂觀鎖認領並啟動對應工作流。
 */
export class NotionSyncService extends EventEmitter<SyncEvents> {
  private readonly timers: Timers;
  private readonly now: () => number;
  private readonly clientFactory: (token: string) => INotionDatabaseClient;

  private readonly runToPage = new Map<string, string>();
  private readonly lastSignature = new Map<string, string>();
  private readonly pendingRuns = new Map<string, RunState>();
  private readonly claimedPages = new Set<string>();
  private readonly syncTimers = new Map<string, unknown>();

  private pollTimer: unknown;
  private running = false;
  private polling = false;
  private cachedToken?: string;
  private cachedClient?: INotionDatabaseClient;
  private cachedSchema?: { databaseId: string; info: DatabaseSchemaInfo };
  private _status: NotionSyncRuntimeStatus = { state: 'disabled' };

  private readonly onWorkflowChanged = (runs: RunState[]): void => {
    this.handleRunsChanged(runs);
  };

  constructor(private readonly deps: NotionSyncDeps) {
    super();
    this.timers = deps.timers ?? realTimers;
    this.now = deps.now ?? Date.now;
    this.clientFactory = deps.clientFactory ?? ((token) => new NotionHttpClient(token));
  }

  status(): NotionSyncRuntimeStatus {
    return { ...this._status };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.deps.workflows.on('changed', this.onWorkflowChanged);
    this.reload();
  }

  reload(): void {
    this.clearPollTimer();
    this.cachedSchema = undefined;
    const active = this.activeConfig();
    if (!active) {
      this.setStatus({ state: 'disabled' });
      return;
    }
    this.setStatus({ state: 'idle', lastSyncedAt: this._status.lastSyncedAt });
    this.schedulePoll(active.pollMs);
  }

  stop(): void {
    this.running = false;
    this.clearPollTimer();
    for (const handle of this.syncTimers.values()) this.timers.clearTimeout(handle);
    this.syncTimers.clear();
    this.deps.workflows.off?.('changed', this.onWorkflowChanged);
  }

  /** 手動執行一次輪詢（遠端批准 ＋ 選用自動撿單）；測試可直接呼叫。 */
  async pollOnce(): Promise<void> {
    if (this.polling) return;
    const active = this.activeConfig();
    if (!active) {
      this.setStatus({ state: 'disabled' });
      return;
    }
    this.polling = true;
    this.setStatus({ state: 'syncing', lastSyncedAt: this._status.lastSyncedAt });
    try {
      if (active.remoteApproval) {
        await this.pollRemoteApprovals(active.client);
      }
      if (active.autoClaimReadyTasks) {
        await this.pollReadyTasks(active.client, active.databaseId, active.machineName);
      }
      this.setStatus({ state: 'idle', lastSyncedAt: this.now() });
    } catch (error) {
      this.setStatus({
        state: 'error',
        lastSyncedAt: this._status.lastSyncedAt,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.polling = false;
    }
  }

  /** 立即把單筆執行狀態同步到 Notion（測試與終端狀態共用）。 */
  async syncRunNow(run: RunState): Promise<void> {
    const active = this.activeConfig();
    if (!active || !active.syncWorkflowRuns) return;

    const sig = runSignature(run);
    if (this.lastSignature.get(run.runId) === sig && this.runToPage.has(run.runId)) return;

    try {
      const schema = await this.schemaFor(active.client, active.databaseId);
      const nowIso = new Date(this.now()).toISOString();
      const linkedPage =
        this.runToPage.get(run.runId) ??
        parseNotionId(run.params.notionPage ?? run.params.notionPageId);

      if (linkedPage) {
        this.runToPage.set(run.runId, linkedPage);
        const props = buildRunNotionProperties(run, {
          machineName: active.machineName,
          nowIso,
          workflowPropertyType: schema.workflowPropertyType,
          availableProperties: schema.properties,
        });
        await active.client.updatePageProperties(linkedPage, props);
      } else {
        const props = buildRunNotionProperties(run, {
          machineName: active.machineName,
          nowIso,
          includeTitle: true,
          titlePropertyName: schema.titlePropertyName,
          workflowPropertyType: schema.workflowPropertyType,
          availableProperties: schema.properties,
        });
        const created = await active.client.createDatabasePage(active.databaseId, props);
        this.runToPage.set(run.runId, created.pageId);
      }

      this.lastSignature.set(run.runId, sig);
      this.setStatus({ state: 'idle', lastSyncedAt: this.now() });
    } catch (error) {
      this.setStatus({
        state: 'error',
        lastSyncedAt: this._status.lastSyncedAt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private handleRunsChanged(runs: RunState[]): void {
    const active = this.activeConfig();
    if (!active || !active.syncWorkflowRuns) return;

    for (const run of runs) {
      const sig = runSignature(run);
      if (this.lastSignature.get(run.runId) === sig && this.runToPage.has(run.runId)) continue;
      this.pendingRuns.set(run.runId, run);
      const existingTimer = this.syncTimers.get(run.runId);
      if (existingTimer !== undefined) {
        this.timers.clearTimeout(existingTimer);
        this.syncTimers.delete(run.runId);
      }

      const immediate = run.status !== 'running';
      if (immediate) {
        this.pendingRuns.delete(run.runId);
        void this.syncRunNow(run);
      } else {
        const handle = this.timers.setTimeout(() => {
          this.syncTimers.delete(run.runId);
          const latest = this.pendingRuns.get(run.runId);
          this.pendingRuns.delete(run.runId);
          if (latest) void this.syncRunNow(latest);
        }, DEBOUNCE_SYNC_MS);
        this.syncTimers.set(run.runId, handle);
      }
    }
  }

  private async pollRemoteApprovals(client: INotionDatabaseClient): Promise<void> {
    const waiting = this.deps.workflows
      .list()
      .filter((run) => run.status === 'waiting_approval');
    for (const run of waiting) {
      const pageId =
        this.runToPage.get(run.runId) ??
        parseNotionId(run.params.notionPage ?? run.params.notionPageId);
      if (!pageId) continue;
      this.runToPage.set(run.runId, pageId);

      const page = await client.getTaskPage(pageId);
      if (!page?.approval || page.approval === 'Pending') continue;
      this.deps.workflows.resume(run.runId, { approved: page.approval === 'Approved' });
    }
  }

  private async pollReadyTasks(
    client: INotionDatabaseClient,
    databaseId: string,
    machineName: string,
  ): Promise<void> {
    const ready = await client.queryDatabaseTasks(databaseId, { statuses: ['Ready'] });
    const schema = await this.schemaFor(client, databaseId);

    for (const task of ready) {
      if (this.claimedPages.has(task.pageId)) continue;
      if (task.runId || task.machine) continue;
      if (!task.workflowId || !task.cwd) continue;

      const definition = this.deps.findWorkflow(task.workflowId);
      if (!definition) continue;

      const won = await this.claimTaskOptimistically(client, task, machineName, schema);
      if (!won) continue;

      this.claimedPages.add(task.pageId);
      try {
        const pageBody = await client.readPageText(task.pageId).catch(() => '');
        const taskPrompt = pageBody.trim() || task.title;
        const params: Record<string, string> = {
          task: taskPrompt,
          cwd: task.cwd,
          notionPage: task.pageId,
        };
        const runId = this.deps.workflows.start(definition, params);
        this.runToPage.set(runId, task.pageId);
      } catch (error) {
        this.claimedPages.delete(task.pageId);
        // 啟動失敗（例如工作目錄不存在）把錯誤回寫進 Notion，避免卡在 Running。
        const failProps: Record<string, unknown> = {};
        if (schema.properties.has('Status')) failProps.Status = { select: { name: 'Failed' } };
        if (schema.properties.has('Summary')) {
          failProps.Summary = {
            rich_text: [
              {
                type: 'text',
                text: { content: (error instanceof Error ? error.message : String(error)).slice(0, 1800) },
              },
            ],
          };
        }
        await client.updatePageProperties(task.pageId, failProps).catch(() => {});
      }
    }
  }

  private async claimTaskOptimistically(
    client: INotionDatabaseClient,
    task: NotionTaskSummary,
    machineName: string,
    schema: DatabaseSchemaInfo,
  ): Promise<boolean> {
    const claimProps: Record<string, unknown> = {};
    if (schema.properties.has('Status')) claimProps.Status = { select: { name: 'Running' } };
    if (schema.properties.has('Machine') && machineName) {
      claimProps.Machine = { rich_text: [{ type: 'text', text: { content: machineName } }] };
    }
    if (schema.properties.has('Last Synced')) {
      claimProps['Last Synced'] = { date: { start: new Date(this.now()).toISOString() } };
    }
    await client.updatePageProperties(task.pageId, claimProps);

    // 樂觀鎖確認：重讀頁面確認沒有被另一台機器覆寫。
    if (!schema.properties.has('Machine') || !machineName) return true;
    const verified = await client.getTaskPage(task.pageId);
    return verified?.machine === machineName;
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
    syncWorkflowRuns: boolean;
    autoClaimReadyTasks: boolean;
    remoteApproval: boolean;
    machineName: string;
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
      syncWorkflowRuns: notionHub.syncWorkflowRuns,
      autoClaimReadyTasks: notionHub.autoClaimReadyTasks,
      remoteApproval: notionHub.remoteApproval,
      machineName: notionHub.machineName || 'local',
    };
  }

  private schedulePoll(ms: number): void {
    if (!this.running) return;
    this.clearPollTimer();
    this.pollTimer = this.timers.setTimeout(() => {
      void this.pollOnce().finally(() => {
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

function runSignature(run: RunState): string {
  const handoff = pickHandoffNode(run);
  return JSON.stringify([
    run.status,
    runStateToNotionStatus(run),
    run.question ?? '',
    run.error ?? '',
    run.totalCostUsd,
    run.totalTokens ?? 0,
    handoff?.kind ?? '',
    handoff?.agentSessionId ?? '',
    handoff?.permission ?? '',
  ]);
}
