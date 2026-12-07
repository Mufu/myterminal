import { test, expect } from '@playwright/test';
import { freshUserData, launchApp, runInTerminal } from './helpers';

/**
 * 回歸：FitAddon 用父元素的 computed width 算欄數，.term-host 若是 border-box
 * 會把 padding 也算進去，.xterm-screen 變得比 viewport 寬，蓋住捲軸，滑鼠拖不動。
 */
test('輸出超過一頁時可以用滑鼠拖曳捲軸', async () => {
  const { app, window } = await launchApp(freshUserData('terminal-scrollbar'));
  await window.click('#btn-new');
  await window.selectOption('#f-type', 'powershell');
  await window.click('#f-ok');
  await expect(window.locator('.xterm-rows')).toContainText('PS ', { timeout: 30_000 });
  await runInTerminal(window, '1..400 | % { "line $_" }');
  await expect(window.locator('.xterm-rows')).toContainText('line 400', { timeout: 15_000 });

  const viewport = window.locator('.terminal-pane.active:not([hidden]) .xterm-viewport');
  const geo = await viewport.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const scrollbarWidth = el.offsetWidth - el.clientWidth;
    const x = r.right - scrollbarWidth / 2;
    const thumbHeight = Math.max(18, (r.height * el.clientHeight) / el.scrollHeight);
    const thumbY = r.top + (el.scrollTop / el.scrollHeight) * r.height + thumbHeight / 2;
    return { x, thumbY, scrollTop: el.scrollTop, hitsViewport: document.elementFromPoint(x, thumbY) === el };
  });
  expect(geo.scrollTop).toBeGreaterThan(0);
  // 捲軸上方不能有其他元素 (例如 .xterm-screen 的文字列) 擋著。
  expect(geo.hitsViewport).toBe(true);

  await window.mouse.move(geo.x, geo.thumbY);
  await window.mouse.down();
  await window.mouse.move(geo.x, geo.thumbY - 200, { steps: 10 });
  await window.mouse.up();
  expect(await viewport.evaluate((el) => el.scrollTop)).toBeLessThan(geo.scrollTop - 100);

  await app.close();
});
