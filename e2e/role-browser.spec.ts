import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IPC } from '../src/shared/ipc';
import { freshUserData, launchApp } from './helpers';

test('角色提示頁可搜尋、複製和重新掃描，並保留畫布的草稿', async () => {
  const userData = freshUserData('role-browser');
  const rolesDir = join(userData, 'roles', 'engineering');
  mkdirSync(rolesDir, { recursive: true });
  const rolePath = join(rolesDir, 'demo.md');
  const prompt = '# Demo Role\n\n請按順序執行任務。\n\n- 步驟一\n- 步驟二';
  const saveRole = (text: string): void => {
    writeFileSync(rolePath, `---\nname: Demo Role\ndescription: Sample workflow role\n---\n${text}\n`, 'utf8');
  };
  saveRole(prompt);

  const { app, window } = await launchApp(userData, undefined, 'workflow');
  try {
    await app.evaluate(({ ipcMain }, { write, read }) => {
      let text = '';
      ipcMain.removeHandler(write);
      ipcMain.removeHandler(read);
      ipcMain.handle(write, (_event, value: string) => { text = value; });
      ipcMain.handle(read, () => text);
    }, { write: IPC.writeClipboardText, read: IPC.readClipboardText });

    const browser = window.getByRole('region', { name: '角色提示' });
    const search = browser.getByRole('searchbox', { name: '搜尋角色' });
    const preview = browser.locator('#role-browser-prompt');
    const editorName = window.getByRole('textbox', { name: '工作流名稱' });
    await editorName.fill('保留這份草稿');
    await window.getByRole('button', { name: '角色提示', exact: true }).click();
    await expect(search).toBeFocused();
    await expect(browser.locator('#role-browser-count')).toHaveText('6 個角色');
    await expect(browser.getByRole('heading', { name: '產品經理' })).toBeVisible();

    await search.fill('engineering/demo');
    await expect(browser.getByRole('button', { name: 'Demo Role' })).toHaveAttribute('aria-pressed', 'true');
    await expect(preview).toHaveText(prompt);
    await browser.getByRole('button', { name: '複製 Prompt' }).click();
    await expect(browser.locator('#role-browser-status')).toHaveText('已複製 Prompt');
    expect(await window.evaluate(() => globalThis.window.myterminal.readClipboardText())).toBe(prompt);

    saveRole('更新後的角色提示');
    await browser.getByRole('button', { name: '重新掃描' }).click();
    await expect(preview).toHaveText('更新後的角色提示');
    await expect(search).toHaveValue('engineering/demo');
    await search.fill('no-such-role');
    await expect(browser.getByText('沒有符合的角色')).toBeVisible();
    await expect(preview).toBeHidden();

    await window.getByRole('button', { name: '回工作流' }).click();
    await expect(editorName).toHaveValue('保留這份草稿');
    await expect(browser).toBeHidden();
  } finally {
    await app.close();
  }
});
