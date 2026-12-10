import type { MyTerminalApi } from '../shared/api';
import type { WorkflowInfo } from '../shared/workflow';
import { errorText } from './commands';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`找不到元素 #${id}`);
  return el as T;
};

export interface SendToWorkflowPrefill {
  cwd?: string;
  task?: string;
}

/**
 * SendToWorkflowDialog — Terminal 端透過本機 Named Pipe 直接把目前工作目錄與任務
 * 送往開啟中的 myterminal-workflow 啟動執行。
 */
export class SendToWorkflowDialog {
  private readonly dialog = $<HTMLDialogElement>('send-to-workflow');
  private readonly workflowSelect = $<HTMLSelectElement>('sw-workflow');
  private readonly description = $<HTMLParagraphElement>('sw-desc');
  private readonly cwdInput = $<HTMLInputElement>('sw-cwd');
  private readonly cwdBrowse = $<HTMLButtonElement>('sw-cwd-browse');
  private readonly taskInput = $<HTMLTextAreaElement>('sw-task');
  private readonly notionRow = $<HTMLElement>('sw-notion-row');
  private readonly notionInput = $<HTMLInputElement>('sw-notion-page');
  private readonly errors = $<HTMLParagraphElement>('sw-errors');
  private readonly startBtn = $<HTMLButtonElement>('sw-start');

  private workflows: WorkflowInfo[] = [];
  private busy = false;

  constructor(private readonly api: MyTerminalApi) {
    this.workflowSelect.addEventListener('change', () => this.syncSelected());
    this.cwdBrowse.addEventListener('click', () => void this.browseCwd());
    this.startBtn.addEventListener('click', () => void this.submit());
  }

  async open(prefill: SendToWorkflowPrefill = {}): Promise<void> {
    this.errors.textContent = '';
    this.cwdInput.value = prefill.cwd ?? '';
    this.taskInput.value = prefill.task ?? '';
    this.notionInput.value = '';
    this.workflowSelect.textContent = '';
    this.description.textContent = '正在連線至工作流程式…';
    this.notionRow.hidden = true;
    this.startBtn.disabled = true;
    if (!this.dialog.open) this.dialog.showModal();

    try {
      this.workflows = await this.api.bridgeListWorkflows();
      this.populateWorkflows();
      this.syncSelected();
      this.startBtn.disabled = this.workflows.length === 0;
    } catch (error) {
      this.workflows = [];
      this.description.textContent = '';
      this.errors.textContent = `${errorText(error)}（請確認已開啟「myterminal 工作流」程式）`;
    }
  }

  private populateWorkflows(): void {
    this.workflowSelect.textContent = '';
    for (const wf of this.workflows) {
      const opt = document.createElement('option');
      opt.value = wf.id;
      opt.textContent = wf.builtin ? wf.name : `[自訂] ${wf.name}`;
      this.workflowSelect.appendChild(opt);
    }
  }

  private selectedWorkflow(): WorkflowInfo | undefined {
    return this.workflows.find((w) => w.id === this.workflowSelect.value);
  }

  private syncSelected(): void {
    const wf = this.selectedWorkflow();
    this.description.textContent = wf?.description ?? '';
    const hasNotionParam = Boolean(wf?.params.some((p) => p.name === 'notionPage'));
    this.notionRow.hidden = !hasNotionParam;
  }

  private async browseCwd(): Promise<void> {
    const picked = await this.api.pickConnectionDirectory(this.cwdInput.value.trim() || undefined);
    if (picked) this.cwdInput.value = picked;
  }

  private async submit(): Promise<void> {
    if (this.busy) return;
    const wf = this.selectedWorkflow();
    if (!wf) return;
    const task = this.taskInput.value.trim();
    const cwd = this.cwdInput.value.trim();
    const errs: string[] = [];
    if (!task) errs.push('請輸入任務');
    if (!cwd) errs.push('請輸入工作目錄');
    if (errs.length > 0) {
      this.errors.textContent = errs.join('\n');
      return;
    }

    const params: Record<string, string> = { task, cwd };
    if (!this.notionRow.hidden && this.notionInput.value.trim()) {
      params.notionPage = this.notionInput.value.trim();
    }

    this.busy = true;
    this.startBtn.disabled = true;
    this.errors.textContent = '';
    try {
      await this.api.bridgeStartWorkflow({
        workflowId: wf.id,
        params,
        focusWindow: true,
      });
      this.dialog.close();
    } catch (error) {
      this.errors.textContent = errorText(error);
    } finally {
      this.busy = false;
      this.startBtn.disabled = false;
    }
  }
}
