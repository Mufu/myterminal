import { expect, test } from '@playwright/test';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { activeRows, freshUserData, launchApp } from './helpers';

test('雙擊節點修改設定，Agent 在開始根目錄的子資料夾開終端', async () => {
  test.setTimeout(90_000);
  const userData = freshUserData('workflow-node-settings');
  const child = join(userData, 'project', 'tests');
  mkdirSync(child, { recursive: true });
  const project = realpathSync.native(join(userData, 'project'));
  const { app, window } = await launchApp(userData, { MYTERMINAL_LOG_DIR: join(userData, 'logs') }, 'workflow');
  const settings = window.locator('#node-settings');
  const node = (id: string) => window.locator(`.wf-node[data-id="${id}"] .wf-node-head`);
  try {
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1600, height: 980 });
    });
    await node('start').dblclick();
    await expect(settings).toBeVisible();
    await expect(settings.locator('#props-root-dir')).toHaveValue('{{params.cwd}}');
    await settings.locator('#props-root-dir').fill(project);
    await settings.locator('#node-settings-done').click();
    await expect(settings).toBeHidden();

    await window.click('#btn-add-agent');
    await node('agent-1').dblclick();
    await expect(settings.locator('#props-kind')).toHaveValue('claude');
    await settings.locator('#props-cwd').fill('tests');
    await settings.locator('#props-prompt').fill('執行測試');
    await settings.locator('#node-settings-done').click();

    await window.click('#btn-add-condition');
    await node('condition-1').dblclick();
    await expect(settings.locator('#props-rule')).toBeVisible();
    await settings.locator('#props-source').selectOption('agent-1');
    await settings.locator('#node-settings-done').click();

    await window.click('#btn-add-approval');
    await node('approval-1').dblclick();
    await expect(settings.locator('#props-question')).toBeVisible();
    await settings.locator('#props-question').fill('要繼續嗎？');
    await settings.locator('#node-settings-done').click();

    await node('agent-1').dblclick();
    await expect(settings.locator('#props-cwd')).toHaveValue('tests');
    await settings.locator('#props-open-shell').click();
    await expect(settings).toBeHidden();
    await expect(activeRows(window)).toContainText(realpathSync.native(child), { timeout: 25_000 });
  } finally {
    await app.close();
  }
});
