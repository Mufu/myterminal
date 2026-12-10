import type {
  NotionTaskSummary,
  TestNotionConnectionResult,
} from '../../shared/integrations';
import { parseNotionId } from '../../shared/integrations';
import { parseNotionTaskPage } from './notion-mapper';

export const NOTION_API_BASE = 'https://api.notion.com/v1';
export const NOTION_API_VERSION = '2022-06-28';
export const DEFAULT_MAX_PAGE_CHARS = 12_000;
const MIN_REQUEST_INTERVAL_MS = 350;
const MAX_RICH_TEXT_CHARS = 1_900;
const MAX_RETRY_429 = 3;
const MAX_BLOCK_PAGES = 5;

/** Phase 2 看板同步預期的標準欄位（測試連線時若填了 Database ID 會順便檢查）。 */
export const EXPECTED_DATABASE_PROPERTIES = [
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
] as const;

export interface FetchLikeResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<FetchLikeResponse>;

export type Sleeper = (ms: number) => Promise<void>;

export interface NotionClientDeps {
  fetch?: Fetcher;
  sleep?: Sleeper;
  now?: () => number;
  minIntervalMs?: number;
}

export interface DatabaseSchemaInfo {
  titlePropertyName: string;
  workflowPropertyType: 'select' | 'rich_text';
  properties: ReadonlySet<string>;
}

/**
 * INotionClient — 頁面級操作縫線（測試連線、讀寫頁面區塊）。
 * 測試注入 FakeNotionClient 或假 Fetcher，不碰真實網路。
 */
export interface INotionClient {
  testConnection(options?: {
    databaseId?: string;
    pageId?: string;
  }): Promise<TestNotionConnectionResult>;
  readPageText(pageId: string, maxChars?: number): Promise<string>;
  appendPageSummary(pageId: string, heading: string, body: string): Promise<void>;
}

/**
 * INotionDatabaseClient — 擴充 Database 查詢、建頁與屬性更新（開關 2 看板同步用）。
 */
export interface INotionDatabaseClient extends INotionClient {
  getDatabaseSchema(databaseId: string): Promise<DatabaseSchemaInfo>;
  queryDatabaseTasks(
    databaseId: string,
    options?: { statuses?: readonly string[]; pageSize?: number },
  ): Promise<NotionTaskSummary[]>;
  getTaskPage(pageId: string): Promise<NotionTaskSummary | undefined>;
  createDatabasePage(
    databaseId: string,
    properties: Record<string, unknown>,
  ): Promise<NotionTaskSummary>;
  updatePageProperties(
    pageId: string,
    properties: Record<string, unknown>,
  ): Promise<NotionTaskSummary | undefined>;
}

interface NotionBlock {
  type?: string;
  [key: string]: unknown;
}

interface NotionRichText {
  plain_text?: string;
}

const defaultSleep: Sleeper = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const defaultFetch: Fetcher = (url, init) => fetch(url, init);

/**
 * NotionHttpClient — 以 Node 24 內建 fetch 實作 Notion REST API 呼叫。
 * 內建單一序列化限流佇列（預設 350ms 間隔）與 429 Retry-After 指數退避。
 */
export class NotionHttpClient implements INotionDatabaseClient {
  private readonly fetcher: Fetcher;
  private readonly sleep: Sleeper;
  private readonly now: () => number;
  private readonly minIntervalMs: number;
  private queue: Promise<void> = Promise.resolve();
  private lastRequestAt = -Infinity;

  constructor(
    private readonly token: string,
    deps: NotionClientDeps = {},
  ) {
    this.fetcher = deps.fetch ?? defaultFetch;
    this.sleep = deps.sleep ?? defaultSleep;
    this.now = deps.now ?? Date.now;
    this.minIntervalMs = deps.minIntervalMs ?? MIN_REQUEST_INTERVAL_MS;
  }

