import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { expectAlive, freshUserData, launchApp, root } from './helpers';

/** 這一份 spec 的重點就是「關掉再開還在」，所以 userData 只清一次。*/
const userData = freshUserData('cli-settings');

const FAKE_KEY = 'sk-e2e-fake-key-0000';

const shot = (window: Page, name: string) =>
  window.screenshot({ path: join(root, 'test-results', `cli-settings-${name}.png`) });

async function open(): Promise<{ app: ElectronApplication; window: Page; dialogs: string[] }> {
  const { app, window } = await launchApp(userData);
  const dialogs: string[] = [];
  window.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  return { app, window, dialogs };
}

/** 點頁尾那一行 (⚙ 也在裡面) 就打開「CLI 設定」。*/
async function openSettings(window: Page): Promise<void> {
  await window.click('#btn-cli-settings');
  await expect(window.locator('#cli-settings')).toBeVisible();
}

test('CLI 設定：存了 API 金鑰之後晶片換字，重開還在，清除之後回到原本的登入狀態', async () => {
  test.setTimeout(150_000);

  // 1. 存一把假金鑰
  const first = await open();
  await openSettings(first.window);
  // 還沒存過的時候提示字是「貼上 API 金鑰」。
  await expect(first.window.locator('#cli-claude-key')).toHaveAttribute(
    'placeholder',
    '貼上 API 金鑰',
  );
  // 等探測跑完 (訂閱或未登入都行) 才拿得到「清除金鑰之後應該回到的那個字」；
  // 那個字一定不是「API 金鑰」。
  await expect(first.window.locator('#cli-claude')).not.toContainText('偵測中', { timeout: 20_000 });
  await expect(first.window.locator('#cli-claude')).not.toContainText('API 金鑰');
  const before = (await first.window.locator('#cli-claude').textContent()) ?? '';

  await first.window.check('#cli-claude-mode-apiKey');
  await first.window.fill('#cli-claude-key', FAKE_KEY);
  await first.window.click('#cli-claude-save');

  await expect(first.window.locator('#cli-errors')).toHaveText('');
  await expect(first.window.locator('#cli-claude')).toHaveText('Claude · API 金鑰');
  await expect(first.window.locator('#cli-claude-status')).toHaveText('金鑰已儲存');
  // 存完之後那一格回到空的，只剩提示字 —— 金鑰不會被畫回畫面上。
  await expect(first.window.locator('#cli-claude-key')).toHaveValue('');
  await expect(first.window.locator('#cli-claude-key')).toHaveAttribute('placeholder', '已儲存');

  await shot(first.window, 'saved');
  await expectAlive(first.app, first.window);
  expect(first.dialogs).toEqual([]);
  await first.app.close();

  // 2. 重開：設定還在，金鑰格顯示「已儲存」
  const second = await open();
  await expect(second.window.locator('#cli-claude')).toHaveText('Claude · API 金鑰', { timeout: 20_000 });
  await openSettings(second.window);
  await expect(second.window.locator('#cli-claude-mode-apiKey')).toBeChecked();
  await expect(second.window.locator('#cli-claude-key')).toHaveAttribute('placeholder', '已儲存');

  // 3. 清除金鑰：回到 CLI 自己的登入狀態
  await second.window.click('#cli-claude-clear');
  await expect(second.window.locator('#cli-claude-key')).toHaveAttribute(
    'placeholder',
    '貼上 API 金鑰',
  );
  await expect(second.window.locator('#cli-claude')).toHaveText(before);

  await shot(second.window, 'cleared');
  await expectAlive(second.app, second.window);
  expect(second.dialogs).toEqual([]);
  await second.app.close();
});

