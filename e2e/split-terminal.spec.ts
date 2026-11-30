import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { join } from 'node:path';
import { activeRows, freshUserData, launchApp, root, runInTerminal } from './helpers';

const userData = freshUserData('split-terminal');
let currentWindow: Page | undefined;

const shot = (window: Page, name = 'split-four-panes.png') =>
  window.screenshot({ path: join(root, 'test-results', name) });

async function open(): Promise<{ app: ElectronApplication; window: Page; dialogs: string[] }> {
  const { app, window } = await launchApp(userData);
  currentWindow = window;
  const dialogs: string[] = [];
  window.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  return { app, window, dialogs };
}

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus && currentWindow) {
    await shot(currentWindow, 'split-four-panes-failure.png').catch(() => undefined);
  }
});

async function newPowerShell(window: Page): Promise<void> {
  const before = await window.locator('.session-item').count();
  await window.click('#btn-new');
  await window.selectOption('#f-type', 'powershell');
  await window.click('#f-ok');
  await expect(window.locator('.session-item')).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(window.locator('.terminal-pane.active .terminal-pane-title')).toHaveText(`PowerShell ${before + 1}`);
  await expect(activeRows(window)).toContainText('PS ', { timeout: 30_000 });
}

const session = (window: Page, name: string) =>
  window.locator('.session-item').filter({ hasText: name });

const pane = (window: Page, name: string) =>
  window.locator('.terminal-pane').filter({
    has: window.locator('.terminal-pane-title', { hasText: name }),
  });

async function activatePane(window: Page, name: string): Promise<void> {
  await pane(window, name).locator('.terminal-pane-title').click();
  await expect(pane(window, name)).toHaveClass(/active/);
}

const outputLine = (window: Page, marker: string) =>
  window
    .locator('.terminal-pane.active:not([hidden]) .xterm-rows > div')
    .filter({ hasText: new RegExp(`^${marker}\\s*$`) });

