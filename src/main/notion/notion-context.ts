import type { AgentKind } from '../../shared/agent';
import { parseNotionId } from '../../shared/integrations';
import type { IntegrationStore } from '../integration-store';
import type { INotionClient } from './notion-client';
import { NotionHttpClient } from './notion-client';

export interface NotionNodeSummaryEntry {
  workflowName: string;
  nodeLabel: string;
  kind: AgentKind;
  attempts: number;
  ok: boolean;
  text: string;
}

/**
 * GraphCompiler 用的 Notion 上下文縫線。
 * 測試注入假物件或空實作，不需網路。
 */
export interface INotionContextProvider {
  readContext(params: Record<string, string>): Promise<string>;
  appendNodeOutput(params: Record<string, string>, entry: NotionNodeSummaryEntry): Promise<void>;
}

/** 從工作流啟動參數抽取 Notion Page ID（支援 notionPage 或 notionPageId）。 */
export function extractNotionPageParam(params: Record<string, string>): string | undefined {
  return parseNotionId(params.notionPage ?? params.notionPageId);
}

/**
 * 正式環境的 Notion 上下文提供者：
 * - 開關 3 關閉、沒有 Token、或啟動參數沒填有效的 Notion Page 時直接略過（完全離線）。
 * - 網路失敗或限流時吞掉例外並降級，絕不阻斷本機工作流執行。
 */
export function createNotionContextProvider(
  store: IntegrationStore,
  clientFactory: (token: string) => INotionClient = (token) => new NotionHttpClient(token),
): INotionContextProvider {
  let cachedToken: string | undefined;
  let cachedClient: INotionClient | undefined;

  const clientFor = (): INotionClient | undefined => {
    const settings = store.get();
    if (!settings.notionAgentContext.enabled) return undefined;
    const token = store.notionToken();
    if (!token) return undefined;
    if (cachedClient && cachedToken === token) return cachedClient;
    cachedToken = token;
    cachedClient = clientFactory(token);
    return cachedClient;
  };

  return {
    async readContext(params): Promise<string> {
      const pageId = extractNotionPageParam(params);
      if (!pageId) return '';
      const client = clientFor();
      if (!client) return '';
      try {
        return await client.readPageText(pageId);
      } catch (error) {
        console.error('[notion] 讀取頁面上下文失敗，已降級為空字串', error);
        return '';
      }
    },

    async appendNodeOutput(params, entry): Promise<void> {
      const pageId = extractNotionPageParam(params);
      if (!pageId) return;
      const settings = store.get();
      if (!settings.notionAgentContext.enabled || !settings.notionAgentContext.appendNodeSummary) {
        return;
      }
      const client = clientFor();
      if (!client) return;
      const status = entry.ok ? '✔ 完成' : '✘ 失敗';
      const heading = `[${entry.workflowName}] ${entry.kind} · ${entry.nodeLabel}（${status} · 第 ${entry.attempts} 輪）`;
      try {
        await client.appendPageSummary(pageId, heading, entry.text);
      } catch (error) {
        console.error('[notion] 附加節點摘要失敗，已略過', error);
      }
    },
  };
}
