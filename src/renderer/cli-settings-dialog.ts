import type { ApiProvider, CliAuthSetting, CliId } from '../shared/cli-auth';
import { CLI_IDS, OPENCODE_FREE_MODEL, OPENCODE_FREE_PROVIDER, defaultCliMode, providerNeedsKey } from '../shared/cli-auth';
import { TYPE_LABELS } from '../shared/profile';
import type { SaveCliSettingRequest } from '../shared/ipc';
import type { MyTerminalApi } from '../shared/api';
import type { AppState } from './app-state';
import { statusLabel, statusUsable } from './cli-status-view';
import {
  ClearCliKeyCommand,
  LoginCliCommand,
  RefreshCliAuthCommand,
  SaveCliSettingCommand,
} from './commands';
import type { DialogPort } from './ports';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`找不到元素 #${id}`);
  return el as T;
};

/** OpenCode 那一列沒有「登入」，所以這些元素本來就可能不存在。*/
const maybe = <T extends HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

export function cliCanOpen(state: AppState, id: CliId): boolean {
  const auth = state.cliAuth?.[id];
  const setting = state.cliSettings?.[id];
  if (auth?.label === '找不到指令') return false;
  if (setting?.mode === 'apiKey') {
    if (setting.hasKey || setting.provider === OPENCODE_FREE_PROVIDER) return true;
  }
  return statusUsable(auth, setting) || auth?.label === '無法判斷';
}

/**
 * CliSettingsDialog：一支 CLI 一列，選「登入」或「API 金鑰」。
 * 跟 NewConnectionDialog 同一個寫法 —— 包住原生 <dialog>，對外只有 open()；
 * 真正的動作都是 Command 物件，這裡只負責把欄位收進來、把結果畫回去。
 */
export class CliSettingsDialog implements DialogPort {
  private readonly dialog = $<HTMLDialogElement>('cli-settings');
  private readonly errors = $<HTMLParagraphElement>('cli-errors');
  private readonly refresh = $<HTMLButtonElement>('cli-refresh');
  private readonly picker = $<HTMLSelectElement>('cli-provider-picker');
  private readonly openTerminal = $<HTMLButtonElement>('cli-open-terminal');
  private onOpen?: (id: CliId) => void;
  private busy = false;

  constructor(
    private readonly state: AppState,
    private readonly api: MyTerminalApi,
    /** 登入的工作階段開好之後要做的事 (關對話框、切過去看它)。*/
    private readonly onLogin: (sessionId: string, id: CliId) => void | Promise<void>,
    private readonly onOpenDefault: (id: CliId) => void,
  ) {
    for (const id of CLI_IDS) this.wire(id);
    this.picker.addEventListener('change', () => {
      this.showErrors([]);
      this.showSelected();
    });
    this.openTerminal.addEventListener('click', () => {
      const open = this.onOpen ?? this.onOpenDefault;
      const id = this.selected;
      this.dialog.close();
      open(id);
    });
    this.dialog.addEventListener('close', () => {
      for (const id of CLI_IDS) $<HTMLInputElement>(`cli-${id}-key`).value = '';
    });
    // 在外面的終端機登入 / 登出之後按這顆，不必關掉 app 再開。
    this.refresh.addEventListener(
      'click',
      () => void new RefreshCliAuthCommand(this.api, this.state).execute(),
    );
    // 探測結果或設定變了就換狀態文字；使用者正在打的金鑰不會被動到。
    this.state.subscribe(() => this.renderStatus());
    this.renderStatus();
  }

  open(id?: CliId, onOpen?: (id: CliId) => void): void {
    this.onOpen = onOpen;
    if (id) this.picker.value = id;
    this.showErrors([]);
    for (const id of CLI_IDS) this.fill(id);
    this.showSelected();
    if (!this.dialog.open) this.dialog.showModal();
    this.picker.focus();
  }

  private get selected(): CliId {
    return this.picker.value as CliId;
  }

  private showSelected(): void {
    for (const row of this.dialog.querySelectorAll<HTMLElement>('.cli-row')) {
      row.hidden = row.dataset.cli !== this.selected;
    }
    this.renderStatus();
  }