test('OpenCode 提供免費模型與自訂供應商，Muse 使用 PowerShell', async () => {
  const { app, window, dialogs } = await open();

  // 「重新偵測」就在頁尾那一行裡面，但它不可以順便把「CLI 設定」打開。
  await expect(window.locator('#cli-claude')).not.toContainText('偵測中', { timeout: 20_000 });
  await window.click('#btn-cli-refresh');
  await expect(window.locator('#cli-settings')).toBeHidden();
  // 重探完晶片上又是探測結果，不會停在「偵測中…」。
  await expect(window.locator('#cli-claude')).not.toContainText('偵測中', { timeout: 20_000 });

  await openSettings(window);

  // OpenCode：沒有登入的單選鈕，也沒有「登入」按鈕。
  await expect(window.locator('#cli-settings .cli-row:visible')).toHaveCount(1);
  await window.selectOption('#cli-provider-picker', 'opencode');
  await expect(window.locator('#cli-opencode-provider')).toHaveValue('opencode');
  await expect(window.locator('#cli-opencode-mode-login')).toHaveCount(0);
  await expect(window.locator('#cli-opencode-login')).toHaveCount(0);
  // 另外四支有。
  for (const id of ['claude', 'codex', 'agy', 'muse']) {
    await expect(window.locator(`#cli-${id}-mode-login`)).toHaveCount(1);
    await expect(window.locator(`#cli-${id}-login`)).toHaveCount(1);
  }

  // 沒填金鑰就存：錯誤留在對話框裡，不會默默失敗。
  await window.selectOption('#cli-opencode-provider', 'anthropic');
  await expect(window.locator('#cli-opencode-model')).toBeVisible();
  await window.click('#cli-opencode-save');
  await expect(window.locator('#cli-errors')).toHaveText('請輸入 API 金鑰');

  // 免費模型使用預設型號，金鑰和型號欄位都收起來。
  await window.selectOption('#cli-opencode-provider', 'opencode');
  await expect(window.locator('#cli-opencode-key-row')).toBeHidden();
  await expect(window.locator('#cli-opencode-model')).toBeHidden();
  await window.click('#cli-opencode-save');
  await expect(window.locator('#cli-errors')).toHaveText('');

  await shot(window, 'opencode');
  await window.click('#cli-close');
  await expect(window.locator('#cli-settings')).toBeHidden();

  // Muse 使用 PowerShell，只需確認啟動指令。
  await window.click('#btn-new');
  await window.selectOption('#f-type', 'muse');
  await expect(window.locator('#f-base-shell')).toHaveCount(0);
  await expect(window.locator('#f-startup')).toHaveValue('muse');
  await window.click('#f-cancel');

  await expect(window.locator('.session-item')).toHaveCount(0);
  await expectAlive(app, window);
  expect(dialogs).toEqual([]);
  await app.close();
});

test('快速開啟未登入的 Codex，登入後在原格接續', async () => {
  test.setTimeout(90_000);
  const isolated = freshUserData('cli-quick-login');
  writeFileSync(join(isolated, 'codex.cmd'), [
    '@echo off',
    'if "%~2"=="status" (',
    '  if exist "%~dp0signed-in" (',
    '    echo Logged in using ChatGPT',
    '    exit /b 0',
    '  )',
    '  echo Not logged in',
    '  exit /b 1',
    ')',
    'if "%~1"=="login" (',
    '  echo completed>"%~dp0signed-in"',
    '  exit /b 0',
    ')',
    'echo CODEX_INTERACTIVE_OK',
  ].join('\r\n'));
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'Path';
  const { app, window } = await launchApp(isolated, {
    [pathKey]: `${isolated};${process.env[pathKey] ?? ''}`,
  });
  try {
    await expect(window.locator('#cli-codex')).toHaveText('Codex · 未登入', { timeout: 20_000 });
    await window.click('#btn-first-pane');
    await window.click('#quick-launch [data-launch="codex"]');
    await expect(window.locator('#cli-provider-picker')).toHaveValue('codex');
    await expect(window.locator('#cli-open-terminal')).toBeDisabled();
    await window.click('#cli-codex-login');
    await expect(window.locator('#cli-settings')).toBeHidden();
    await expect(window.locator('#continue-cli-launch')).toBeEnabled({ timeout: 25_000 });
    await window.click('#continue-cli-launch');
    const active = window.locator('.terminal-pane.active:not([hidden])');
    await expect(active.locator('.xterm-rows')).toContainText('CODEX_INTERACTIVE_OK', { timeout: 25_000 });
    await expect(window.locator('.terminal-pane:not([hidden])')).toHaveCount(1);

    await window.click('#btn-quick-launch');
    await window.click('#quick-launch [data-launch="codex"]');
    await expect(window.locator('#cli-settings')).toBeHidden();
    await expect(window.locator('.terminal-pane:not([hidden])')).toHaveCount(2);
  } finally {
    await app.close();
  }
});
