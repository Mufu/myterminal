import type { MyTerminalApi } from '../shared/api';
import type {
  IntegrationSettings,
  NotionAgentContextMode,
  SaveIntegrationSettingsRequest,
} from '../shared/integrations';
import {
  DEFAULT_POLL_INTERVAL_SEC,
  defaultIntegrationSettings,
  validateIntegrationSettings,
} from '../shared/integrations';
import type { AppState } from './app-state';
import { errorText } from './commands';
import type { DialogPort } from './ports';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`找不到元素 #${id}`);
  return el as T;
};

/**
 * IntegrationSettingsDialog — 管理三層互通與 Notion 整合開關。
 * Token 只在儲存或測試當下送往 main，不回傳也不留在 DOM。
 */
export class IntegrationSettingsDialog implements DialogPort {
  private readonly dialog = $<HTMLDialogElement>('integration-settings');
  private readonly tokenInput = $<HTMLInputElement>('int-notion-token');
  private readonly tokenBadge = $<HTMLElement>('int-notion-token-badge');
  private readonly clearTokenBtn = $<HTMLButtonElement>('int-notion-clear');
  private readonly testBtn = $<HTMLButtonElement>('int-notion-test');
  private readonly testStatus = $<HTMLParagraphElement>('int-notion-test-status');

  private readonly ctxEnabled = $<HTMLInputElement>('int-ctx-enabled');
  private readonly ctxMode = $<HTMLSelectElement>('int-ctx-mode');
  private readonly ctxAppend = $<HTMLInputElement>('int-ctx-append');

  private readonly hubEnabled = $<HTMLInputElement>('int-hub-enabled');
  private readonly hubDb = $<HTMLInputElement>('int-hub-db');
  private readonly hubPoll = $<HTMLInputElement>('int-hub-poll');
  private readonly hubMachine = $<HTMLInputElement>('int-hub-machine');
  private readonly hubSyncRuns = $<HTMLInputElement>('int-hub-sync-runs');
  private readonly hubRemoteApproval = $<HTMLInputElement>('int-hub-remote-approval');
  private readonly hubAutoClaim = $<HTMLInputElement>('int-hub-auto-claim');

  private readonly bridgeEnabled = $<HTMLInputElement>('int-bridge-enabled');
  private readonly bridgePreferTerminal = $<HTMLInputElement>('int-bridge-prefer-terminal');
  private readonly bridgeStatusBadge = $<HTMLElement>('int-bridge-status');

  private readonly errors = $<HTMLParagraphElement>('int-errors');
  private readonly saveBtn = $<HTMLButtonElement>('int-save');

  private clearRequested = false;
  private busy = false;

  constructor(
    private readonly state: AppState,
    private readonly api: MyTerminalApi,
  ) {
    this.tokenInput.addEventListener('input', () => {
      if (this.tokenInput.value.trim()) this.clearRequested = false;
      this.syncControls();
    });

    this.clearTokenBtn.addEventListener('click', () => {
      this.tokenInput.value = '';
      this.clearRequested = true;
      this.syncControls();
    });

    this.testBtn.addEventListener('click', () => void this.runTest());
    this.saveBtn.addEventListener('click', () => void this.save());

    for (const toggle of [this.ctxEnabled, this.hubEnabled, this.bridgeEnabled]) {
      toggle.addEventListener('change', () => this.syncControls());
    }

    this.dialog.addEventListener('close', () => {
      this.tokenInput.value = '';
      this.clearRequested = false;
    });
  }

  open(): void {
    this.clearRequested = false;
    this.tokenInput.value = '';
    this.showErrors([]);
    this.setStatus('');
    this.fill(this.state.integrationSettings ?? defaultIntegrationSettings());
    if (!this.dialog.open) this.dialog.showModal();
    void this.refreshBridgeStatus();
  }

  private async refreshBridgeStatus(): Promise<void> {
    this.bridgeStatusBadge.textContent = '偵測中…';
    try {
      const status = await this.api.bridgeStatus();
      if (!status.enabled) {
        this.bridgeStatusBadge.textContent = '已停用';
      } else if (status.peerOnline) {
        this.bridgeStatusBadge.textContent = '已連線（另一端開啟中）';
      } else {
        this.bridgeStatusBadge.textContent = '待命（另一端未開啟）';
      }
    } catch {
      this.bridgeStatusBadge.textContent = '無法偵測';
    }
  }

  private fill(settings: IntegrationSettings): void {
    this.ctxEnabled.checked = settings.notionAgentContext.enabled;
    this.ctxMode.value = settings.notionAgentContext.mode;
    this.ctxAppend.checked = settings.notionAgentContext.appendNodeSummary;

    this.hubEnabled.checked = settings.notionHub.enabled;
    this.hubDb.value = settings.notionHub.databaseId;
    this.hubPoll.value = String(settings.notionHub.pollIntervalSec || DEFAULT_POLL_INTERVAL_SEC);
    this.hubMachine.value = settings.notionHub.machineName;
    this.hubSyncRuns.checked = settings.notionHub.syncWorkflowRuns;
    this.hubRemoteApproval.checked = settings.notionHub.remoteApproval;
    this.hubAutoClaim.checked = settings.notionHub.autoClaimReadyTasks;

    this.bridgeEnabled.checked = settings.localBridge.enabled;
    this.bridgePreferTerminal.checked = settings.localBridge.preferTerminalForHandoff;

    this.syncControls();
  }