test('four panes keep independent input targets, clipboard shortcuts, and layout preferences', async () => {
  test.setTimeout(120_000);
  let { app, window, dialogs } = await open();

  for (let index = 0; index < 4; index += 1) await newPowerShell(window);
  await expect(window.locator('.session-item')).toHaveCount(4);

  for (const name of ['PowerShell 1', 'PowerShell 2', 'PowerShell 3']) {
    await session(window, name).locator('.session-split').click();
  }
  await expect(window.locator('.terminal-pane:not([hidden])')).toHaveCount(4);

  // A fifth session is created while the grid is already full. Its pane must never
  // become an untracked fifth cell; it replaces only the current active slot.
  await window.click('#btn-new');
  await window.selectOption('#f-type', 'powershell');
  await window.click('#f-ok');
  await expect(window.locator('.terminal-pane:not([hidden])')).toHaveCount(4);
  await expect(window.locator('.terminal-pane.active .terminal-pane-title')).toHaveText('PowerShell 5');
  await expect(activeRows(window)).toContainText('PS ', { timeout: 30_000 });
  await expect(window.locator('.session-item')).toHaveCount(5);
  await expect(session(window, 'PowerShell 3').locator('.session-split')).toBeDisabled();

  for (const [name, marker] of [
    ['PowerShell 1', 'PANE_ONE'],
    ['PowerShell 2', 'PANE_TWO'],
    ['PowerShell 4', 'PANE_FOUR'],
    ['PowerShell 5', 'PANE_FIVE'],
  ]) {
    await activatePane(window, name);
    await runInTerminal(window, `Write-Output ${marker}`);
    await expect(activeRows(window)).toContainText(marker, { timeout: 20_000 });
  }

  await activatePane(window, 'PowerShell 1');
  await runInTerminal(window, 'Write-Output "PTY_BEFORE:$($Host.UI.RawUI.WindowSize.Width)x$($Host.UI.RawUI.WindowSize.Height)"');
  await expect(activeRows(window)).toContainText(/PTY_BEFORE:[1-9]\d*x[1-9]\d*/, { timeout: 20_000 });
  const beforeSize = (await activeRows(window).innerText()).match(/PTY_BEFORE:(\d+x\d+)/)?.[1];
  expect(beforeSize).toBeTruthy();

  await window.click('#btn-input');
  await expect(window.locator('#input-target-name')).toHaveText('PowerShell 1');
  await activatePane(window, 'PowerShell 2');
  await expect(window.locator('#input-target-name')).toHaveText('PowerShell 2');

  await runInTerminal(window, 'Write-Output COPY_PANE_MARK');
  const output = window
    .locator('.terminal-pane.active:not([hidden]) .xterm-rows > div')
    .filter({ hasText: /^COPY_PANE_MARK\s*$/ });
  await expect(output).toHaveCount(1);
  await output.click({ clickCount: 3 });
  await app.evaluate(({ clipboard }) => clipboard.writeText('COPY_SENTINEL_KEYBOARD'));
  await window.keyboard.press('Control+Shift+C');
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('COPY_PANE_MARK');

  await app.evaluate(({ clipboard }) => clipboard.writeText('COPY_SENTINEL_MENU'));
  await output.click({ button: 'right' });
  await window.locator('.terminal-pane.active .terminal-context-menu button').first().click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('COPY_PANE_MARK');

  await app.evaluate(({ clipboard }) => clipboard.writeText('COPY_SENTINEL_CTRL_C'));
  await window.keyboard.press('Control+C');
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('COPY_PANE_MARK');

  await app.evaluate(({ clipboard }) => clipboard.writeText('Write-Output PASTE_KEYBOARD_MARK'));
  await window.locator('.terminal-pane.active .xterm-screen').click();
  await window.keyboard.press('Control+V');
  await expect(activeRows(window)).toContainText('Write-Output PASTE_KEYBOARD_MARK');
  await window.keyboard.press('Enter');
  await expect(outputLine(window, 'PASTE_KEYBOARD_MARK')).toHaveCount(1, { timeout: 20_000 });
  await expect(pane(window, 'PowerShell 1').locator('.xterm-rows')).not.toContainText('PASTE_KEYBOARD_MARK');

  await app.evaluate(({ clipboard }) => clipboard.writeText('Write-Output PASTE_SHIFT_MARK'));
  await window.locator('.terminal-pane.active .xterm-screen').click();
  await window.keyboard.press('Shift+Insert');
  await expect(activeRows(window)).toContainText('Write-Output PASTE_SHIFT_MARK');
  await window.keyboard.press('Enter');
  await expect(outputLine(window, 'PASTE_SHIFT_MARK')).toHaveCount(1, { timeout: 20_000 });

  await app.evaluate(({ clipboard }) => clipboard.writeText('Write-Output PASTE_MENU_MARK'));
  await window.locator('.terminal-pane.active .xterm-screen').click({ button: 'right' });
  await window.locator('.terminal-pane.active .terminal-context-menu button').last().click();
  await expect(activeRows(window)).toContainText('Write-Output PASTE_MENU_MARK');
  await window.keyboard.press('Enter');
  await expect(outputLine(window, 'PASTE_MENU_MARK')).toHaveCount(1, { timeout: 20_000 });
  await expect(pane(window, 'PowerShell 1').locator('.xterm-rows')).not.toContainText('PASTE_MENU_MARK');

  await activatePane(window, 'PowerShell 4');
  await runInTerminal(window, 'while ($true) { Write-Output INTERRUPT_TICK; Start-Sleep -Milliseconds 100 }');
  await expect.poll(() => outputLine(window, 'INTERRUPT_TICK').count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await expect.poll(() => activeRows(window).innerText()).not.toMatch(/(?:^|\n)PS .+>\s*$/);
  await window.locator('.terminal-pane.active .xterm-helper-textarea').press('Control+C');
  await expect.poll(() => activeRows(window).innerText(), { timeout: 20_000 }).toMatch(/(?:^|\n)PS .+>\s*$/);
  await runInTerminal(window, 'Write-Output INTERRUPT_OK');
  try {
    await expect(outputLine(window, 'INTERRUPT_OK')).toHaveCount(1, { timeout: 20_000 });
  } catch (error) {
    await shot(window, 'split-four-panes-failure.png');
    throw error;
  }

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1280, height: 800 }));
  const handle = window.locator('#sidebar-resize');
  const box = await handle.boundingBox();
  if (!box) throw new Error('sidebar resize handle is not visible');
  await window.mouse.move(box.x + 3, box.y + 25);
  await window.mouse.down();
  await window.mouse.move(760, box.y + 25);
  await window.mouse.up();
  await expect(window.locator('#app')).toHaveClass(/toolbar-compact/);
  await activatePane(window, 'PowerShell 1');
  await runInTerminal(window, 'Write-Output "PTY_AFTER:$($Host.UI.RawUI.WindowSize.Width)x$($Host.UI.RawUI.WindowSize.Height)"');
  await expect(activeRows(window)).toContainText(/PTY_AFTER:[1-9]\d*x[1-9]\d*/, { timeout: 20_000 });
  const afterSize = (await activeRows(window).innerText()).match(/PTY_AFTER:(\d+x\d+)/)?.[1];
  expect(afterSize).toBeTruthy();
  expect(afterSize).not.toBe(beforeSize);

  const toolbar = window.locator('#toolbar');
  const toolbarBefore = await toolbar.boundingBox();
  const topHandle = window.locator('#toolbar-resize');
  const topBox = await topHandle.boundingBox();
  if (!toolbarBefore || !topBox) throw new Error('toolbar resize handle is not visible');
  await window.mouse.move(topBox.x + 20, topBox.y + 3);
  await window.mouse.down();
  await window.mouse.move(topBox.x + 20, topBox.y + 23);
  await window.mouse.up();
  await expect.poll(async () => (await toolbar.boundingBox())?.height ?? 0).toBeGreaterThan(toolbarBefore.height);
  for (const theme of ['dark', 'light', 'warm']) {
    await window.selectOption('#theme-select', theme);
    await expect(window.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(window.locator('#btn-new')).toBeVisible();
  }
  await expect(window.locator('#btn-new')).toHaveAttribute('aria-label', /.+/);
  await expect(window.locator('#btn-new')).toHaveAttribute('title', /.+/);

  await window.selectOption('#theme-select', 'dark');
  if (await window.locator('#input-target-name').isVisible()) await window.click('#btn-input');
  await window.evaluate(() => {
    document.getElementById('app')?.style.setProperty('--sidebar-size', '240px');
    document.getElementById('app')?.style.setProperty('--toolbar-size', '52px');
  });
  await window.click('#sidebar-toggle');
  await expect(window.locator('#app')).toHaveClass(/sidebar-collapsed/);
  await window.click('#sidebar-toggle');
  await expect(window.locator('#app')).not.toHaveClass(/sidebar-collapsed/);
  await shot(window);
  await window.evaluate(() => {
    const app = document.getElementById('app');
    app?.style.setProperty('--sidebar-size', `${localStorage.getItem('myterminal.sidebarSize') ?? 300}px`);
    app?.style.setProperty('--toolbar-size', `${localStorage.getItem('myterminal.toolbarSize') ?? 52}px`);
  });
  await window.click('#sidebar-toggle');
  await expect(window.locator('#app')).toHaveClass(/sidebar-collapsed/);
  await app.close();

  ({ app, window } = await launchApp(userData));
  currentWindow = window;
  await expect(window.locator('#app')).toHaveClass(/sidebar-collapsed/);
  await expect.poll(async () => (await window.locator('#toolbar').boundingBox())?.height ?? 0).toBeGreaterThan(toolbarBefore.height);
  expect(dialogs).toEqual([]);
  await app.close();
});

