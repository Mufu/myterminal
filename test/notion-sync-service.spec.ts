import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Cipher } from '../src/main/cli-auth-store';
import { IntegrationStore } from '../src/main/integration-store';
import type {
  DatabaseSchemaInfo,
  INotionDatabaseClient,
} from '../src/main/notion/notion-client';
import { NotionSyncService } from '../src/main/notion/notion-sync-service';
import type { WorkflowSyncTarget } from '../src/main/notion/notion-sync-service';
import { NotionTaskBoardService } from '../src/main/notion/notion-task-board';
import { defaultIntegrationSettings } from '../src/shared/integrations';
import type { NotionTaskSummary } from '../src/shared/integrations';
import type { RunState, WorkflowDefinition } from '../src/shared/workflow';
import { ManualTimers } from './fakes/fake-workflow';

const DB_ID = '0123456789abcdef0123456789abcdef';
const PAGE_1 = '11111111-2222-3333-4444-555555555555';

const fakeCipher: Cipher = {
  encrypt: (plain) => `enc:${plain}`,
  decrypt: (secret) => secret.slice(4),
};

const FULL_SCHEMA: DatabaseSchemaInfo = {
  titlePropertyName: 'Title',
  workflowPropertyType: 'rich_text',
  properties: new Set([
    'Title',
    'Status',
    'Workflow',
    'Project Cwd',
    'Run ID',
    'Agent Kind',
    'Agent Session ID',
    'Permission',
    'Approval',
    'Machine',
    'Cost',
    'Summary',
    'Last Synced',
  ]),
};

function makeStore(over: {
  enabled?: boolean;
  syncWorkflowRuns?: boolean;
  remoteApproval?: boolean;
  autoClaimReadyTasks?: boolean;
  machineName?: string;
} = {}) {
  let raw: string | null = null;
  const store = new IntegrationStore(
    () => raw,
    (content) => {
      raw = content;
    },
    fakeCipher,
    over.machineName ?? 'PC-A',
  );
  const d = defaultIntegrationSettings(over.machineName ?? 'PC-A');
  store.save({
    notionToken: 'ntn_live',
    localBridge: d.localBridge,
    notionHub: {
      ...d.notionHub,
      enabled: over.enabled ?? true,
      databaseId: DB_ID,
      pollIntervalSec: 10,
      syncWorkflowRuns: over.syncWorkflowRuns ?? true,
      remoteApproval: over.remoteApproval ?? true,
      autoClaimReadyTasks: over.autoClaimReadyTasks ?? false,
      machineName: over.machineName ?? 'PC-A',
    },
    notionAgentContext: d.notionAgentContext,
  });
  return store;
}

class FakeWorkflowService extends EventEmitter implements WorkflowSyncTarget {
  runs: RunState[] = [];
  readonly started: Array<{ def: WorkflowDefinition; params: Record<string, string> }> = [];
  readonly resumed: Array<{ runId: string; approved: boolean }> = [];

  list(): RunState[] {
    return this.runs;
  }

  start(definition: WorkflowDefinition, params: Record<string, string>): string {
    this.started.push({ def: definition, params });
    return `run-${this.started.length}`;
  }

  resume(runId: string, answer: { approved: boolean }): void {
    this.resumed.push({ runId, approved: answer.approved });
  }

  push(runs: RunState[]): void {
    this.runs = runs;
    this.emit('changed', runs);
  }
}

function makeFakeClient(over: Partial<INotionDatabaseClient> = {}): INotionDatabaseClient {
  return {
    testConnection: async () => ({ ok: true }),
    readPageText: async () => '',
    appendPageSummary: async () => {},
    getDatabaseSchema: async () => FULL_SCHEMA,
    queryDatabaseTasks: async () => [],
    getTaskPage: async () => undefined,
    createDatabasePage: async (_db, _props) => ({
      pageId: PAGE_1,
      title: 'created',
      status: 'Running',
    }),
    updatePageProperties: async (pageId) => ({
      pageId,
      title: 'updated',
      status: 'Running',
    }),
    ...over,
  };
}

