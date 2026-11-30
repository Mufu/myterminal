import type { AppState } from './app-state';
import type { SessionInfo } from '../shared/session';
import { TYPE_LABELS } from '../shared/profile';
import { PERMISSION_LABELS } from '../shared/agent';
import { findRoleIn, roleTagText } from '../shared/roles';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 清單上那一列的類型標籤；agent 任務要看得出是哪個 CLI 在跑。*/
export function sessionTag(session: SessionInfo): string {
  if (session.type !== 'agent') return TYPE_LABELS[session.type];
  return `${TYPE_LABELS[session.agentKind ?? 'claude']} 任務`;
}

/** 接手：把這次 agent 執行接到真的終端機裡繼續。*/
function takeOverIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M1 6h6M5 3.5L7.5 6 5 8.5M9.5 1.5v9');
  svg.appendChild(path);
  return svg;
}

/** 線稿圖示：關閉工作階段與刪除設定檔共用。*/
export function closeIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M2 2l8 8M10 2l-8 8');
  svg.appendChild(path);
  return svg;
}

/**
 * SessionListView：右側工作階段清單。
 * 訂閱 AppState 重畫 (Observer)，點擊切換作用中的工作階段，✕ 關閉。
 */
export class SessionListView {
  constructor(
    private readonly list: HTMLUListElement,
    private readonly count: HTMLElement,
    private readonly state: AppState,
    private readonly onClose: (id: string) => void,
    private readonly onTakeOver: (session: SessionInfo) => void,
    private readonly onShowTogether: (id: string) => void,
    private readonly onRemoveFromSplit: (id: string) => void,
  ) {
    this.state.subscribe(() => this.render());
    this.render();
  }

  private render(): void {
    this.list.textContent = '';
    this.count.textContent = String(this.state.sessions.length);

    for (const session of this.state.sessions) {
      const running = session.state === 'running';

      const item = document.createElement('li');
      item.className = 'session-item';
      item.classList.toggle('active', session.id === this.state.activeSessionId);
      item.classList.toggle('exited', !running);
      item.classList.toggle('in-split', this.state.visibleSessionIds.includes(session.id));
      item.dataset.id = session.id;
      item.addEventListener('click', () => {
        this.state.showTerminal();
        this.state.setActive(session.id);
      });

      const dot = document.createElement('span');
      dot.className = `session-dot ${session.state}`;

      const body = document.createElement('div');
      body.className = 'session-body';

      const name = document.createElement('div');
      name.className = 'session-name';
      name.textContent = session.name;
      name.title = session.name;

      const meta = document.createElement('div');
      meta.className = 'session-meta';

      const tag = document.createElement('span');
      tag.className = 'session-tag';
      tag.textContent = sessionTag(session);

      const stateLabel = document.createElement('span');
      stateLabel.className = `session-state ${session.state}`;
      if (running && session.logging) {
        // 紀錄中：狀態換成紅點 + 紀錄中，作用中的紅點就是錄影指示。
        stateLabel.classList.add('logging');
        const recDot = document.createElement('span');
        recDot.className = 'session-dot logging';
        stateLabel.append(recDot, '紀錄中');
      } else {
        stateLabel.textContent = running ? '執行中' : `已結束 (${session.exitCode ?? 0})`;
      }

      meta.append(tag);

      // 「完全放行」跑出來的任務：接手之後也會帶著同一個旗標，清單上先講清楚。
      if (session.permission === 'full') {
        const permTag = document.createElement('span');
        permTag.className = 'perm-tag';
        permTag.textContent = '完全放行';
        permTag.title = PERMISSION_LABELS.full;
        meta.appendChild(permTag);
      }

      // 選了角色的 agent 任務多貼一個標籤，跟工作流節點那一列同一個樣子。
      const role = session.role ? findRoleIn(this.state.roles, session.role) : undefined;
      if (role) {
        const roleTag = document.createElement('span');
        roleTag.className = 'role-tag';
        roleTag.textContent = roleTagText(role);
        roleTag.title = roleTagText(role);
        meta.appendChild(roleTag);
      }

      meta.appendChild(stateLabel);

      // 有 session id 才接得回去，所以 CLI 回報之前不顯示。
      if (session.agentSessionId) {
        const takeOver = document.createElement('button');
        takeOver.type = 'button';
        takeOver.className = 'session-takeover';
        takeOver.title = '在真的終端機裡接續這段對話';
        takeOver.setAttribute('aria-label', `接手 ${session.name}`);
        const label = document.createElement('span');
        label.textContent = '接手';
        takeOver.append(takeOverIcon(), label);
        takeOver.addEventListener('click', (event) => {
          event.stopPropagation();
          this.onTakeOver(session);
        });
        meta.appendChild(takeOver);
      }
      body.append(name, meta);

      const shown = this.state.visibleSessionIds.includes(session.id);
      const split = document.createElement('button');
      split.type = 'button';
      split.className = 'session-split';
      split.textContent = shown ? '▣' : '⊞';
      split.title = shown ? '移出分割畫面' : '加入分割畫面';
      split.setAttribute('aria-label', `${split.title}：${session.name}`);
      split.setAttribute('aria-pressed', String(shown));
      split.disabled = shown
        ? this.state.visibleSessionIds.length <= 1
        : this.state.visibleSessionIds.length >= 4;
      split.addEventListener('click', (event) => {
        event.stopPropagation();
        if (shown) this.onRemoveFromSplit(session.id);
        else this.onShowTogether(session.id);
      });

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'session-close';
      close.title = '關閉';
      close.setAttribute('aria-label', `關閉 ${session.name}`);
      close.appendChild(closeIcon());
      close.addEventListener('click', (event) => {
        event.stopPropagation();
        this.onClose(session.id);
      });

      item.append(dot, body, split, close);
      this.list.appendChild(item);
    }
  }
}
