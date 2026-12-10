import { describe, it, expect } from 'vitest';
import type { FetchLikeResponse, Fetcher } from '../src/main/notion/notion-client';
import {
  EXPECTED_DATABASE_PROPERTIES,
  NotionHttpClient,
  chunkText,
} from '../src/main/notion/notion-client';

const PAGE_ID = '0123456789abcdef0123456789abcdef';
const PAGE_UUID = '01234567-89ab-cdef-0123-456789abcdef';

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): FetchLikeResponse {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe('NotionHttpClient', () => {
  it('testConnection 驗證 Token 與 Database 欄位結構', async () => {
    const calls: string[] = [];
    const fetch: Fetcher = async (url) => {
      calls.push(url);
      if (url.endsWith('/users/me')) return jsonResponse({ name: 'MyTerminal Bot' });
      if (url.endsWith(`/databases/${PAGE_UUID}`)) {
        return jsonResponse({
          title: [{ plain_text: 'AI Tasks' }],
          properties: {
            Title: { type: 'title' },
            Status: { type: 'select' },
            Workflow: { type: 'select' },
          },
        });
      }
      return jsonResponse({}, 404);
    };

    const client = new NotionHttpClient('ntn_token', { fetch, minIntervalMs: 0 });
    const result = await client.testConnection({ databaseId: PAGE_ID });
    expect(result.ok).toBe(true);
    expect(result.botName).toBe('MyTerminal Bot');
    expect(result.databaseTitle).toBe('AI Tasks');
    expect(result.missingProperties).toEqual(
      EXPECTED_DATABASE_PROPERTIES.filter((p) => p !== 'Status' && p !== 'Workflow'),
    );
    expect(calls).toHaveLength(2);
  });

  it('Token 無效 (401) 時回傳明確中文訊息', async () => {
    const fetch: Fetcher = async () => jsonResponse({ message: 'API token is invalid.' }, 401);
    const client = new NotionHttpClient('bad_token', { fetch, minIntervalMs: 0 });
    const result = await client.testConnection();
    expect(result).toEqual({
      ok: false,
      error: 'Notion Token 無效或已失效 (401)',
    });
  });

  it('readPageText 支援分頁與常見區塊格式，超過長度上限時保留尾端最新內容', async () => {
    const fetch: Fetcher = async (url) => {
      if (url.includes('start_cursor=c2')) {
        return jsonResponse({
          results: [
            { type: 'to_do', to_do: { checked: true, rich_text: [{ plain_text: '完成測試' }] } },
            { type: 'code', code: { language: 'ts', rich_text: [{ plain_text: 'const ok = true;' }] } },
          ],
          has_more: false,
        });
      }
      return jsonResponse({
        results: [
          { type: 'heading_2', heading_2: { rich_text: [{ plain_text: '需求規格' }] } },
          { type: 'bulleted_list_item', bulleted_list_item: { rich_text: [{ plain_text: '支援雙 AI 互驗' }] } },
        ],
        has_more: true,
        next_cursor: 'c2',
      });
    };

    const client = new NotionHttpClient('ntn_token', { fetch, minIntervalMs: 0 });
    const full = await client.readPageText(PAGE_ID);
    expect(full).toBe(
      ['## 需求規格', '- 支援雙 AI 互驗', '- [x] 完成測試', '```ts\nconst ok = true;\n```'].join('\n'),
    );

    const truncated = await client.readPageText(PAGE_ID, 40);
    expect(truncated.startsWith('...(較早內容已略過)...\n')).toBe(true);
    expect(truncated).toContain('const ok = true;');
    expect(truncated.length).toBeLessThanOrEqual(40);
  });

  it('appendPageSummary 把超長內文切成不超過 1900 字元的 paragraph blocks', async () => {
    const bodies: Array<{ children: Array<{ type: string; paragraph?: { rich_text: Array<{ text: { content: string } }> } }> }> = [];
    const fetch: Fetcher = async (_url, init) => {
      bodies.push(JSON.parse(init.body ?? '{}'));
      return jsonResponse({ results: [] });
    };

    const longText = `${'A'.repeat(1800)}\n${'B'.repeat(1800)}`;
    const client = new NotionHttpClient('ntn_token', { fetch, minIntervalMs: 0 });
    await client.appendPageSummary(PAGE_ID, 'Round 1 · agy', longText);

    expect(bodies).toHaveLength(1);
    const children = bodies[0].children;
    expect(children[0].type).toBe('heading_3');
    expect(children.length).toBe(3);
    for (const block of children.slice(1)) {
      const content = block.paragraph?.rich_text[0].text.content ?? '';
      expect(content.length).toBeLessThanOrEqual(1900);
    }
  });

  it('遵守最小請求間隔並依 Retry-After 自動重試 HTTP 429', async () => {
    let clock = 1000;
    const sleeps: number[] = [];
    let attempt = 0;
    const fetch: Fetcher = async () => {
      attempt += 1;
      if (attempt === 1) return jsonResponse({ name: 'Bot' });
      if (attempt === 2) return jsonResponse({ message: 'rate limited' }, 429, { 'Retry-After': '2' });
      return jsonResponse({ title: [{ plain_text: 'DB' }], properties: {} });
    };

    const client = new NotionHttpClient('ntn_token', {
      fetch,
      minIntervalMs: 350,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    const result = await client.testConnection({ databaseId: PAGE_ID });
    expect(result.ok).toBe(true);
    // 第一次與第二次間隔 350ms，遇到 429 睡 2000ms（之後間隔已大於 350ms 不必再睡）。
    expect(sleeps).toEqual([350, 2000]);
  });

  it('支援 getDatabaseSchema、queryDatabaseTasks、createDatabasePage 與 updatePageProperties', async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetch: Fetcher = async (url, init) => {
      requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      if (url.endsWith(`/databases/${PAGE_UUID}`)) {
        return jsonResponse({
          properties: {
            Name: { type: 'title' },
            Status: { type: 'select' },
            Workflow: { type: 'select' },
          },
        });
      }
      if (url.endsWith(`/databases/${PAGE_UUID}/query`)) {
        return jsonResponse({
          results: [
            {
              id: PAGE_UUID,
              url: 'https://notion.so/task-1',
              properties: {
                Name: { type: 'title', title: [{ plain_text: '修補 bug' }] },
                Status: { type: 'select', select: { name: 'Ready' } },
              },
            },
          ],
        });
      }
      if (url.endsWith('/pages') && init.method === 'POST') {
        return jsonResponse({
          id: PAGE_UUID,
          properties: {
            Name: { type: 'title', title: [{ plain_text: '新建任務' }] },
            Status: { type: 'select', select: { name: 'Running' } },
          },
        });
      }
      if (url.endsWith(`/pages/${PAGE_UUID}`) && init.method === 'PATCH') {
        return jsonResponse({
          id: PAGE_UUID,
          properties: {
            Name: { type: 'title', title: [{ plain_text: '新建任務' }] },
            Status: { type: 'select', select: { name: 'Done' } },
          },
        });
      }
      return jsonResponse({}, 404);
    };

    const client = new NotionHttpClient('ntn_token', { fetch, minIntervalMs: 0 });
    const schema = await client.getDatabaseSchema(PAGE_ID);
    expect(schema.titlePropertyName).toBe('Name');
    expect(schema.workflowPropertyType).toBe('select');
    expect(schema.properties.has('Status')).toBe(true);

    const tasks = await client.queryDatabaseTasks(PAGE_ID, { statuses: ['Ready', 'Needs Human'] });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe('修補 bug');
    expect((requests[1].body as { filter?: unknown }).filter).toEqual({
      or: [
        { property: 'Status', select: { equals: 'Ready' } },
        { property: 'Status', select: { equals: 'Needs Human' } },
      ],
    });

    const created = await client.createDatabasePage(PAGE_ID, { Status: { select: { name: 'Running' } } });
    expect(created.status).toBe('Running');

    const updated = await client.updatePageProperties(PAGE_ID, { Status: { select: { name: 'Done' } } });
    expect(updated?.status).toBe('Done');
  });
});

describe('chunkText', () => {
  it('短文字原樣回傳，長文字優先在換行處切段', () => {
    expect(chunkText('hello', 10)).toEqual(['hello']);
    expect(chunkText('123456\n789012', 10)).toEqual(['123456\n', '789012']);
  });
});
