import { describe, it, expect } from 'vitest';
import {
  buildMarkDoneProperties,
  buildRunNotionProperties,
  parseNotionTaskPage,
  pickHandoffNode,
  runStateToNotionStatus,
} from '../src/main/notion/notion-mapper';
import type { RunState } from '../src/shared/workflow';

function sampleRun(over: Partial<RunState> = {}): RunState {
  return {
    runId: 'run-1',
    workflowId: 'agy-claude-cross-review',
    name: '雙 AI 互驗',
    status: 'running',
    params: { task: '實作登入頁\n附單元測試', cwd: 'D:/work/app' },
    nodes: {
      start: { label: '開始', status: 'done', attempts: 0 },
      coder: {
        label: 'Antigravity 實作',
        kind: 'agy',
        status: 'done',
        sessionId: 's1',
        agentSessionId: 'agy-sess-1',
        permission: 'edit',
        attempts: 1,
      },
      reviewer: {
        label: 'Claude 審查',
        kind: 'claude',
        status: 'failed',
        sessionId: 's2',
        agentSessionId: 'claude-sess-2',
        permission: 'readonly',
        attempts: 1,
      },
    },
    totalCostUsd: 0.125,
    startedAt: 1000,
    ...over,
  };
}

describe('parseNotionTaskPage', () => {
  it('解析標準 Notion 頁面屬性成 NotionTaskSummary', () => {
    const parsed = parseNotionTaskPage({
      id: 'page-1',
      url: 'https://www.notion.so/page-1',
      properties: {
        Name: { type: 'title', title: [{ plain_text: '修補認證 bug' }] },
        Status: { type: 'select', select: { name: 'Needs Human' } },
        Workflow: { type: 'rich_text', rich_text: [{ plain_text: 'agy-claude-cross-review' }] },
        'Project Cwd': { type: 'rich_text', rich_text: [{ plain_text: 'D:/proj' }] },
        'Run ID': { type: 'rich_text', rich_text: [{ plain_text: 'run-9' }] },
        'Agent Kind': { type: 'select', select: { name: 'agy' } },
        'Agent Session ID': { type: 'rich_text', rich_text: [{ plain_text: 'sess-xyz' }] },
        Permission: { type: 'select', select: { name: 'full' } },
        Approval: { type: 'select', select: { name: 'Approved' } },
        Machine: { type: 'rich_text', rich_text: [{ plain_text: 'DEV-PC' }] },
        Cost: { type: 'rich_text', rich_text: [{ plain_text: '$0.210' }] },
        Summary: { type: 'rich_text', rich_text: [{ plain_text: '審查未通過' }] },
        'Last Synced': { type: 'date', date: { start: '2026-12-09T01:00:00.000Z' } },
      },
    });

    expect(parsed).toEqual({
      pageId: 'page-1',
      url: 'https://www.notion.so/page-1',
      title: '修補認證 bug',
      status: 'Needs Human',
      workflowId: 'agy-claude-cross-review',
      cwd: 'D:/proj',
      runId: 'run-9',
      agentKind: 'agy',
      agentSessionId: 'sess-xyz',
      permission: 'full',
      approval: 'Approved',
      machine: 'DEV-PC',
      cost: '$0.210',
      summary: '審查未通過',
      lastSynced: '2026-12-09T01:00:00.000Z',
    });
  });

  it('缺少 page id 回傳 undefined，非法的 Agent Kind 與 Permission 自動忽略', () => {
    expect(parseNotionTaskPage({})).toBeUndefined();
    const parsed = parseNotionTaskPage({
      id: 'p2',
      properties: {
        'Agent Kind': { type: 'select', select: { name: 'unknown-cli' } },
        Permission: { type: 'select', select: { name: 'super-admin' } },
      },
    });
    expect(parsed?.agentKind).toBeUndefined();
    expect(parsed?.permission).toBeUndefined();
    expect(parsed?.title).toBe('(未命名任務)');
  });
});

describe('runStateToNotionStatus 與 buildRunNotionProperties', () => {
  it('失敗且有可接手節點時標成 Needs Human，否則標成 Failed', () => {
    const failedWithSession = sampleRun({ status: 'failed', error: '重試 3 次仍未通過' });
    expect(runStateToNotionStatus(failedWithSession)).toBe('Needs Human');
    expect(pickHandoffNode(failedWithSession)?.agentSessionId).toBe('claude-sess-2');

    const failedWithoutSession = sampleRun({
      status: 'failed',
      nodes: { start: { label: '開始', status: 'failed', attempts: 0 } },
    });
    expect(runStateToNotionStatus(failedWithoutSession)).toBe('Failed');
  });

  it('依 availableProperties 過濾欄位，避免資料庫少欄時 API 報 400', () => {
    const props = buildRunNotionProperties(
      sampleRun({ status: 'waiting_approval', question: '保留嗎？' }),
      {
        machineName: 'WORKSTATION',
        nowIso: '2026-12-09T01:00:00.000Z',
        includeTitle: true,
        availableProperties: new Set(['Title', 'Status', 'Approval', 'Agent Session ID']),
      },
    );
    expect(Object.keys(props).sort()).toEqual(['Agent Session ID', 'Approval', 'Status', 'Title']);
    expect(props.Status).toEqual({ select: { name: 'Needs Approval' } });
    expect(props.Approval).toEqual({ select: { name: 'Pending' } });
  });

  it('buildMarkDoneProperties 產生完成狀態與時間戳', () => {
    const props = buildMarkDoneProperties('已在 Terminal 手動修完', '2026-12-09T02:00:00.000Z');
    expect(props.Status).toEqual({ select: { name: 'Done' } });
    expect(props['Last Synced']).toEqual({ date: { start: '2026-12-09T02:00:00.000Z' } });
    expect(props.Summary).toBeDefined();
  });
});