  async testConnection(options: {
    databaseId?: string;
    pageId?: string;
  } = {}): Promise<TestNotionConnectionResult> {
    try {
      const me = (await this.request('GET', '/users/me')) as Record<string, unknown>;
      const botName = typeof me.name === 'string' && me.name.trim() ? me.name.trim() : 'Notion Bot';
      const result: TestNotionConnectionResult = { ok: true, botName };

      if (options.databaseId?.trim()) {
        const dbId = parseNotionId(options.databaseId);
        if (!dbId) return { ok: false, botName, error: 'Database ID 格式無效' };
        const db = (await this.request('GET', `/databases/${dbId}`)) as Record<string, unknown>;
        result.databaseTitle = plainTitle(db.title) || '(未命名資料庫)';
        const props =
          typeof db.properties === 'object' && db.properties !== null
            ? Object.keys(db.properties as Record<string, unknown>)
            : [];
        const missing = EXPECTED_DATABASE_PROPERTIES.filter((name) => !props.includes(name));
        if (missing.length > 0) result.missingProperties = missing;
      }

      if (options.pageId?.trim()) {
        const pageId = parseNotionId(options.pageId);
        if (!pageId) return { ok: false, botName, error: 'Page ID 格式無效' };
        const page = (await this.request('GET', `/pages/${pageId}`)) as Record<string, unknown>;
        result.pageTitle = extractPageTitle(page) || '(未命名頁面)';
      }

      return result;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async readPageText(pageId: string, maxChars = DEFAULT_MAX_PAGE_CHARS): Promise<string> {
    const id = parseNotionId(pageId);
    if (!id) throw new Error(`無效的 Notion Page ID：${pageId}`);

    const lines: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_BLOCK_PAGES; page += 1) {
      const query = cursor
        ? `?page_size=100&start_cursor=${encodeURIComponent(cursor)}`
        : '?page_size=100';
      const data = (await this.request('GET', `/blocks/${id}/children${query}`)) as {
        results?: NotionBlock[];
        has_more?: boolean;
        next_cursor?: string | null;
      };
      for (const block of data.results ?? []) {
        const line = extractBlockLine(block);
        if (line) lines.push(line);
      }
      if (!data.has_more || !data.next_cursor) break;
      cursor = data.next_cursor;
    }

    const text = lines.join('\n').trim();
    if (text.length <= maxChars) return text;
    const prefix = '...(較早內容已略過)...\n';
    const budget = Math.max(0, maxChars - prefix.length);
    return `${prefix}${text.slice(-budget)}`;
  }

  async appendPageSummary(pageId: string, heading: string, body: string): Promise<void> {
    const id = parseNotionId(pageId);
    if (!id) throw new Error(`無效的 Notion Page ID：${pageId}`);

    const headingText = heading.trim().slice(0, MAX_RICH_TEXT_CHARS) || '節點執行摘要';
    const chunks = chunkText(body.trim() || '(無輸出)', MAX_RICH_TEXT_CHARS);
    const children: unknown[] = [
      {
        object: 'block',
        type: 'heading_3',
        heading_3: {
          rich_text: [{ type: 'text', text: { content: headingText } }],
        },
      },
      ...chunks.map((chunk) => ({
        object: 'block',
        type: 'paragraph',
        paragraph: {
          rich_text: [{ type: 'text', text: { content: chunk } }],
        },
      })),
    ];

    // Notion 單次 append 最多 100 個 block，分批送出確保安全。
    const BATCH = 90;
    for (let i = 0; i < children.length; i += BATCH) {
      await this.request('PATCH', `/blocks/${id}/children`, {
        children: children.slice(i, i + BATCH),
      });
    }
  }

  async getDatabaseSchema(databaseId: string): Promise<DatabaseSchemaInfo> {
    const id = parseNotionId(databaseId);
    if (!id) throw new Error(`無效的 Notion Database ID：${databaseId}`);
    const db = (await this.request('GET', `/databases/${id}`)) as {
      properties?: Record<string, { type?: string }>;
    };
    const rawProps = db.properties ?? {};
    const names = new Set(Object.keys(rawProps));
    let titlePropertyName = 'Title';
    for (const [name, meta] of Object.entries(rawProps)) {
      if (meta?.type === 'title') {
        titlePropertyName = name;
        break;
      }
    }
    const workflowPropertyType =
      rawProps.Workflow?.type === 'select' ? 'select' : 'rich_text';
    return { titlePropertyName, workflowPropertyType, properties: names };
  }

  async queryDatabaseTasks(
    databaseId: string,
    options: { statuses?: readonly string[]; pageSize?: number } = {},
  ): Promise<NotionTaskSummary[]> {
    const id = parseNotionId(databaseId);
    if (!id) throw new Error(`無效的 Notion Database ID：${databaseId}`);
    const body: Record<string, unknown> = {
      page_size: options.pageSize ?? 50,
      sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }],
    };
    if (options.statuses && options.statuses.length === 1) {
      body.filter = { property: 'Status', select: { equals: options.statuses[0] } };
    } else if (options.statuses && options.statuses.length > 1) {
      body.filter = {
        or: options.statuses.map((status) => ({
          property: 'Status',
          select: { equals: status },
        })),
      };
    }
    const data = (await this.request('POST', `/databases/${id}/query`, body)) as {
      results?: Array<Record<string, unknown>>;
    };
    const tasks: NotionTaskSummary[] = [];
    for (const page of data.results ?? []) {
      const parsed = parseNotionTaskPage(page);
      if (parsed) tasks.push(parsed);
    }
    return tasks;
  }

  async getTaskPage(pageId: string): Promise<NotionTaskSummary | undefined> {
    const id = parseNotionId(pageId);
    if (!id) throw new Error(`無效的 Notion Page ID：${pageId}`);
    const page = (await this.request('GET', `/pages/${id}`)) as Record<string, unknown>;
    return parseNotionTaskPage(page);
  }

  async createDatabasePage(
    databaseId: string,
    properties: Record<string, unknown>,
  ): Promise<NotionTaskSummary> {
    const id = parseNotionId(databaseId);
    if (!id) throw new Error(`無效的 Notion Database ID：${databaseId}`);
    const page = (await this.request('POST', '/pages', {
      parent: { database_id: id },
      properties,
    })) as Record<string, unknown>;
    const parsed = parseNotionTaskPage(page);
    if (!parsed) throw new Error('Notion 建立頁面回傳格式異常');
    return parsed;
  }

  async updatePageProperties(
    pageId: string,
    properties: Record<string, unknown>,
  ): Promise<NotionTaskSummary | undefined> {
    const id = parseNotionId(pageId);
    if (!id) throw new Error(`無效的 Notion Page ID：${pageId}`);
    const page = (await this.request('PATCH', `/pages/${id}`, { properties })) as Record<
      string,
      unknown
    >;
    return parseNotionTaskPage(page);
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    return this.schedule(async () => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.token}`,
        'Notion-Version': NOTION_API_VERSION,
      };
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      if (payload !== undefined) headers['Content-Type'] = 'application/json';

      for (let attempt = 0; ; attempt += 1) {
        const wait = this.minIntervalMs - (this.now() - this.lastRequestAt);
        if (wait > 0) await this.sleep(wait);
        this.lastRequestAt = this.now();

        const response = await this.fetcher(`${NOTION_API_BASE}${path}`, {
          method,
          headers,
          ...(payload !== undefined ? { body: payload } : {}),
        });

        if (response.status === 429 && attempt < MAX_RETRY_429) {
          const retryAfter = Number(response.headers.get('retry-after'));
          const delayMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter * 1000
              : 1000 * 2 ** attempt;
          await this.sleep(delayMs);
          continue;
        }

        if (!response.ok) {
          throw new Error(await formatNotionError(response));
        }
        return response.json();
      }
    });
  }

  private schedule<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

async function formatNotionError(response: FetchLikeResponse): Promise<string> {
  if (response.status === 401) return 'Notion Token 無效或已失效 (401)';
  if (response.status === 403) return '此 Notion Integration 沒有權限存取該頁面或資料庫 (403)';
  if (response.status === 404) return '找不到指定的 Notion 頁面或資料庫，請確認已加入 Integration 連線 (404)';
  if (response.status === 429) return 'Notion API 請求過於頻繁，重試後仍被限流 (429)';
  try {
    const parsed = (await response.json()) as { message?: string };
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return `Notion API 錯誤 (${response.status})：${parsed.message.trim()}`;
    }
  } catch {
    // 非 JSON 錯誤內文則改讀純文字。
  }
  const text = await response.text().catch(() => '');
  return `Notion API 錯誤 (${response.status})${text ? `：${text.slice(0, 200)}` : ''}`;
}

function plainTitle(richText: unknown): string {
  if (!Array.isArray(richText)) return '';
  return (richText as NotionRichText[])
    .map((item) => (typeof item?.plain_text === 'string' ? item.plain_text : ''))
    .join('')
    .trim();
}

function extractPageTitle(page: Record<string, unknown>): string {
  const properties = page.properties;
  if (typeof properties !== 'object' || properties === null) return '';
  for (const prop of Object.values(properties as Record<string, unknown>)) {
    if (typeof prop === 'object' && prop !== null && (prop as { type?: string }).type === 'title') {
      return plainTitle((prop as { title?: unknown }).title);
    }
  }
  return '';
}

export function extractBlockLine(block: NotionBlock): string {
  const type = typeof block.type === 'string' ? block.type : '';
  if (!type) return '';
  const data = block[type];
  if (typeof data !== 'object' || data === null) return '';
  const record = data as { rich_text?: unknown; checked?: boolean; language?: string };
  const text = plainTitle(record.rich_text);
  if (!text) return '';

  switch (type) {
    case 'heading_1':
      return `# ${text}`;
    case 'heading_2':
      return `## ${text}`;
    case 'heading_3':
      return `### ${text}`;
    case 'bulleted_list_item':
      return `- ${text}`;
    case 'numbered_list_item':
      return `1. ${text}`;
    case 'to_do':
      return `- [${record.checked ? 'x' : ' '}] ${text}`;
    case 'quote':
    case 'callout':
      return `> ${text}`;
    case 'code': {
      const lang = typeof record.language === 'string' ? record.language : '';
      return `\`\`\`${lang}\n${text}\n\`\`\``;
    }
    default:
      return text;
  }
}

export function chunkText(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(cursor + limit, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end);
      if (newline > cursor + Math.floor(limit / 2)) end = newline + 1;
    }
    chunks.push(text.slice(cursor, end));
    cursor = end;
  }
  return chunks;
}
