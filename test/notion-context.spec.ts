import { describe, it, expect, vi } from 'vitest';
import { MemorySaver } from '@langchain/langgraph';
import type { Cipher } from '../src/main/cli-auth-store';
import { CliAuthStore } from '../src/main/cli-auth-store';
import { cliSecrets, notionMcpEnv } from '../src/main/cli-secrets';
import { IntegrationStore } from '../src/main/integration-store';
import type { INotionClient } from '../src/main/notion/notion-client';
import { createNotionContextProvider } from '../src/main/notion/notion-context';
import { compile } from '../src/main/workflow/graph-compiler';
import { defaultIntegrationSettings } from '../src/shared/integrations';
import type { WorkflowDefinition } from '../src/shared/workflow';
import { FakeSessions, ManualTimers, ScriptedRunner, agentResult } from './fakes/fake-workflow';

const PAGE_ID = '0123456789abcdef0123456789abcdef';
const PAGE_UUID = '01234567-89ab-cdef-0123-456789abcdef';

const fakeCipher: Cipher = {
  encrypt: (plain) => `enc:${plain}`,
  decrypt: (secret) => secret.slice(4),
};

function makeIntegrationStore(opts: {
  enabled?: boolean;
  mode?: 'app-managed' | 'mcp-env';
  appendNodeSummary?: boolean;
  token?: string;
} = {}) {
  let raw: string | null = null;
  const store = new IntegrationStore(
    () => raw,
    (content) => {
      raw = content;
    },
    fakeCipher,
  );
  const d = defaultIntegrationSettings();
  store.save({
    notionToken: opts.token,
    localBridge: d.localBridge,
    notionHub: d.notionHub,
    notionAgentContext: {
      enabled: opts.enabled ?? false,
      mode: opts.mode ?? 'app-managed',
      appendNodeSummary: opts.appendNodeSummary ?? true,
    },
  });
  return store;
}

