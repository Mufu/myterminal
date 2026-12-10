import { describe, it, expect } from 'vitest';
import {
  defaultIntegrationSettings,
  parseNotionId,
  validateIntegrationSettings,
} from '../src/shared/integrations';
import type { SaveIntegrationSettingsRequest } from '../src/shared/integrations';

const VALID_HEX = '0123456789abcdef0123456789abcdef';
const VALID_UUID = '01234567-89ab-cdef-0123-456789abcdef';

function baseRequest(): SaveIntegrationSettingsRequest {
  const defaults = defaultIntegrationSettings('MY-PC');
  return {
    localBridge: { ...defaults.localBridge },
    notionHub: { ...defaults.notionHub },
    notionAgentContext: { ...defaults.notionAgentContext },
  };
}

describe('parseNotionId', () => {
  it('解析 32 碼純十六進位與帶連字號的 UUID 並轉成小寫 UUID', () => {
    expect(parseNotionId(VALID_HEX.toUpperCase())).toBe(VALID_UUID);
    expect(parseNotionId(`  ${VALID_UUID.toUpperCase()}  `)).toBe(VALID_UUID);
  });

  it('從 Notion Page / Database 網址抽取 ID', () => {
    expect(
      parseNotionId(`https://www.notion.so/myteam/Project-Tasks-${VALID_HEX}?v=abcdef012345`),
    ).toBe(VALID_UUID);
    expect(parseNotionId(`https://notion.so/${VALID_UUID}#section`)).toBe(VALID_UUID);
    expect(parseNotionId(`Spec-Title-${VALID_HEX}`)).toBe(VALID_UUID);
  });

  it('空值或非法字串回傳 undefined', () => {
    expect(parseNotionId(undefined)).toBeUndefined();
    expect(parseNotionId('')).toBeUndefined();
    expect(parseNotionId('not-a-notion-id')).toBeUndefined();
    expect(parseNotionId('0123456789abcdef')).toBeUndefined();
  });
});

describe('validateIntegrationSettings', () => {
  it('三個開關都關閉時不要求 Token 或 Database ID', () => {
    expect(validateIntegrationSettings(baseRequest(), false)).toEqual([]);
  });

  it('開啟看板同步時檢查 Token、Database ID 與輪詢間隔', () => {
    const req = baseRequest();
    req.notionHub.enabled = true;
    req.notionHub.databaseId = 'bad';
    req.notionHub.pollIntervalSec = 2;

    const errors = validateIntegrationSettings(req, false);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('Token');
    expect(errors[1]).toContain('Database ID');
    expect(errors[2]).toContain('5');
  });

  it('已有儲存 Token 且提供有效 Database 網址時通過驗證', () => {
    const req = baseRequest();
    req.notionHub.enabled = true;
    req.notionHub.databaseId = `https://www.notion.so/workspace/Board-${VALID_HEX}`;
    expect(validateIntegrationSettings(req, true)).toEqual([]);
  });

  it('勾選清除 Token 時即使原本有存也不允許開著 Notion 功能', () => {
    const req = baseRequest();
    req.clearNotionToken = true;
    req.notionAgentContext.enabled = true;
    expect(validateIntegrationSettings(req, true)).toEqual([
      '啟用 AI 共享 Notion 上下文前請先設定 Notion Token',
    ]);
  });

  it('只開啟 AI 共享上下文且填入新 Token 時不要求 Database ID', () => {
    const req = baseRequest();
    req.notionToken = 'ntn_secret_123';
    req.notionAgentContext.enabled = true;
    req.notionAgentContext.mode = 'mcp-env';
    expect(validateIntegrationSettings(req, false)).toEqual([]);
  });
});
