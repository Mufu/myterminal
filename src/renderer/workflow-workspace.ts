/// <reference types="vite/client" />
import type { MyTerminalApi } from '../shared/api';
import type { ConnectionProfile } from '../shared/profile';
import type { RolesResult } from '../shared/ipc';
import type { RunState, WorkflowInfo } from '../shared/workflow';
import { workflowRoot } from '../shared/workflow';
import { renderTemplate } from '../shared/template';
import type { AppState } from './app-state';
import type { ClipboardPort, ConfirmPort, InputPanelPort, RolePickerPort } from './ports';
import {
  StartWorkflowCommand,
  ResumeWorkflowCommand,
  CancelWorkflowCommand,
  SelectSessionCommand,
  OpenNodeShellCommand,
  OpenNodeCliCommand,
  CopyNodePromptCommand,
  cliStartupCommand,
  OpenEditorCommand,
  CloseEditorCommand,
  SaveWorkflowCommand,
  DeleteWorkflowCommand,
  SaveAndRunWorkflowCommand,
  TakeOverCommand,
  errorText,
} from './commands';
import { WorkflowRunDialog } from './workflow-run-dialog';
import { WorkflowEditorModel } from './workflow-editor-model';
import { WorkflowEditorView } from './workflow-editor-view';
import { WorkflowListView } from './workflow-list-view';
import { CwdPromptDialog } from './cwd-prompt-dialog';
import { RoleBrowserView } from './role-browser-view';
import type { AgentNode } from './node-shell';
import { cliSessionName, nodeShell, renderNodePrompt, resolveNodeCwd, shellSessionName } from './node-shell';
import { latestRunFor } from './workflow-run-view';
import markup from './workflow-workspace.html?raw';

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`找不到元素 #${id}`);
  return element as T;
};

interface WorkflowWorkspace {
  api: MyTerminalApi;
  state: AppState;
  clipboard: ClipboardPort;
  confirmRemove: ConfirmPort;
  rolePicker: RolePickerPort;
  onRoleScan(result: RolesResult): void;
  inputPanel: InputPanelPort;
  createSession(profile: ConnectionProfile): Promise<void>;
}

