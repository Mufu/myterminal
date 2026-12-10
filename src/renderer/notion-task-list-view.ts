import type { NotionTaskSummary } from '../shared/integrations';
import type { ConnectionProfile } from '../shared/profile';
import { TYPE_LABELS } from '../shared/profile';
import type { AppState } from './app-state';
import { cliStartupCommand } from './commands';

/**
 * 把一筆 Notion 任務轉成可在 Terminal 開啟的 ConnectionProfile：
 * - 有 agentKind + agentSessionId 時直接走「接手」指令並繼承原權限。
 * - 只有專案目錄時在該目錄開啟 PowerShell。
 */
export function notionTaskProfile(task: NotionTaskSummary): ConnectionProfile | null {
  if (task.agentKind && task.agentSessionId) {
    return {
      type: task.agentKind,
      name: `接手 ${task.title}`,
      cwd: task.cwd,
      baseShell: 'powershell',
      permission: task.permission,
      startupCommand: cliStartupCommand(
        task.agentKind,
        task.permission ?? 'readonly',
        task.agentSessionId,
      ),
    };
  }
  if (task.cwd?.trim()) {
    return {
      type: 'powershell',
      name: task.title,
      cwd: task.cwd.trim(),
    };
  }
  return null;
}

const STATUS_LABEL: Record<string, string> = {
  'Needs Human': '待接手',
  'Needs Approval': '待批准',
  Running: '執行中',
  Ready: '待執行',
  Done: '已完成',
  Failed: '失敗',
  Rejected: '已退回',
};

export function notionStatusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

export interface NotionTaskListActions {
  onTakeOver(profile: ConnectionProfile): void;
  onRefresh(): void;
  onMarkDone(task: NotionTaskSummary): void;
  onOpenUrl(url: string): void;
}

/**
 * NotionTaskListView — Terminal 側欄「已儲存連線」下方的 Notion 任務區塊。
 * 僅在開關 2（notionHub.enabled）開啟時顯示，關閉時完全隱藏不佔版面。
 */
export class NotionTaskListView {
  constructor(
    private readonly header: HTMLElement,
    private readonly list: HTMLUListElement,
    private readonly count: HTMLElement,
    private readonly refreshButton: HTMLButtonElement,
    private readonly state: AppState,
    private readonly actions: NotionTaskListActions,
  ) {
    this.refreshButton.addEventListener('click', () => this.actions.onRefresh());
    this.state.subscribe(() => this.render());
    this.render();
  }

  private render(): void {
    const enabled = Boolean(this.state.integrationSettings?.notionHub.enabled);
    this.header.hidden = !enabled;
    this.list.hidden = !enabled;
    if (!enabled) return;

    const tasks = this.state.notionTasks;
    const status = this.state.notionStatus;
    this.count.textContent = String(tasks.length);
    this.refreshButton.disabled = status.state === 'syncing';
    this.header.title =
      status.state === 'error' && status.error
        ? `Notion 同步失敗：${status.error}`
        : 'Notion 任務看板';

    this.list.textContent = '';

    if (status.state === 'error' && status.error) {
      const err = document.createElement('li');
      err.className = 'notion-empty notion-error';
      err.textContent = status.error;
      this.list.appendChild(err);
    }

    if (tasks.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'notion-empty';
      empty.textContent = status.state === 'syncing' ? '正在同步 Notion…' : '目前沒有待處理任務';
      this.list.appendChild(empty);
      return;
    }

    for (const task of tasks) {
      const item = document.createElement('li');
      item.className = 'notion-item';
      item.dataset.pageId = task.pageId;
      item.dataset.status = task.status;

      const top = document.createElement('div');
      top.className = 'notion-top';

      const title = document.createElement('span');
      title.className = 'notion-title';
      title.textContent = task.title;
      title.title = task.summary ? `${task.title}\n${task.summary}` : task.title;

      const badge = document.createElement('span');
      badge.className = 'notion-badge';
      badge.dataset.status = task.status;
      badge.textContent = notionStatusLabel(task.status);

      top.append(title, badge);
      item.appendChild(top);

      const meta = document.createElement('div');
      meta.className = 'notion-meta';
      if (task.agentKind) {
        const tag = document.createElement('span');
        tag.className = 'session-tag';
        tag.textContent = TYPE_LABELS[task.agentKind];
        meta.appendChild(tag);
      }
      if (task.cost) {
        const cost = document.createElement('span');
        cost.className = 'notion-detail';
        cost.textContent = task.cost;
        meta.appendChild(cost);
      } else if (task.cwd) {
        const cwd = document.createElement('span');
        cwd.className = 'notion-detail';
        cwd.textContent = task.cwd;
        cwd.title = task.cwd;
        meta.appendChild(cwd);
      }
      if (meta.childElementCount > 0) item.appendChild(meta);

      const actionsRow = document.createElement('div');
      actionsRow.className = 'notion-actions';

      const profile = notionTaskProfile(task);
      if (profile) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'notion-btn primary';
        openBtn.textContent = task.agentSessionId ? '接手' : '開終端';
        openBtn.addEventListener('click', () => this.actions.onTakeOver(profile));
        actionsRow.appendChild(openBtn);
      }

      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'notion-btn';
      doneBtn.textContent = '標記完成';
      doneBtn.addEventListener('click', () => this.actions.onMarkDone(task));
      actionsRow.appendChild(doneBtn);

      if (task.url) {
        const url = task.url;
        const linkBtn = document.createElement('button');
        linkBtn.type = 'button';
        linkBtn.className = 'notion-btn';
        linkBtn.title = '在瀏覽器開啟 Notion 頁面';
        linkBtn.textContent = '↗';
        linkBtn.addEventListener('click', () => this.actions.onOpenUrl(url));
        actionsRow.appendChild(linkBtn);
      }

      item.appendChild(actionsRow);
      this.list.appendChild(item);
    }
  }
}
