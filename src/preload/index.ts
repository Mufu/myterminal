import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';
import type { MyTerminalApi } from '../shared/api';

/**
 * 唯一的信任邊界：renderer 只看得到這份白名單 API，
 * 拿不到 ipcRenderer 也拿不到 Node。
 */
const api: MyTerminalApi = {
  appKind: process.argv.includes('--myterminal-app=workflow') ? 'workflow' : 'terminal',
  createSession: (profile, cols, rows) =>
    ipcRenderer.invoke(IPC.createSession, { profile, cols, rows }),
  write: (id, data) => ipcRenderer.invoke(IPC.write, { id, data }),
  resize: (id, cols, rows) => ipcRenderer.invoke(IPC.resize, { id, cols, rows }),
  close: (id) => ipcRenderer.invoke(IPC.close, id),
  list: () => ipcRenderer.invoke(IPC.list),
  startLog: (id) => ipcRenderer.invoke(IPC.startLog, id),
  stopLog: (id) => ipcRenderer.invoke(IPC.stopLog, id),
  connectionDirectory: (request) => ipcRenderer.invoke(IPC.connectionDirectory, request),
  pickConnectionDirectory: (defaultPath) => ipcRenderer.invoke(IPC.pickConnectionDirectory, defaultPath),
  readClipboardText: () => ipcRenderer.invoke(IPC.readClipboardText),
  writeClipboardText: (text) => ipcRenderer.invoke(IPC.writeClipboardText, text),

  listProfiles: () => ipcRenderer.invoke(IPC.listProfiles),
  saveProfile: (profile) => ipcRenderer.invoke(IPC.saveProfile, profile),
  removeProfile: (name) => ipcRenderer.invoke(IPC.removeProfile, name),

  listWorkflows: () => ipcRenderer.invoke(IPC.listWorkflows),
  getWorkflow: (id) => ipcRenderer.invoke(IPC.getWorkflow, id),
  saveWorkflow: (definition) => ipcRenderer.invoke(IPC.saveWorkflow, definition),
  deleteWorkflow: (id) => ipcRenderer.invoke(IPC.deleteWorkflow, id),
  startWorkflow: (workflowId, params, maxTotalCostUsd) =>
    ipcRenderer.invoke(IPC.startWorkflow, { workflowId, params, maxTotalCostUsd }),
  resumeWorkflow: (runId, approved) =>
    ipcRenderer.invoke(IPC.resumeWorkflow, { runId, approved }),
  cancelWorkflow: (runId) => ipcRenderer.invoke(IPC.cancelWorkflow, runId),
  workflowRuns: () => ipcRenderer.invoke(IPC.workflowRuns),
  resolveWorkflowDirectory: (root, cwd) => ipcRenderer.invoke(IPC.resolveWorkflowDirectory, { root, cwd }),
  cliAuth: () => ipcRenderer.invoke(IPC.cliAuth),
  cliRefresh: () => ipcRenderer.invoke(IPC.cliRefresh),
  cliSettings: () => ipcRenderer.invoke(IPC.cliSettings),
  saveCliSetting: (request) => ipcRenderer.invoke(IPC.saveCliSetting, request),
  clearCliKey: (id) => ipcRenderer.invoke(IPC.clearCliKey, id),
  cliLogin: (id) => ipcRenderer.invoke(IPC.cliLogin, id),

  listRoles: () => ipcRenderer.invoke(IPC.rolesList),
  rescanRoles: () => ipcRenderer.invoke(IPC.rolesRescan),
  setRolesDir: (dir) => ipcRenderer.invoke(IPC.rolesSetDir, { dir }),
  pickRolesDir: () => ipcRenderer.invoke(IPC.rolesPickDir),

  askAssistant: (question, context) => ipcRenderer.invoke(IPC.assistantAsk, { question, context }),
  resetAssistant: () => ipcRenderer.invoke(IPC.assistantReset),
  cancelAssistant: () => ipcRenderer.invoke(IPC.assistantCancel),

  integrationSettings: () => ipcRenderer.invoke(IPC.integrationsGet),
  saveIntegrationSettings: (request) => ipcRenderer.invoke(IPC.integrationsSave, request),
  testNotionConnection: (request) => ipcRenderer.invoke(IPC.integrationsTestNotion, request),
  notionTasks: () => ipcRenderer.invoke(IPC.notionTasks),
  refreshNotionTasks: () => ipcRenderer.invoke(IPC.notionRefresh),
  markNotionTaskDone: (pageId, summary) =>
    ipcRenderer.invoke(IPC.notionMarkDone, { pageId, summary }),
  openNotionUrl: (url) => ipcRenderer.invoke(IPC.notionOpenUrl, url),

  bridgeStatus: () => ipcRenderer.invoke(IPC.bridgeStatus),
  bridgeSendToTerminal: (request) => ipcRenderer.invoke(IPC.bridgeSendToTerminal, request),
  bridgeListWorkflows: () => ipcRenderer.invoke(IPC.bridgeListWorkflows),
  bridgeStartWorkflow: (request) => ipcRenderer.invoke(IPC.bridgeStartWorkflow, request),

  onData: (listener) => void ipcRenderer.on(IPC.data, (_e, payload) => listener(payload)),
  onExit: (listener) => void ipcRenderer.on(IPC.exit, (_e, payload) => listener(payload)),
  onSessionsChanged: (listener) =>
    void ipcRenderer.on(IPC.sessionsChanged, (_e, payload) => listener(payload)),
  onProfilesChanged: (listener) =>
    void ipcRenderer.on(IPC.profilesChanged, (_e, payload) => listener(payload)),
  onWorkflowChanged: (listener) =>
    void ipcRenderer.on(IPC.workflowChanged, (_e, payload) => listener(payload)),
  onCliAuthChanged: (listener) =>
    void ipcRenderer.on(IPC.cliAuthChanged, (_e, payload) => listener(payload)),
  onAssistantEvent: (listener) =>
    void ipcRenderer.on(IPC.assistantEvent, (_e, payload) => listener(payload)),
  onIntegrationsChanged: (listener) =>
    void ipcRenderer.on(IPC.integrationsChanged, (_e, payload) => listener(payload)),
  onNotionTasksChanged: (listener) =>
    void ipcRenderer.on(IPC.notionTasksChanged, (_e, payload) => listener(payload)),
  onNotionStatusChanged: (listener) =>
    void ipcRenderer.on(IPC.notionStatusChanged, (_e, payload) => listener(payload)),
  onBridgeSessionOpened: (listener) =>
    void ipcRenderer.on(IPC.bridgeSessionOpened, (_e, payload) => listener(payload)),
  onBridgeFocusSession: (listener) =>
    void ipcRenderer.on(IPC.bridgeFocusSession, (_e, payload) => listener(payload)),
};

contextBridge.exposeInMainWorld('myterminal', api);
