import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { ClipboardPort, TerminalPort } from './ports';
import { THEMES } from './theme';
import type { ThemeStore } from './theme';

export interface TerminalHandlers {
  onInput(data: string): void;
  onResize(cols: number, rows: number): void;
  onActivate(): void;
  onHide(): void;
}

export const DEFAULT_TERMINAL_FONT_SIZE = 14;

/**
 * TerminalView：一個工作階段對應一個 xterm.js Terminal。
 * 一個工作階段佔一格；多格同時顯示時各自量測尺寸。
 *
 * 建構時不需要 sessionId：id 要等 main 建好工作階段才會有，
 * 但終端機必須先存在才量得到 cols/rows。輸入與尺寸改變透過 handlers 回呼出去。
 * 同時實作 TerminalPort，讓工具列的 Command 不必知道 xterm.js。
 */
export class TerminalView implements TerminalPort {
  private readonly pane: HTMLDivElement;
  private readonly title: HTMLButtonElement;
  private readonly hideButton: HTMLButtonElement;
  private readonly host: HTMLDivElement;
  private readonly term: Terminal;
  private readonly fit = new FitAddon();
  private readonly onResize: TerminalHandlers['onResize'];
  private readonly unsubscribeTheme: () => void;
  private readonly observer: ResizeObserver;
  private readonly menu: HTMLDivElement;
  private readonly notice: HTMLDivElement;
  private pendingFontSize?: number;
  private readonly dismissMenu = (event: PointerEvent): void => {
    if (!this.menu.contains(event.target as Node)) this.menu.hidden = true;
  };
  private readonly dismissMenuOnEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || this.menu.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    this.menu.hidden = true;
    this.focus();
  };

  constructor(
    parent: HTMLElement,
    handlers: TerminalHandlers,
    theme: ThemeStore,
    fontSize: number,
    private readonly clipboard: ClipboardPort,
  ) {
    this.pane = document.createElement('div');
    this.pane.className = 'terminal-pane';
    this.pane.hidden = true;
    this.title = document.createElement('button');
    this.title.type = 'button';
    this.title.className = 'terminal-pane-title';
    this.title.textContent = '新工作階段';
    this.title.addEventListener('click', () => {
      handlers.onActivate();
      this.focus();
    });
    const header = document.createElement('div');
    header.className = 'terminal-pane-header';
    this.hideButton = document.createElement('button');
    this.hideButton.type = 'button';
    this.hideButton.className = 'terminal-pane-hide';
    this.hideButton.textContent = '移出畫面';
    this.hideButton.addEventListener('click', handlers.onHide);
    const activate = (event: Event): void => {
      if (event.target !== this.hideButton) handlers.onActivate();
    };
    this.pane.addEventListener('pointerdown', activate, true);
    this.pane.addEventListener('focusin', activate);
    header.append(this.title, this.hideButton);
    const body = document.createElement('div');
    body.className = 'terminal-pane-body';
    this.host = document.createElement('div');
    this.host.className = 'term-host';
    body.appendChild(this.host);
    this.pane.append(header, body);
    parent.appendChild(this.pane);

    this.term = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, "Microsoft JhengHei", monospace',
      fontSize,
      cursorBlink: true,
      scrollback: 5000,
      // xterm 畫的是 canvas，吃不到 CSS 變數，顏色只能用 JS 給。
      theme: THEMES[theme.get()].terminal,
    });
    this.term.loadAddon(this.fit);
    this.onResize = handlers.onResize;
    this.term.onData(handlers.onInput);
    this.term.onResize(({ cols, rows }) => this.onResize(cols, rows));
    this.term.open(this.host);

    this.term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const key = event.key.toLowerCase();
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && key === 'c' && (event.shiftKey || this.term.hasSelection())) {
        event.preventDefault();
        void this.copySelection();
        return false;
      }
      if ((modifier && key === 'v') || (event.shiftKey && key === 'insert')) {
        event.preventDefault();
        void this.pasteClipboard();
        return false;
      }
      return true;
    });

    this.menu = document.createElement('div');
    this.menu.className = 'terminal-context-menu';
    this.menu.hidden = true;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = '複製選取文字';
    let menuSelection = '';
    copy.addEventListener('click', () => {
      this.menu.hidden = true;
      void this.copySelection(menuSelection);
    });
    const paste = document.createElement('button');
    paste.type = 'button';
    paste.textContent = '貼上';
    paste.addEventListener('click', () => {
      this.menu.hidden = true;
      void this.pasteClipboard();
    });
    this.menu.append(copy, paste);
    this.notice = document.createElement('div');
    this.notice.className = 'terminal-clipboard-notice';
    this.notice.setAttribute('role', 'status');
    this.notice.setAttribute('aria-live', 'polite');
    body.append(this.menu, this.notice);
    this.host.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      handlers.onActivate();
      menuSelection = this.term.getSelection();
      copy.disabled = !menuSelection;
      const bounds = body.getBoundingClientRect();
      const menuWidth = 110;
      const menuHeight = 76;
      this.menu.style.left = `${Math.max(0, Math.min(event.clientX - bounds.left, bounds.width - menuWidth))}px`;
      this.menu.style.top = `${Math.max(0, Math.min(event.clientY - bounds.top, bounds.height - menuHeight))}px`;
      this.menu.hidden = false;
    }, { capture: true });
    document.addEventListener('pointerdown', this.dismissMenu, true);
    document.addEventListener('keydown', this.dismissMenuOnEscape, true);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(body);

    // capture：要在 xterm 自己的 compositionstart 之前跑，見 syncTextAreaToCursor()。
    this.host.addEventListener('compositionstart', () => this.syncTextAreaToCursor(), true);

    this.unsubscribeTheme = theme.subscribe(() => {
      this.term.options.theme = THEMES[theme.get()].terminal;
    });
  }

  write(data: string): void {
    this.term.write(data);
  }

  /**
   * 顯示出來，但「不」搶焦點：syncTerminals() 每次狀態變動都會呼叫到這裡，
   * 搶過來會打斷使用者正在別處打的字 (輸入字面板、以及 IME 正在組的字)。
   * 真的要換焦點的時候由呼叫端自己呼叫 focus()。
   */
  show(): void {
    this.pane.hidden = false;
    if (this.pendingFontSize !== undefined) {
      this.term.options.fontSize = this.pendingFontSize;
      this.pendingFontSize = undefined;
    }
    this.resize();
  }

  hide(): void {
    this.pane.hidden = true;
    this.menu.hidden = true;
  }

  /** 重新量測容器並讓 xterm 觸發 onResize 同步給 pty。*/
  resize(force = false): void {
    if (this.pane.hidden || this.host.clientWidth === 0 || this.host.clientHeight === 0) return;
    this.fit.fit();
    if (force) this.onResize(this.term.cols, this.term.rows);
  }

  setFontSize(size: number): void {
    if (this.pane.hidden) {
      this.pendingFontSize = size;
      return;
    }
    this.term.options.fontSize = size;
    this.resize();
  }

  setLabel(label: string): void {
    this.title.textContent = label;
    this.title.title = label;
    this.hideButton.setAttribute('aria-label', `將 ${label} 移出畫面`);
  }

  setSessionId(id: string): void {
    this.pane.dataset.sessionId = id;
  }

  setActive(active: boolean): void {
    this.pane.classList.toggle('active', active);
    this.title.setAttribute('aria-current', active ? 'true' : 'false');
  }

  get element(): HTMLElement {
    return this.pane;
  }

  /** 目前的字元尺寸；建立工作階段時要先告訴 main。*/
  get dimensions(): { cols: number; rows: number } {
    return { cols: this.term.cols, rows: this.term.rows };
  }

  getSelection(): string {
    return this.term.getSelection();
  }

  clear(): void {
    this.term.clear();
  }

  /** 交給 xterm 的貼上路徑：換行歸一化與 bracketed paste 都由它處理。*/
  paste(text: string): void {
    this.term.paste(text);
  }

  focus(): void {
    this.term.focus();
  }

  private async copySelection(text = this.term.getSelection()): Promise<void> {
    if (!text) {
      this.focus();
      return;
    }
    try {
      await this.clipboard.writeText(text);
    } catch {
      this.showClipboardError('無法複製文字。請確認系統允許剪貼簿存取。');
    } finally {
      this.focus();
    }
  }

  private async pasteClipboard(): Promise<void> {
    try {
      const text = await this.clipboard.readText();
      if (text) this.paste(text);
    } catch {
      this.showClipboardError('無法讀取剪貼簿。請確認系統允許剪貼簿存取。');
    } finally {
      this.focus();
    }
  }

  private showClipboardError(message: string): void {
    this.notice.textContent = message;
    window.setTimeout(() => {
      if (this.notice.textContent === message) this.notice.textContent = '';
    }, 5_000);
  }

  /**
   * 開始組字時把 xterm 那個隱藏的輸入區搬回游標那一格 ——
   * Windows 的 TSF 候選字視窗就是貼著它出現的。
   *
   * xterm 自己的 _syncTextArea() 在組字期間會直接 return
   * (upstream xterm.js #5734、修正在 PR #5759)，所以重畫還在路上時開始組字，
   * 輸入區就停在舊座標，候選字視窗跟著跑掉。這裡在 xterm 的處理之前補一次。
   *
   * 只用公開的 term.textarea 與畫出來的 DOM (.xterm-cursor 就是游標那一格)，
   * 差多少補多少，不必知道 xterm 把座標算在哪個原點上，也不碰它的內部欄位 ——
   * 小版本升級時最多是選不到元素，那就什麼都不做。這只是補償，不可以丟例外。
   */
  private syncTextAreaToCursor(): void {
    try {
      const textarea = this.term.textarea;
      const cursor = this.host.querySelector('.xterm-cursor');
      if (!textarea || !cursor) return;

      const style = getComputedStyle(textarea);
      const left = Number.parseFloat(style.left);
      const top = Number.parseFloat(style.top);
      if (!Number.isFinite(left) || !Number.isFinite(top)) return;

      const now = textarea.getBoundingClientRect();
      const target = cursor.getBoundingClientRect();
      textarea.style.left = `${left + (target.left - now.left)}px`;
      textarea.style.top = `${top + (target.top - now.top)}px`;
    } catch {
      // 位置沒調到就算了，組字本身不受影響。
    }
  }

  dispose(): void {
    this.observer.disconnect();
    document.removeEventListener('pointerdown', this.dismissMenu, true);
    document.removeEventListener('keydown', this.dismissMenuOnEscape, true);
    this.unsubscribeTheme();
    this.term.dispose();
    this.pane.remove();
  }
}
