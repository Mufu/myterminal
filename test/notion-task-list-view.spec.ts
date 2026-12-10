import { describe, it, expect } from 'vitest';
import { notionStatusLabel, notionTaskProfile } from '../src/renderer/notion-task-list-view';

describe('notionTaskProfile', () => {
  it('有 agentKind 與 agentSessionId 時產生對應的接手 profile 並繼承權限', () => {
    const profile = notionTaskProfile({
      pageId: 'p1',
      title: '雙 AI 互驗 · 實作登入',
      status: 'Needs Human',
      cwd: 'D:/work/app',
      agentKind: 'agy',
      agentSessionId: 'agy-sess-42',
      permission: 'full',
    });

    expect(profile).toEqual({
      type: 'agy',
      name: '接手 雙 AI 互驗 · 實作登入',
      cwd: 'D:/work/app',
      baseShell: 'powershell',
      permission: 'full',
      startupCommand: 'agy --resume agy-sess-42 --dangerously-skip-permissions',
    });
  });

  it('沒有 sessionId 但有專案目錄時回傳 PowerShell profile', () => {
    expect(
      notionTaskProfile({
        pageId: 'p2',
        title: '修 bug',
        status: 'Ready',
        cwd: 'D:/work/app',
      }),
    ).toEqual({
      type: 'powershell',
      name: '修 bug',
      cwd: 'D:/work/app',
    });
  });

  it('既無 sessionId 也無目錄時回傳 null', () => {
    expect(notionTaskProfile({ pageId: 'p3', title: '草稿', status: 'Draft' })).toBeNull();
  });

  it('狀態標籤正確轉為中文', () => {
    expect(notionStatusLabel('Needs Human')).toBe('待接手');
    expect(notionStatusLabel('Needs Approval')).toBe('待批准');
    expect(notionStatusLabel('Running')).toBe('執行中');
    expect(notionStatusLabel('Custom')).toBe('Custom');
  });
});
