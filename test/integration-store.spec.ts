import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import type { Cipher } from '../src/main/cli-auth-store';
import { IntegrationStore, integrationSettingsPath } from '../src/main/integration-store';
import { defaultIntegrationSettings } from '../src/shared/integrations';

const fakeCipher: Cipher = {
  encrypt: (plain) => `enc:${plain}`,
  decrypt: (secret) => {
    if (!secret.startsWith('enc:')) throw new Error('corrupt');
    return secret.slice(4);
  },
};

function makeStore(initial: string | null = null, cipher: Cipher = fakeCipher) {
  let raw = initial;
  const store = new IntegrationStore(
    () => raw,
    (content) => {
      raw = content;
    },
    cipher,
    'DEV-HOST',
  );
  return { store, readRaw: () => raw };
}

describe('IntegrationStore', () => {
  it('檔案不存在或壞掉時回傳全部關閉的預設設定', () => {
    expect(makeStore(null).store.get()).toEqual(defaultIntegrationSettings('DEV-HOST'));
    expect(makeStore('{broken json').store.get()).toEqual(defaultIntegrationSettings('DEV-HOST'));
  });

  it('Token 經 Cipher 加密落盤，不留明文，且 get() 只回 hasNotionToken', () => {
    const { store, readRaw } = makeStore();
    const defaults = defaultIntegrationSettings('DEV-HOST');
    const saved = store.save({
      notionToken: 'ntn_live_secret',
      localBridge: defaults.localBridge,
      notionHub: {
        ...defaults.notionHub,
        databaseId: 'https://www.notion.so/team/Board-0123456789abcdef0123456789abcdef',
      },
      notionAgentContext: {
        ...defaults.notionAgentContext,
        enabled: true,
        mode: 'mcp-env',
      },
    });

    expect(saved.hasNotionToken).toBe(true);
    expect(saved.notionHub.databaseId).toBe('01234567-89ab-cdef-0123-456789abcdef');
    expect(saved.notionAgentContext).toEqual({
      enabled: true,
      mode: 'mcp-env',
      appendNodeSummary: true,
    });
    expect(readRaw()).toContain('enc:ntn_live_secret');
    expect(readRaw()).not.toContain('"notionToken"');
    expect(store.notionToken()).toBe('ntn_live_secret');
  });

  it('再次儲存若未填新 Token 會沿用舊的，勾選 clearNotionToken 才會清掉', () => {
    const { store } = makeStore();
    const defaults = defaultIntegrationSettings('DEV-HOST');
    store.save({
      notionToken: 'ntn_keep_me',
      localBridge: defaults.localBridge,
      notionHub: defaults.notionHub,
      notionAgentContext: defaults.notionAgentContext,
    });

    const kept = store.save({
      localBridge: { enabled: true, preferTerminalForHandoff: false },
      notionHub: defaults.notionHub,
      notionAgentContext: defaults.notionAgentContext,
    });
    expect(kept.hasNotionToken).toBe(true);
    expect(store.notionToken()).toBe('ntn_keep_me');

    const cleared = store.save({
      clearNotionToken: true,
      localBridge: kept.localBridge,
      notionHub: defaults.notionHub,
      notionAgentContext: defaults.notionAgentContext,
    });
    expect(cleared.hasNotionToken).toBe(false);
    expect(store.notionToken()).toBeUndefined();
  });

  it('解密失敗時回傳 undefined 而不丟例外', () => {
    const brokenCipher: Cipher = {
      encrypt: (p) => p,
      decrypt: () => {
        throw new Error('DPAPI mismatch');
      },
    };
    const { store } = makeStore(JSON.stringify({ version: 1, encryptedNotionToken: 'other-pc' }), brokenCipher);
    expect(store.get().hasNotionToken).toBe(true);
    expect(store.notionToken()).toBeUndefined();
  });
});

describe('integrationSettingsPath', () => {
  it('正式環境共用 myterminal/shared/integrations.json，E2E 覆寫時隔離在 userData 內', () => {
    expect(integrationSettingsPath('C:/AppData', 'C:/AppData/myterminal-workflow', '')).toBe(
      join('C:/AppData', 'myterminal', 'shared', 'integrations.json'),
    );
    expect(integrationSettingsPath('C:/AppData', 'D:/tmp/e2e-data', 'D:/tmp/e2e-data')).toBe(
      join('D:/tmp/e2e-data', 'integrations.json'),
    );
  });
});
