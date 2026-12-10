import type { AgentKind, AgentPermission } from '../../shared/agent';
import { isAgentKind, isAgentPermission } from '../../shared/agent';
import type {
  NotionApprovalState,
  NotionTaskStatus,
  NotionTaskSummary,
} from '../../shared/integrations';
import type { RunNodeState, RunState } from '../../shared/workflow';

const MAX_SUMMARY_CHARS = 1_800;

interface RichTextItem {
  plain_text?: string;
}

function readRichText(items: unknown): string {
  if (!Array.isArray(items)) return '';
  return (items as RichTextItem[])
    .map((item) => (typeof item?.plain_text === 'string' ? item.plain_text : ''))
    .join('')
    .trim();
}

function readPropertyText(
  props: Record<string, unknown>,
  name: string,
): string | undefined {
  const prop = props[name];
  if (typeof prop !== 'object' || prop === null) return undefined;
  const record = prop as {
    type?: string;
    rich_text?: unknown;
    title?: unknown;
    select?: { name?: string } | null;
    status?: { name?: string } | null;
    date?: { start?: string } | null;
  };
  switch (record.type) {
    case 'rich_text':
      return readRichText(record.rich_text) || undefined;
    case 'title':
      return readRichText(record.title) || undefined;
    case 'select':
      return record.select?.name?.trim() || undefined;
    case 'status':
      return record.status?.name?.trim() || undefined;
    case 'date':
      return record.date?.start?.trim() || undefined;
    default:
      return undefined;
  }
}

function findTitleText(props: Record<string, unknown>): string {
  for (const prop of Object.values(props)) {
    if (typeof prop === 'object' && prop !== null && (prop as { type?: string }).type === 'title') {
      return readRichText((prop as { title?: unknown }).title);
    }
  }
  return '';
}

function asApproval(value: string | undefined): NotionApprovalState | undefined {
  if (value === 'Pending' || value === 'Approved' || value === 'Rejected') return value;
  return undefined;
}

/** 把 Notion Database query 回傳的單頁 JSON 轉成 NotionTaskSummary。 */
export function parseNotionTaskPage(page: Record<string, unknown>): NotionTaskSummary | undefined {
  const pageId = typeof page.id === 'string' ? page.id.trim() : '';
  if (!pageId) return undefined;
  const props =
    typeof page.properties === 'object' && page.properties !== null
      ? (page.properties as Record<string, unknown>)
      : {};

  const rawKind = readPropertyText(props, 'Agent Kind');
  const rawPerm = readPropertyText(props, 'Permission');

  return {
    pageId,
    url: typeof page.url === 'string' ? page.url : undefined,
    title: findTitleText(props) || '(未命名任務)',
    status: readPropertyText(props, 'Status') ?? 'Draft',
    workflowId: readPropertyText(props, 'Workflow'),
    cwd: readPropertyText(props, 'Project Cwd'),
    runId: readPropertyText(props, 'Run ID'),
    agentKind: rawKind && isAgentKind(rawKind) ? (rawKind as AgentKind) : undefined,
    agentSessionId: readPropertyText(props, 'Agent Session ID'),
    permission: rawPerm && isAgentPermission(rawPerm) ? (rawPerm as AgentPermission) : undefined,
    approval: asApproval(readPropertyText(props, 'Approval')),
    machine: readPropertyText(props, 'Machine'),
    cost: readPropertyText(props, 'Cost'),
    summary: readPropertyText(props, 'Summary'),
    lastSynced: readPropertyText(props, 'Last Synced'),
  };
}

/** 挑出最適合交接給 Terminal 接手的節點（失敗且有對話 ID 優先，否則取最後一個有對話 ID 的節點）。 */
export function pickHandoffNode(run: RunState): RunNodeState | undefined {
  const nodes = Object.values(run.nodes);
  const failedWithSession = [...nodes]
    .reverse()
    .find((node) => node.status === 'failed' && node.agentSessionId && node.kind);
  if (failedWithSession) return failedWithSession;
  return [...nodes].reverse().find((node) => node.agentSessionId && node.kind);
}

/** 將 WorkflowService 的 RunStatus 對應到 Notion Database 的 Status 選項。 */
export function runStateToNotionStatus(run: RunState): NotionTaskStatus {
  switch (run.status) {
    case 'running':
      return 'Running';
    case 'waiting_approval':
      return 'Needs Approval';
    case 'done':
      return 'Done';
    case 'rejected':
      return 'Rejected';
    case 'cancelled':
      return 'Failed';
    case 'failed':
      return pickHandoffNode(run) ? 'Needs Human' : 'Failed';
  }
}

