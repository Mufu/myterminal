import type { MyTerminalApi } from '../shared/api';
import type { RolesResult } from '../shared/ipc';
import { filterRoles, groupRoles, roleTagText, type RoleInfo } from '../shared/roles';
import type { AppState } from './app-state';
import { RescanRolesCommand, errorText } from './commands';
import type { ClipboardPort } from './ports';

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`找不到元素 #${id}`);
  return element as T;
};

export class RoleBrowserView {
  private readonly page = $('role-browser');
  private readonly search = $<HTMLInputElement>('role-browser-search');
  private readonly list = $('role-browser-list');
  private readonly count = $('role-browser-count');
  private readonly detail = $('role-browser-detail');
  private readonly empty = $('role-browser-empty');
  private readonly name = $('role-browser-name');
  private readonly id = $('role-browser-id');
  private readonly description = $('role-browser-description');
  private readonly prompt = $('role-browser-prompt');
  private readonly status = $('role-browser-status');
  private readonly rescan = $<HTMLButtonElement>('role-browser-rescan');
  private readonly copy = $<HTMLButtonElement>('role-browser-copy');

  private renderedRoles?: RoleInfo[];
  private selected?: RoleInfo;
  private selectedRow?: HTMLButtonElement;

  constructor(
    private readonly state: AppState,
    api: MyTerminalApi,
    private readonly clipboard: ClipboardPort,
    onRoleScan: (result: RolesResult) => void,
  ) {
    const scan = new RescanRolesCommand(api, state, (result) => {
      onRoleScan(result);
      this.status.textContent = `已重新掃描，載入 ${result.roles.length} 個角色`;
    }, (message) => {
      this.status.textContent = `重新掃描失敗：${message}`;
    });
    this.rescan.addEventListener('click', async () => {
      this.rescan.disabled = true;
      this.status.textContent = '正在掃描角色庫…';
      try {
        await scan.execute();
      } finally {
        this.rescan.disabled = false;
      }
    });
    this.copy.addEventListener('click', () => void this.copyPrompt());
    this.search.addEventListener('input', () => {
      this.renderList();
      this.list.scrollTop = 0;
    });
    state.subscribe(() => {
      if (!this.page.hidden && this.renderedRoles !== state.roles) this.renderList();
    });
  }

  focusSearch(): void {
    if (this.renderedRoles !== this.state.roles) this.renderList();
    this.search.focus();
  }

  private renderList(): void {
    const roles = this.state.roles;
    const matches = filterRoles(roles, this.search.value);
    const selected = matches.find((role) => role.id === this.selected?.id) ?? matches[0];
    const fragment = document.createDocumentFragment();
    let selectedRow: HTMLButtonElement | undefined;

    for (const group of groupRoles(matches)) {
      const title = document.createElement('div');
      title.className = 'role-group';
      title.textContent = group.division;
      fragment.append(title);
      for (const role of group.roles) {
        const row = document.createElement('button');
        row.className = 'role-browser-row';
        row.type = 'button';
        row.textContent = roleTagText(role);
        row.title = role.label;
        row.setAttribute('aria-pressed', 'false');
        row.addEventListener('click', () => this.showRole(role, row));
        fragment.append(row);
        if (role === selected) selectedRow = row;
      }
    }

    this.renderedRoles = roles;
    this.list.replaceChildren(fragment);
    this.count.textContent = matches.length === roles.length
      ? `${roles.length} 個角色`
      : `${matches.length} / ${roles.length} 個角色`;
    this.showRole(selected, selectedRow);
  }

  private showRole(role?: RoleInfo, row?: HTMLButtonElement): void {
    this.selectedRow?.setAttribute('aria-pressed', 'false');
    row?.setAttribute('aria-pressed', 'true');
    this.selectedRow = row;
    this.detail.hidden = !role;
    this.empty.hidden = Boolean(role);
    if (this.selected === role) return;
    this.selected = role;
    this.name.textContent = role ? roleTagText(role) : '';
    this.id.textContent = role?.id ?? '';
    this.description.textContent = role?.description ?? '';
    this.description.hidden = !role?.description;
    this.prompt.textContent = role?.systemPrompt || '這個角色沒有提示文字。';
    this.prompt.scrollTop = 0;
    this.copy.disabled = !role?.systemPrompt;
    this.status.textContent = '';
  }

  private async copyPrompt(): Promise<void> {
    const role = this.selected;
    if (!role?.systemPrompt) return;
    try {
      await this.clipboard.writeText(role.systemPrompt);
      if (this.selected === role) this.status.textContent = '已複製 Prompt';
    } catch (error) {
      this.status.textContent = `複製失敗：${errorText(error)}`;
    }
  }
}