  private wire(id: CliId): void {
    for (const mode of ['login', 'apiKey']) {
      maybe<HTMLInputElement>(`cli-${id}-mode-${mode}`)?.addEventListener('change', () =>
        this.syncRow(id),
      );
    }
    // 換供應商會換掉「要不要金鑰」與型號的預設值。
    if (id === 'opencode') {
      const provider = $<HTMLSelectElement>('cli-opencode-provider');
      provider.addEventListener('change', () => {
        const setting = this.setting(id);
        $<HTMLInputElement>('cli-opencode-model').value =
          provider.value === setting?.provider ? setting.model ?? '' : '';
        this.syncRow(id);
      });
      $('cli-opencode-model').addEventListener('input', () => this.renderStatus());
    }
    $(`cli-${id}-key`).addEventListener('input', () => this.renderStatus());

    maybe<HTMLButtonElement>(`cli-${id}-login`)?.addEventListener('click', () =>
      void this.login(id),
    );

    $<HTMLButtonElement>(`cli-${id}-save`).addEventListener('click', () => {
      const hasKey = this.setting(id)?.hasKey ?? false;
      void new SaveCliSettingCommand(
        this.api,
        this.collect(id),
        hasKey,
        (settings) => this.saved(settings, id),
        (messages) => this.showErrors(messages),
      ).execute();
    });

    $<HTMLButtonElement>(`cli-${id}-clear`).addEventListener('click', () => {
      void new ClearCliKeyCommand(
        this.api,
        id,
        (settings) => this.saved(settings, id),
        (messages) => this.showErrors(messages),
      ).execute();
    });
  }

  private setting(id: CliId): CliAuthSetting | undefined {
    return this.state.cliSettings?.[id];
  }

  /** 存完 (或清完) 之後把新的設定送回 AppState，那一列也重畫一次。*/
  private saved(settings: Record<CliId, CliAuthSetting>, id: CliId): void {
    this.state.setCliSettings(settings);
    this.fill(id);
  }