describe('createNotionContextProvider + GraphCompiler', () => {
  const def: WorkflowDefinition = {
    version: 1,
    id: 'notion-demo',
    name: 'Notion 互驗測試',
    params: [
      { name: 'task', label: '任務', kind: 'multiline', required: true },
      { name: 'cwd', label: '工作目錄', kind: 'directory', required: true },
      { name: 'notionPage', label: 'Notion 頁面', kind: 'text', required: false },
    ],
    nodes: [
      { id: 'start', type: 'start', label: '開始', position: { x: 0, y: 0 } },
      {
        id: 'coder',
        type: 'agent',
        label: '實作',
        position: { x: 180, y: 0 },
        config: {
          kind: 'agy',
          prompt: '需求：{{params.task}}\n共享白板：{{notion.context}}',
          cwd: '{{params.cwd}}',
          permission: 'edit',
        },
      },
      { id: 'end', type: 'end', label: '結束', position: { x: 360, y: 0 } },
    ],
    edges: [
      { from: 'start', to: 'coder' },
      { from: 'coder', to: 'end', port: 'ok' },
    ],
  };

  it('開關 3 開啟且提供 Notion Page 時，會讀取上下文並附加節點輸出摘要', async () => {
    const store = makeIntegrationStore({ enabled: true, token: 'ntn_ok' });
    const appended: Array<{ pageId: string; heading: string; body: string }> = [];
    const fakeClient: INotionClient = {
      testConnection: async () => ({ ok: true }),
      readPageText: async (pageId) => `來自 ${pageId} 的規格書`,
      appendPageSummary: async (pageId, heading, body) => {
        appended.push({ pageId, heading, body });
      },
    };
    const runner = new ScriptedRunner(() => agentResult({ text: '已實作完成並通過測試' }));
    const compiled = await compile(def, {
      runnerFactory: () => runner,
      sessions: new FakeSessions(),
      checkpointer: new MemorySaver(),
      budget: {},
      params: {
        task: '實作登入頁',
        cwd: 'D:/work',
        notionPage: `https://www.notion.so/team/Spec-${PAGE_ID}`,
      },
      timers: new ManualTimers(),
      notion: createNotionContextProvider(store, () => fakeClient),
    });

    await compiled.app.invoke({}, { configurable: { thread_id: 't1' }, recursionLimit: 20 });

    expect(runner.tasks[0].prompt).toContain(`來自 ${PAGE_UUID} 的規格書`);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toEqual({
      pageId: PAGE_UUID,
      heading: '[Notion 互驗測試] agy · 實作（✔ 完成 · 第 1 輪）',
      body: '已實作完成並通過測試',
    });
  });

  it('開關 3 關閉或未填 Page 時完全不呼叫 Notion API', async () => {
    const store = makeIntegrationStore({ enabled: false, token: 'ntn_ok' });
    const readSpy = vi.fn(async () => 'should not read');
    const appendSpy = vi.fn(async () => {});
    const fakeClient: INotionClient = {
      testConnection: async () => ({ ok: true }),
      readPageText: readSpy,
      appendPageSummary: appendSpy,
    };
    const runner = new ScriptedRunner(() => agentResult({ text: 'done' }));
    const compiled = await compile(def, {
      runnerFactory: () => runner,
      sessions: new FakeSessions(),
      checkpointer: new MemorySaver(),
      budget: {},
      params: { task: '離線任務', cwd: 'D:/work', notionPage: PAGE_ID },
      timers: new ManualTimers(),
      notion: createNotionContextProvider(store, () => fakeClient),
    });

    await compiled.app.invoke({}, { configurable: { thread_id: 't2' }, recursionLimit: 20 });

    expect(readSpy).not.toHaveBeenCalled();
    expect(appendSpy).not.toHaveBeenCalled();
    expect(runner.tasks[0].prompt).toBe('需求：離線任務\n共享白板：');
  });

  it('Notion 網路失敗時優雅降級，不中斷工作流執行', async () => {
    const store = makeIntegrationStore({ enabled: true, token: 'ntn_ok' });
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakeClient: INotionClient = {
      testConnection: async () => ({ ok: false }),
      readPageText: async () => {
        throw new Error('network down');
      },
      appendPageSummary: async () => {
        throw new Error('network down');
      },
    };
    const runner = new ScriptedRunner(() => agentResult({ text: 'ok' }));
    const compiled = await compile(def, {
      runnerFactory: () => runner,
      sessions: new FakeSessions(),
      checkpointer: new MemorySaver(),
      budget: {},
      params: { task: '任務', cwd: 'D:/work', notionPage: PAGE_ID },
      timers: new ManualTimers(),
      notion: createNotionContextProvider(store, () => fakeClient),
    });

    const result = await compiled.app.invoke({}, { configurable: { thread_id: 't3' }, recursionLimit: 20 });
    consoleSpy.mockRestore();

    expect(result.outputs.coder.ok).toBe(true);
    expect(runner.tasks[0].prompt).toBe('需求：任務\n共享白板：');
  });
});

describe('notionMcpEnv + cliSecrets', () => {
  it('只在開關 3 且 mode=mcp-env 時注入 NOTION_TOKEN，並於 WSL 合併 WSLENV', () => {
    let cliRaw: string | null = null;
    const cliStore = new CliAuthStore(
      () => cliRaw,
      (c) => {
        cliRaw = c;
      },
      fakeCipher,
    );
    cliStore.set('agy', { mode: 'apiKey', apiKey: 'gemini-key' });

    const offStore = makeIntegrationStore({ enabled: true, mode: 'app-managed', token: 'ntn_mcp' });
    const offSecrets = cliSecrets(cliStore, notionMcpEnv(offStore));
    expect(offSecrets('agy', 'powershell').env).toEqual({ GEMINI_API_KEY: 'gemini-key' });

    const onStore = makeIntegrationStore({ enabled: true, mode: 'mcp-env', token: 'ntn_mcp' });
    const onSecrets = cliSecrets(cliStore, notionMcpEnv(onStore));
    expect(onSecrets('claude', 'powershell').env).toEqual({ NOTION_TOKEN: 'ntn_mcp' });
    expect(onSecrets('agy', 'wsl').env).toEqual({
      GEMINI_API_KEY: 'gemini-key',
      NOTION_TOKEN: 'ntn_mcp',
      WSLENV: 'GEMINI_API_KEY/u:NOTION_TOKEN/u',
    });
  });
});