function makeRun(over: Partial<RunState> = {}): RunState {
  return {
    runId: 'run-1',
    workflowId: 'agy-claude-cross-review',
    name: '雙 AI 互驗',
    status: 'running',
    params: { task: '實作功能', cwd: 'D:/repo' },
    nodes: {
      coder: {
        label: 'Antigravity 實作',
        kind: 'agy',
        status: 'failed',
        sessionId: 's1',
        agentSessionId: 'agy-conv-9',
        permission: 'edit',
        attempts: 3,
      },
    },
    totalCostUsd: 0.15,
    startedAt: 1000,
    ...over,
  };
}

describe('NotionSyncService', () => {
  it('running 狀態走防抖同步，waiting_approval / failed 立即同步並回寫可接手 session', async () => {
    const timers = new ManualTimers();
    const created: Array<Record<string, unknown>> = [];
    const updated: Array<{ pageId: string; props: Record<string, unknown> }> = [];
    const client = makeFakeClient({
      createDatabasePage: async (_db, props) => {
        created.push(props);
        return { pageId: PAGE_1, title: '雙 AI 互驗', status: 'Running' };
      },
      updatePageProperties: async (pageId, props) => {
        updated.push({ pageId, props });
        return { pageId, title: '雙 AI 互驗', status: 'Needs Human' };
      },
    });

    const wf = new FakeWorkflowService();
    const service = new NotionSyncService({
      store: makeStore(),
      workflows: wf,
      findWorkflow: () => undefined,
      clientFactory: () => client,
      timers,
      now: () => 5_000,
    });
    service.start();

    // running 先進入防抖計時，尚未立刻呼叫 Notion。
    wf.push([makeRun({ status: 'running' })]);
    expect(created).toHaveLength(0);

    // 觸發防抖計時器後建立頁面。
    timers.fireAll();
    await Promise.resolve();
    await Promise.resolve();
    expect(created).toHaveLength(1);
    expect(created[0].Status).toEqual({ select: { name: 'Running' } });

    // 進入失敗且有 agentSessionId 時立即更新為 Needs Human 並寫入接手資訊。
    wf.push([makeRun({ status: 'failed', error: '審查未過' })]);
    await Promise.resolve();
    await Promise.resolve();
    expect(updated).toHaveLength(1);
    expect(updated[0].pageId).toBe(PAGE_1);
    expect(updated[0].props.Status).toEqual({ select: { name: 'Needs Human' } });
    expect(updated[0].props['Agent Kind']).toEqual({ select: { name: 'agy' } });
    expect(updated[0].props['Agent Session ID']).toEqual({
      rich_text: [{ type: 'text', text: { content: 'agy-conv-9' } }],
    });
    service.stop();
  });

  it('pollOnce 偵測遠端 Approval = Approved / Rejected 時自動 resume 工作流', async () => {
    const wf = new FakeWorkflowService();
    wf.runs = [
      makeRun({
        runId: 'run-wait',
        status: 'waiting_approval',
        params: { task: 'x', cwd: 'D:/repo', notionPage: PAGE_1 },
      }),
    ];
    let remoteApproval: NotionTaskSummary['approval'] = 'Pending';
    const client = makeFakeClient({
      getTaskPage: async (pageId) => ({
        pageId,
        title: 't',
        status: 'Needs Approval',
        approval: remoteApproval,
      }),
    });

    const service = new NotionSyncService({
      store: makeStore({ remoteApproval: true }),
      workflows: wf,
      findWorkflow: () => undefined,
      clientFactory: () => client,
      timers: new ManualTimers(),
    });

    await service.pollOnce();
    expect(wf.resumed).toEqual([]);

    remoteApproval = 'Approved';
    await service.pollOnce();
    expect(wf.resumed).toEqual([{ runId: 'run-wait', approved: true }]);
  });

  it('自動撿單使用 Machine 樂觀鎖：搶贏才啟動，被他機搶走則退讓', async () => {
    const def: WorkflowDefinition = {
      version: 1,
      id: 'agy-claude-cross-review',
      name: '雙 AI 互驗',
      nodes: [
        { id: 'start', type: 'start', label: '開始', position: { x: 0, y: 0 } },
        { id: 'end', type: 'end', label: '結束', position: { x: 100, y: 0 } },
      ],
      edges: [{ from: 'start', to: 'end' }],
    };

    const wf = new FakeWorkflowService();
    let winnerMachine = 'PC-B';
    const client = makeFakeClient({
      queryDatabaseTasks: async () => [
        {
          pageId: PAGE_1,
          title: '待辦票',
          status: 'Ready',
          workflowId: 'agy-claude-cross-review',
          cwd: 'D:/repo',
        },
      ],
      getTaskPage: async (pageId) => ({
        pageId,
        title: '待辦票',
        status: 'Running',
        machine: winnerMachine,
      }),
      readPageText: async () => '請幫我加上登入驗證',
    });

    const service = new NotionSyncService({
      store: makeStore({ autoClaimReadyTasks: true, machineName: 'PC-A' }),
      workflows: wf,
      findWorkflow: (id) => (id === def.id ? def : undefined),
      clientFactory: () => client,
      timers: new ManualTimers(),
    });

    // 第一次他機 PC-B 搶贏，PC-A 不該啟動。
    await service.pollOnce();
    expect(wf.started).toHaveLength(0);

    // 第二次 PC-A 搶贏，讀取內文並啟動工作流。
    winnerMachine = 'PC-A';
    await service.pollOnce();
    expect(wf.started).toHaveLength(1);
    expect(wf.started[0].params).toEqual({
      task: '請幫我加上登入驗證',
      cwd: 'D:/repo',
      notionPage: PAGE_1,
    });
  });

  it('開關 2 關閉時完全不呼叫 Notion API', async () => {
    const querySpy = vi.fn(async () => []);
    const wf = new FakeWorkflowService();
    const service = new NotionSyncService({
      store: makeStore({ enabled: false }),
      workflows: wf,
      findWorkflow: () => undefined,
      clientFactory: () => makeFakeClient({ queryDatabaseTasks: querySpy }),
      timers: new ManualTimers(),
    });
    service.start();
    await service.pollOnce();
    expect(service.status().state).toBe('disabled');
    expect(querySpy).not.toHaveBeenCalled();
    service.stop();
  });
});

describe('NotionTaskBoardService', () => {
  it('refresh 載入任務清單，markDone 更新狀態後重新整理', async () => {
    const patched: Array<{ pageId: string; props: Record<string, unknown> }> = [];
    let list: NotionTaskSummary[] = [
      {
        pageId: PAGE_1,
        title: '修補 bug',
        status: 'Needs Human',
        cwd: 'D:/repo',
        agentKind: 'agy',
        agentSessionId: 'agy-123',
        permission: 'full',
      },
    ];
    const client = makeFakeClient({
      queryDatabaseTasks: async () => list,
      updatePageProperties: async (pageId, props) => {
        patched.push({ pageId, props });
        list = [];
        return { pageId, title: '修補 bug', status: 'Done' };
      },
    });

    const board = new NotionTaskBoardService({
      store: makeStore({ enabled: true }),
      clientFactory: () => client,
      timers: new ManualTimers(),
      now: () => 9_000,
    });

    const loaded = await board.refresh();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].agentSessionId).toBe('agy-123');

    const afterDone = await board.markDone(PAGE_1, '已手動修完');
    expect(patched).toHaveLength(1);
    expect(patched[0].props.Status).toEqual({ select: { name: 'Done' } });
    expect(afterDone).toEqual([]);
  });
});