test('快速開啟四格、背景工作階段和 10–16 px 字級', async () => {
  test.setTimeout(120_000);
  const isolated = freshUserData('quick-terminal');
  const first = await launchApp(isolated);
  const window = first.window;
  const fontSize = window.locator('#terminal-font-size');
  const visible = window.locator('.terminal-pane:not([hidden])');
  const quickOpen = async (trigger: string, placement?: 'background' | 'replace'): Promise<void> => {
    await window.click(trigger);
    if (placement) {
      await window.locator(`#launch-placement input[value="${placement}"]`).check();
    }
    await window.click('#quick-launch [data-launch="powershell"]');
  };
  const ptyCols = async (label: string): Promise<number> => {
    await runInTerminal(window, `Write-Output "${label}:$($Host.UI.RawUI.WindowSize.Width)"`);
    const result = new RegExp(`${label}:([1-9]\\d*)`);
    await expect(activeRows(window)).toContainText(result, { timeout: 20_000 });
    return Number((await activeRows(window).innerText()).match(result)?.[1]);
  };
  try {
    await expect(fontSize).toHaveValue('14');
    for (const [i, trigger] of ['#btn-first-pane', '#btn-quick-launch', '#btn-quick-launch', '#btn-add-pane'].entries()) {
      await quickOpen(trigger);
      await expect(visible).toHaveCount(i + 1);
    }
    await expect(activeRows(window)).toContainText('PS ', { timeout: 20_000 });

    await quickOpen('#btn-quick-launch', 'background');
    await expect(window.locator('.session-item')).toHaveCount(5);
    await expect(pane(window, 'PowerShell 5')).toBeHidden();
    await expect(pane(window, 'PowerShell 4')).toHaveClass(/active/);

    await fontSize.selectOption('10');
    await expect(visible.locator('.xterm-rows').first()).toHaveCSS('font-size', '10px');
    const smallCols = await ptyCols('SMALL_COLS');
    await fontSize.selectOption('16');
    for (const rows of await visible.locator('.xterm-rows').all()) {
      await expect(rows).toHaveCSS('font-size', '16px');
    }
    expect(await ptyCols('LARGE_COLS')).toBeLessThan(smallCols);

    await session(window, 'PowerShell 5').click();
    await expect(pane(window, 'PowerShell 5').locator('.xterm-rows')).toHaveCSS('font-size', '16px');
    await expect(pane(window, 'PowerShell 4')).toBeHidden();

    await quickOpen('#btn-quick-launch', 'replace');
    await expect(pane(window, 'PowerShell 6')).toHaveClass(/active/);
    await expect(pane(window, 'PowerShell 5')).toBeHidden();
    await expect(visible).toHaveCount(4);
    await pane(window, 'PowerShell 6').locator('.terminal-pane-hide').click();
    await expect(visible).toHaveCount(3);
    await expect(window.locator('.session-item')).toHaveCount(6);
  } finally {
    await first.app.close();
  }
  const reopened = await launchApp(isolated);
  try {
    await expect(reopened.window.locator('#terminal-font-size')).toHaveValue('16');
  } finally {
    await reopened.app.close();
  }
});