export function formatRunCost(run: RunState): string {
  if (run.totalCostUsd > 0) return `$${run.totalCostUsd.toFixed(3)}`;
  if (run.totalTokens && run.totalTokens > 0) {
    return run.totalTokens >= 1000
      ? `${(run.totalTokens / 1000).toFixed(1)}k tokens`
      : `${run.totalTokens} tokens`;
  }
  return '';
}

export function buildRunSummary(run: RunState): string {
  if (run.status === 'waiting_approval' && run.question) {
    return `等待批准：${run.question}`.slice(0, MAX_SUMMARY_CHARS);
  }
  if (run.error) return run.error.slice(0, MAX_SUMMARY_CHARS);
  const entries = Object.values(run.nodes)
    .filter((node) => node.status !== 'idle' && node.status !== 'skipped')
    .map((node) => `${node.label}: ${node.status}`);
  return entries.join(' · ').slice(0, MAX_SUMMARY_CHARS);
}

function richTextProp(text: string): Record<string, unknown> {
  const trimmed = text.trim().slice(0, MAX_SUMMARY_CHARS);
  return {
    rich_text: trimmed ? [{ type: 'text', text: { content: trimmed } }] : [],
  };
}

function selectProp(name: string | undefined): Record<string, unknown> {
  return { select: name ? { name } : null };
}

export interface BuildRunPropertiesOptions {
  machineName?: string;
  nowIso: string;
  includeTitle?: boolean;
  /** 若已知資料庫的 Title 欄位名稱（預設 "Title"）。 */
  titlePropertyName?: string;
  /** Database 的 Workflow 欄位類型，預設 rich_text 相容性最高。 */
  workflowPropertyType?: 'select' | 'rich_text';
  /** 若提供資料庫實際欄位清單，只送資料庫裡存在的欄位避免 400 錯誤。 */
  availableProperties?: ReadonlySet<string>;
}

/** 將 RunState 轉成 Notion Pages API 的 properties 物件。 */
export function buildRunNotionProperties(
  run: RunState,
  options: BuildRunPropertiesOptions,
): Record<string, unknown> {
  const status = runStateToNotionStatus(run);
  const handoff = pickHandoffNode(run);
  const titlePropName = options.titlePropertyName ?? 'Title';
  const taskLine = (run.params.task ?? '').trim().split('\n')[0] ?? '';
  const titleText = taskLine ? `${run.name} · ${taskLine}`.slice(0, 120) : run.name;
  const cwd = (run.params.cwd ?? '').trim();
  const cost = formatRunCost(run);
  const summary = buildRunSummary(run);

  const approval: NotionApprovalState | undefined =
    run.status === 'waiting_approval'
      ? 'Pending'
      : run.status === 'rejected'
        ? 'Rejected'
        : undefined;

  const props: Record<string, unknown> = {
    Status: selectProp(status),
    Workflow:
      options.workflowPropertyType === 'select'
        ? selectProp(run.workflowId)
        : richTextProp(run.workflowId),
    'Run ID': richTextProp(run.runId),
    'Last Synced': { date: { start: options.nowIso } },
  };

  if (options.includeTitle) {
    props[titlePropName] = {
      title: [{ type: 'text', text: { content: titleText } }],
    };
  }
  if (cwd) props['Project Cwd'] = richTextProp(cwd);
  if (handoff?.kind) props['Agent Kind'] = selectProp(handoff.kind);
  if (handoff?.agentSessionId) props['Agent Session ID'] = richTextProp(handoff.agentSessionId);
  if (handoff?.permission) props.Permission = selectProp(handoff.permission);
  if (approval) props.Approval = selectProp(approval);
  if (options.machineName?.trim()) props.Machine = richTextProp(options.machineName);
  if (cost) props.Cost = richTextProp(cost);
  if (summary) props.Summary = richTextProp(summary);

  if (!options.availableProperties) return props;
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (options.availableProperties.has(key)) filtered[key] = value;
  }
  return filtered;
}

export function buildMarkDoneProperties(
  summary: string | undefined,
  nowIso: string,
  availableProperties?: ReadonlySet<string>,
): Record<string, unknown> {
  const props: Record<string, unknown> = {
    Status: selectProp('Done'),
    'Last Synced': { date: { start: nowIso } },
  };
  if (summary?.trim()) props.Summary = richTextProp(summary);
  if (!availableProperties) return props;
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (availableProperties.has(key)) filtered[key] = value;
  }
  return filtered;
}