  private hasStoredToken(): boolean {
    return (this.state.integrationSettings?.hasNotionToken ?? false) && !this.clearRequested;
  }

  private syncControls(): void {
    const hasToken = this.hasStoredToken();
    this.tokenBadge.textContent = this.clearRequested
      ? '儲存後將清除 Token'
      : hasToken
        ? '已加密儲存'
        : '尚未設定';
    this.tokenInput.placeholder = hasToken
      ? '已儲存（留空沿用現有 Token）'
      : '輸入 Notion Internal Integration Token (ntn_…)';
    this.clearTokenBtn.disabled = this.busy || (!hasToken && !this.tokenInput.value.trim());

    const ctxOn = this.ctxEnabled.checked;
    this.ctxMode.disabled = !ctxOn;
    this.ctxAppend.disabled = !ctxOn;

    const hubOn = this.hubEnabled.checked;
    this.hubDb.disabled = !hubOn;
    this.hubPoll.disabled = !hubOn;
    this.hubMachine.disabled = !hubOn;
    this.hubSyncRuns.disabled = !hubOn;
    this.hubRemoteApproval.disabled = !hubOn;
    this.hubAutoClaim.disabled = !hubOn;

    this.bridgePreferTerminal.disabled = !this.bridgeEnabled.checked;

    this.saveBtn.disabled = this.busy;
    this.testBtn.disabled = this.busy || (!hasToken && !this.tokenInput.value.trim());
  }

  private collect(): SaveIntegrationSettingsRequest {
    const poll = Number(this.hubPoll.value);
    return {
      notionToken: this.tokenInput.value.trim() || undefined,
      clearNotionToken: this.clearRequested || undefined,
      localBridge: {
        enabled: this.bridgeEnabled.checked,
        preferTerminalForHandoff: this.bridgePreferTerminal.checked,
      },
      notionHub: {
        enabled: this.hubEnabled.checked,
        databaseId: this.hubDb.value.trim(),
        pollIntervalSec: Number.isFinite(poll) ? poll : DEFAULT_POLL_INTERVAL_SEC,
        syncWorkflowRuns: this.hubSyncRuns.checked,
        autoClaimReadyTasks: this.hubAutoClaim.checked,
        remoteApproval: this.hubRemoteApproval.checked,
        machineName: this.hubMachine.value.trim(),
      },
      notionAgentContext: {
        enabled: this.ctxEnabled.checked,
        mode: this.ctxMode.value as NotionAgentContextMode,
        appendNodeSummary: this.ctxAppend.checked,
      },
    };
  }

  private async save(): Promise<void> {
    if (this.busy) return;
    const req = this.collect();
    const hasStored = this.state.integrationSettings?.hasNotionToken ?? false;
    const errs = validateIntegrationSettings(req, hasStored);
    if (errs.length > 0) {
      this.showErrors(errs);
      return;
    }

    this.busy = true;
    this.showErrors([]);
    this.syncControls();
    try {
      const saved = await this.api.saveIntegrationSettings(req);
      this.state.setIntegrationSettings(saved);
      this.tokenInput.value = '';
      this.clearRequested = false;
      this.fill(saved);
      this.setStatus('設定已儲存（Terminal 與工作流程式共用）', 'ok');
      void this.refreshBridgeStatus();
    } catch (error) {
      this.showErrors([errorText(error)]);
    } finally {
      this.busy = false;
      this.syncControls();
    }
  }

  private async runTest(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.showErrors([]);
    this.setStatus('正在連線測試 Notion…');
    this.syncControls();
    try {
      const result = await this.api.testNotionConnection({
        notionToken: this.tokenInput.value.trim() || undefined,
        databaseId: this.hubDb.value.trim() || undefined,
      });
      if (!result.ok) {
        this.setStatus(`✘ ${result.error ?? '連線失敗'}`, 'error');
        return;
      }
      const parts = [`✔ 已連線：${result.botName ?? 'Notion'}`];
      if (result.databaseTitle) parts.push(`資料庫「${result.databaseTitle}」`);
      if (result.missingProperties && result.missingProperties.length > 0) {
        parts.push(`缺少看板欄位：${result.missingProperties.join('、')}`);
      }
      this.setStatus(parts.join(' · '), 'ok');
    } catch (error) {
      this.setStatus(`✘ ${errorText(error)}`, 'error');
    } finally {
      this.busy = false;
      this.syncControls();
    }
  }

  private showErrors(messages: string[]): void {
    this.errors.textContent = messages.join('\n');
  }

  private setStatus(text: string, tone: '' | 'ok' | 'error' = ''): void {
    this.testStatus.textContent = text;
    this.testStatus.dataset.tone = tone;
  }
}