  private async login(id: CliId): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.renderStatus();
    try {
      if (this.setting(id)?.mode === 'apiKey') {
        this.saved(await this.api.saveCliSetting({ id, mode: 'login' }), id);
      }
      await new LoginCliCommand(this.api, id, async (sessionId) => {
        this.dialog.close();
        await this.onLogin(sessionId, id);
      }, (messages) => this.showErrors(messages)).execute();
    } catch (error) {
      this.showErrors([error instanceof Error ? error.message : String(error)]);
    } finally {
      this.busy = false;
      this.renderStatus();
    }
  }

  /** 把一整列的欄位填成目前存著的樣子；金鑰格永遠是空的，存著的只顯示提示字。*/
  private fill(id: CliId): void {
    const setting = this.setting(id);
    const mode = setting?.mode ?? defaultCliMode(id);
    const loginRadio = maybe<HTMLInputElement>(`cli-${id}-mode-login`);
    if (loginRadio) loginRadio.checked = mode === 'login';
    const apiKeyRadio = maybe<HTMLInputElement>(`cli-${id}-mode-apiKey`);
    if (apiKeyRadio) apiKeyRadio.checked = mode === 'apiKey';

    const key = $<HTMLInputElement>(`cli-${id}-key`);
    key.value = '';
    key.placeholder = setting?.hasKey ? '已儲存' : '貼上 API 金鑰';

    if (id === 'opencode') {
      $<HTMLSelectElement>('cli-opencode-provider').value = setting?.provider ?? OPENCODE_FREE_PROVIDER;
      $<HTMLInputElement>('cli-opencode-model').value = setting?.model ?? '';
    }

    this.syncRow(id);
  }

  /** 依目前選的方式決定哪些欄位還能動。*/
  private syncRow(id: CliId): void {
    const apiKeyMode = this.apiKeyMode(id);
    const key = $<HTMLInputElement>(`cli-${id}-key`);
    const keyRow = key.closest('label');
    if (keyRow) keyRow.hidden = !apiKeyMode;
    const login = maybe<HTMLButtonElement>(`cli-${id}-login`);
    if (login) login.hidden = apiKeyMode;
    $<HTMLButtonElement>(`cli-${id}-save`).hidden =
      !apiKeyMode && this.setting(id)?.mode !== 'apiKey';
    $<HTMLButtonElement>(`cli-${id}-clear`).hidden = !apiKeyMode || !this.setting(id)?.hasKey;
    if (id === 'codex') $('cli-codex-key-hint').hidden = !apiKeyMode;
    if (id === 'agy') $('cli-agy-key-hint').hidden = !apiKeyMode;
    if (id === 'opencode') {
      const provider = $<HTMLSelectElement>('cli-opencode-provider');
      const needsKey = providerNeedsKey(provider.value as ApiProvider);
      $('cli-opencode-key-row').hidden = !needsKey;
      const model = $<HTMLInputElement>('cli-opencode-model');
      // 舊設定可能替免費供應商指定了型號，仍可直接編輯該設定。
      $('cli-opencode-model-row').hidden = !needsKey && (
        !model.value.trim() || model.value.trim() === OPENCODE_FREE_MODEL
      );
    }
    this.renderStatus();
  }

  private apiKeyMode(id: CliId): boolean {
    return maybe<HTMLInputElement>(`cli-${id}-mode-apiKey`)?.checked ?? true;
  }

  private renderStatus(): void {
    const probing = this.state.cliProbing;
    for (const id of CLI_IDS) {
      const auth = this.state.cliAuth?.[id];
      const setting = this.setting(id);
      const missing = auth?.label === '找不到指令';
      let label = statusLabel(auth, setting, probing);
      if (!probing && setting?.mode === 'apiKey') {
        if (setting.provider === OPENCODE_FREE_PROVIDER) label = '免費模型';
        else if (setting.hasKey) label = '金鑰已儲存';
      }
      $(`cli-${id}-status`).textContent = label;
      const login = maybe<HTMLButtonElement>(`cli-${id}-login`);
      if (login) {
        login.disabled = this.busy || (!probing && missing);
        login.textContent = auth?.loggedIn && !missing ? '重新登入' : '登入';
      }
    }
    const id = this.selected;
    const hint = $('cli-install-hint');
    hint.hidden = probing || this.state.cliAuth?.[id]?.label !== '找不到指令';
    hint.textContent = `Windows 找不到 ${TYPE_LABELS[id]}。安裝後請重新開啟 myterminal，或按「重新偵測」。`;
    const setting = this.setting(id);
    const draft = this.collect(id);
    const modeSaved = draft.mode === (setting?.mode ?? defaultCliMode(id));
    const providerSaved = id !== 'opencode' || (
      draft.provider === (setting?.provider ?? OPENCODE_FREE_PROVIDER)
      && draft.model === (setting?.model ?? '')
    );
    this.openTerminal.disabled = this.busy || !modeSaved || !providerSaved
      || (draft.mode === 'apiKey' && Boolean(draft.apiKey)) || !cliCanOpen(this.state, id);
    this.openTerminal.textContent = `開啟 ${TYPE_LABELS[id]}`;
    this.picker.disabled = this.busy;
    this.refresh.disabled = probing;
  }

  private collect(id: CliId): SaveCliSettingRequest {
    const request: SaveCliSettingRequest = {
      id,
      mode: this.apiKeyMode(id) ? 'apiKey' : 'login',
      // 留空代表沿用已經存著的那一把，不必每次重打。
      apiKey: $<HTMLInputElement>(`cli-${id}-key`).value.trim() || undefined,
    };
    if (id === 'opencode') {
      request.provider = $<HTMLSelectElement>('cli-opencode-provider').value as ApiProvider;
      request.model = $('cli-opencode-model-row').hidden
        ? ''
        : $<HTMLInputElement>('cli-opencode-model').value.trim();
    }
    return request;
  }

  private showErrors(messages: string[]): void {
    this.errors.textContent = messages.join('\n');
  }
}