export function mountWorkflow({
  api, state, clipboard, confirmRemove, rolePicker, onRoleScan, inputPanel, createSession,
}: WorkflowWorkspace): void {
  const fragment = document.createElement('template');
  fragment.innerHTML = markup;
  const editorEl = fragment.content.querySelector<HTMLElement>('#workflow-editor')!;
  const openCanvas = fragment.content.querySelector<HTMLButtonElement>('#btn-workflow-canvas')!;
  const roleBrowserEl = fragment.content.querySelector<HTMLElement>('#role-browser')!;
  const openRoles = fragment.content.querySelector<HTMLButtonElement>('#btn-role-prompts')!;
  const panelHead = fragment.content.querySelector<HTMLElement>('#workflow-panel-head')!;
  const runs = fragment.content.querySelector<HTMLElement>('#workflow-list')!;
  const app = $('app');
  const terminalArea = $('terminal-area');
  terminalArea.append(editorEl, roleBrowserEl);
  $('cli-status').before(panelHead, runs);
  $('btn-input').before(openCanvas, openRoles);
  document.body.append(fragment.content);
  $('empty-hint').textContent = '目前沒有工作流節點輸出';
  openCanvas.addEventListener('click', () => state.showEditor());
  const roleBrowser = new RoleBrowserView(state, api, clipboard, onRoleScan);
  openRoles.addEventListener('click', () => {
    state.showRoles();
    roleBrowser.focusSearch();
  });

  // 回傳 Promise：main 拒絕 (例如工作目錄不存在) 時對話框要留著顯示原因。
  const workflowDialog = new WorkflowRunDialog((workflowId, params, maxTotalCostUsd) =>
    new StartWorkflowCommand(api, workflowId, params, maxTotalCostUsd).execute(),
  );
  $<HTMLButtonElement>('btn-workflow-run').addEventListener('click', () => workflowDialog.open());

  // 畫布編輯器：編輯的就是那份 WorkflowDefinition，存出去之後跟內建範本同一種東西。
  const editorModel = new WorkflowEditorModel();
  /** 執行對話框與畫布的下拉選單共用這一份清單，存完要重新取一次。*/
  let workflowInfos: WorkflowInfo[] = [];

  async function refreshWorkflows(): Promise<void> {
    workflowInfos = await api.listWorkflows();
    workflowDialog.setWorkflows(workflowInfos);
    editorView.setWorkflows(workflowInfos);
  }

  /** 下拉選單換一份定義；手上還有沒存的東西就先問一次。*/
  async function pickWorkflow(id: string): Promise<void> {
    if (editorModel.dirty && !confirmRemove('畫布上的變更還沒儲存，要放棄嗎？')) return;
    if (!id) {
      editorModel.newWorkflow();
      return;
    }
    const definition = await api.getWorkflow(id);
    if (!definition) return;
    const builtin = workflowInfos.find((info) => info.id === id)?.builtin ?? false;
    editorModel.load(definition, builtin ? 'builtin' : 'custom');
  }

  const editorView = new WorkflowEditorView(
    editorModel,
    {
      close: () => new CloseEditorCommand(state).execute(),
      pickDirectory: (defaultPath) => api.pickConnectionDirectory(defaultPath),
      save: () => void saveWorkflow.execute(),
      saveAndRun: () =>
        void new SaveAndRunWorkflowCommand(saveWorkflow, editorModel, (id) =>
          workflowDialog.open(id),
        ).execute(),
      remove: () =>
        void new DeleteWorkflowCommand(api, confirmRemove, editorModel, refreshWorkflows).execute(),
      pick: (id) => void pickWorkflow(id),
      openTerminal: (sessionId) => new SelectSessionCommand(state, sessionId).execute(),
      takeOver: (sessionId) => takeOver(sessionId),
      openShell: (nodeId) => openNodeShell(nodeId),
      openCli: (nodeId) => openNodeCli(nodeId),
      copyPrompt: (nodeId) => copyNodePrompt(nodeId),
      resume: (runId, approved) => void new ResumeWorkflowCommand(api, runId, approved).execute(),
      cancel: (run) => void new CancelWorkflowCommand(api, confirmRemove, run).execute(),
    },
    state,
    rolePicker,
  );

  /**
   * 畫布上的「手動操作」：不跑無介面的執行，直接在節點的工作目錄開一個
   * 互動式終端機，prompt 由人自己下。
   */
  const cwdPrompt = new CwdPromptDialog();

  /** 畫布上那份工作流最近一次執行；{{params.x}} 就是從它代出來的。*/
  const editorRun = (): RunState | null => latestRunFor(state.runs, editorModel.definition.id);

  function agentNode(nodeId: string): AgentNode | null {
    const node = editorModel.node(nodeId);
    return node?.type === 'agent' ? node : null;
  }

  /** 工作目錄代不出來 (例如 {{params.cwd}} 但還沒跑過) 就問一次。*/
  function withNodeCwd(node: AgentNode, use: (cwd: string) => void): void {
    const run = editorRun();
    const rootTemplate = workflowRoot(editorModel.definition);
    if (rootTemplate === undefined) {
      const cwd = resolveNodeCwd(node, run);
      if (cwd) use(cwd);
      else cwdPrompt.ask(use);
      return;
    }
    if (!rootTemplate.trim()) {
      editorView.showErrors(['請先設定開始節點的根目錄']);
      return;
    }

    const params = run?.params ?? {};
    const expand = (template: string, values: Record<string, string>): string =>
      renderTemplate(template, (head, field) => head === 'params' ? values[field] : undefined).trim();
    const resolveInRoot = (root: string, values: Record<string, string>): void => {
      const cwd = expand(node.config.cwd ?? '', values);
      const open = (directory: string): void => {
        void api.resolveWorkflowDirectory(root, directory).then(use)
          .catch((error: unknown) => editorView.showErrors([errorText(error)]));
      };
      if (cwd.includes('{{')) {
        cwdPrompt.ask(open, { title: 'Agent 工作目錄', hint: `請選擇位於 ${root} 內的工作目錄。` });
      } else {
        open(cwd);
      }
    };

    const root = expand(rootTemplate, params);
    if (root && !root.includes('{{')) {
      resolveInRoot(root, params);
      return;
    }
    cwdPrompt.ask((selectedRoot) => {
      const param = /^\{\{\s*params\.([^.\s{}]+)\s*\}\}$/.exec(rootTemplate.trim())?.[1];
      resolveInRoot(selectedRoot, param ? { ...params, [param]: selectedRoot } : params);
    }, { title: '工作流根目錄', hint: '請為這次手動操作指定開始節點的根目錄。' });
  }

  /**
   * 優先透過本機直連把終端／接手送到已開啟的 myterminal 四格視窗；
   * 若開關 1 未啟用或 Terminal 未開啟，則無縫退回工作流程式內部開啟。
   */
  async function openOrBridge(profile: ConnectionProfile, prefillInput?: string): Promise<void> {
    try {
      const result = await api.bridgeSendToTerminal({ profile, prefillInput });
      if (result.delivered === 'terminal') return;
    } catch {
      // 本機直連異常時自動降級在本視窗開啟。
    }
    await createSession(profile);
    if (prefillInput) {
      state.showInputPanel();
      inputPanel.setText(prefillInput);
    }
  }

  function openNodeShell(nodeId: string): void {
    const node = agentNode(nodeId);
    if (!node) return;
    withNodeCwd(node, (cwd) =>
      new OpenNodeShellCommand((profile) => void openOrBridge(profile), {
        name: shellSessionName(editorModel.definition.name, node),
        shell: nodeShell(node),
        cwd,
      }).execute(),
    );
  }

  function openNodeCli(nodeId: string): void {
    const node = agentNode(nodeId);
    if (!node) return;
    withNodeCwd(node, (cwd) => {
      const prompt = renderNodePrompt(node, editorRun(), state.roles);
      const spec = {
        name: cliSessionName(editorModel.definition.name, node),
        shell: nodeShell(node),
        cwd,
        kind: node.config.kind,
        permission: node.config.permission ?? 'readonly',
        prompt,
        resumeId: nodeResumeId(node),
      };
      // 先試本機直連送到 Terminal（連同預填提示）；退回本地時才走原本的 OpenNodeCliCommand。
      const preferBridge =
        state.integrationSettings?.localBridge.enabled &&
        state.integrationSettings.localBridge.preferTerminalForHandoff;
      if (preferBridge) {
        const profile: ConnectionProfile = {
          type: spec.kind,
          name: spec.name,
          cwd: spec.cwd,
          baseShell: spec.shell,
          startupCommand: cliStartupCommand(spec.kind, spec.permission, spec.resumeId),
        };
        void openOrBridge(profile, prompt);
        return;
      }
      new OpenNodeCliCommand((profile) => void createSession(profile), state, inputPanel, spec).execute();
    });
  }

  /** 這個節點跑過的話就接續它那段對話；換了一支 CLI 就接不上了。*/
  function nodeResumeId(node: AgentNode): string | undefined {
    const sessionId = editorRun()?.nodes[node.id]?.sessionId;
    const session = state.sessions.find((s) => s.id === sessionId);
    return session?.agentKind === node.config.kind ? session.agentSessionId : undefined;
  }

  function copyNodePrompt(nodeId: string): void {
    const node = agentNode(nodeId);
    if (!node) return;
    void new CopyNodePromptCommand(
      clipboard,
      renderNodePrompt(node, editorRun(), state.roles),
    ).execute();
  }

  /** 畫布上的「接手」：節點的工作階段本身知道是哪一支 CLI、哪一段對話。*/
  function takeOver(sessionId: string): void {
    const session = state.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    new TakeOverCommand((profile) => void openOrBridge(profile), session).execute();
  }

  const saveWorkflow = new SaveWorkflowCommand(
    api,
    editorModel,
    (messages) => editorView.showErrors(messages),
    refreshWorkflows,
    () => state.roles,
  );

  $<HTMLButtonElement>('btn-workflow-edit').addEventListener('click', () =>
    new OpenEditorCommand(state, editorModel).execute(),
  );

  function syncView(): void {
    const editing = state.view === 'editor';
    const browsingRoles = state.view === 'roles';
    terminalArea.classList.toggle('editing', editing);
    app.classList.toggle('browsing-roles', browsingRoles);
    editorEl.hidden = !editing;
    roleBrowserEl.hidden = !browsingRoles;
    openCanvas.hidden = editing;
    if (browsingRoles) openRoles.setAttribute('aria-current', 'page');
    else openRoles.removeAttribute('aria-current');
  }

  new WorkflowListView(
    $<HTMLUListElement>('workflow-list'),
    state,
    (runId, approved) => void new ResumeWorkflowCommand(api, runId, approved).execute(),
    (run) => void new CancelWorkflowCommand(api, confirmRemove, run).execute(),
    // 節點那一列點下去就是切換工作階段，跟點右側清單是同一件事。
    (sessionId) => new SelectSessionCommand(state, sessionId).execute(),
  );

  state.subscribe(syncView);
  state.subscribe(() => {
    workflowDialog.setBillingMode(state.cliAuth?.claude.mode ?? 'unknown');
  });
  state.showEditor();
  api.onWorkflowChanged((runs) => state.setRuns(runs));
  void api.workflowRuns().then((runs) => state.setRuns(runs));
  void refreshWorkflows();
}
