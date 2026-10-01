/** 工具列高度與右側欄寬度；拖曳或方向鍵調整，重開後沿用。 */
export class LayoutResizer {
  private readonly app = document.getElementById('app') as HTMLElement;
  private readonly toolbar = document.getElementById('toolbar') as HTMLElement;
  private readonly sidebar = document.getElementById('session-panel') as HTMLElement;
  private readonly topHandle = document.getElementById('toolbar-resize') as HTMLElement;
  private readonly sideHandle = document.getElementById('sidebar-resize') as HTMLElement;
  private readonly toggle = document.getElementById('sidebar-toggle') as HTMLButtonElement;
  private collapsed = localStorage.getItem('myterminal.sidebarCollapsed') === 'true';

  constructor() {
    const top = Number(localStorage.getItem('myterminal.toolbarSize'));
    const side = Number(localStorage.getItem('myterminal.sidebarSize'));
    this.setTop(top > 0 ? top : this.toolbar.getBoundingClientRect().height);
    this.setSide(side > 0 ? side : this.sidebar.getBoundingClientRect().width);
    this.syncCollapse();
    for (const button of this.toolbar.querySelectorAll<HTMLButtonElement>('button')) {
      const label = button.querySelector<HTMLElement>('.btn-label')?.textContent?.trim() || button.title;
      if (!label) continue;
      if (!button.hasAttribute('aria-label')) button.setAttribute('aria-label', label);
      if (!button.title) button.title = label;
    }
    new ResizeObserver(() => this.syncToolbarDensity()).observe(this.toolbar);
    this.syncToolbarDensity();
    this.toggle.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      localStorage.setItem('myterminal.sidebarCollapsed', String(this.collapsed));
      this.syncCollapse();
    });
    window.addEventListener('resize', () => {
      if (!this.collapsed) this.setSide(this.sidebar.getBoundingClientRect().width);
    });
    this.bindHandle(this.topHandle, () => this.toolbar.getBoundingClientRect().height,
      (value) => this.setTop(value), 'myterminal.toolbarSize', 1);
    this.bindHandle(this.sideHandle, () => this.sidebar.getBoundingClientRect().width,
      (value) => this.setSide(value), 'myterminal.sidebarSize', -1);
  }

  private setTop(value: number): number {
    const size = Math.max(32, Math.min(84, Math.round(value)));
    this.app.style.setProperty('--toolbar-size', `${size}px`);
    this.topHandle.setAttribute('aria-valuenow', String(size));
    this.topHandle.setAttribute('aria-valuemin', '32');
    this.topHandle.setAttribute('aria-valuemax', '84');
    return size;
  }

  private syncToolbarDensity(): void {
    // The sidebar can be widened on a large window, so viewport media queries alone
    // cannot tell whether the toolbar itself has enough room for text labels.
    this.app.classList.toggle('toolbar-compact', this.toolbar.clientWidth < 820);
  }

  private setSide(value: number): number {
    const max = Math.max(180, Math.min(520, window.innerWidth - 320));
    const size = Math.max(180, Math.min(max, Math.round(value)));
    this.app.style.setProperty('--sidebar-size', `${this.collapsed ? 40 : size}px`);
    this.sideHandle.setAttribute('aria-valuenow', String(size));
    this.sideHandle.setAttribute('aria-valuemin', '180');
    this.sideHandle.setAttribute('aria-valuemax', String(max));
    return size;
  }

  private syncCollapse(): void {
    this.app.classList.toggle('sidebar-collapsed', this.collapsed);
    this.toggle.textContent = this.collapsed ? '«' : '»';
    this.toggle.title = this.collapsed ? '展開側欄' : '收起側欄';
    this.toggle.setAttribute('aria-label', this.toggle.title);
    this.toggle.setAttribute('aria-expanded', String(!this.collapsed));
    this.toggle.setAttribute('aria-controls', 'session-list');
    const saved = Number(localStorage.getItem('myterminal.sidebarSize'));
    if (this.collapsed) this.app.style.setProperty('--sidebar-size', '40px');
    else if (saved > 0) this.setSide(saved);
    else this.app.style.removeProperty('--sidebar-size');
  }

  private bindHandle(
    handle: HTMLElement,
    current: () => number,
    apply: (value: number) => number,
    key: string,
    direction: 1 | -1,
  ): void {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || (handle === this.sideHandle && this.collapsed)) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const start = current();
      const position = handle === this.topHandle ? event.clientY : event.clientX;
      const move = (next: PointerEvent): void => {
        const nextPosition = handle === this.topHandle ? next.clientY : next.clientX;
        apply(start + (nextPosition - position) * direction);
      };
      const end = (): void => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
        localStorage.setItem(key, String(apply(current())));
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });
    handle.addEventListener('keydown', (event) => {
      if (handle === this.sideHandle && this.collapsed) return;
      const isTop = handle === this.topHandle;
      const step = isTop
        ? event.key === 'ArrowDown' ? 8 : event.key === 'ArrowUp' ? -8 : 0
        : event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0;
      if (!step) return;
      event.preventDefault();
      localStorage.setItem(key, String(apply(current() + step)));
    });
  }
}
