import { app } from 'electron';
import { join } from 'node:path';
import type {
  BridgeResumeWorkflowParams,
  BridgeStartWorkflowParams,
} from '../shared/bridge';
import { IPC } from '../shared/ipc';
import { validateRunParams, workflowRunParams } from '../shared/workflow';
import { startApp } from './start-app';
import { LocalBridgeController } from './bridge/bridge-controller';
import { registerBridgeIpc } from './bridge/bridge-ipc';
import { BridgeCallError } from './bridge/local-bridge';
import { createNotionContextProvider } from './notion/notion-context';
import { NotionSyncService } from './notion/notion-sync-service';
import { findWorkflow, listWorkflows } from './workflow/catalog';
import { registerWorkflowIpc } from './workflow/workflow-ipc';
import { WorkflowService, fileRunStore, lazyCheckpointSaver } from './workflow/workflow-service';
import { fileWorkflowStore } from './workflow/workflow-store';

const {
  userData,
  userDataOverride,
  manager,
  runners,
  roles,
  integrations,
  onIntegrationsUpdated,
  focusWindow,
  getWebContents,
} = startApp('workflow', __dirname);
const workflows = new WorkflowService({
  runnerFactory: runners,
  sessions: manager,
  checkpointer: lazyCheckpointSaver(join(userData, 'workflow-runs')),
  roles: roles.registry,
  notion: createNotionContextProvider(integrations),
  ...fileRunStore(join(userData, 'workflow-runs.json')),
});
const definitions = fileWorkflowStore(join(userData, 'workflows.json'), roles.registry);
registerWorkflowIpc(workflows, definitions, getWebContents);

const notionSync = new NotionSyncService({
  store: integrations,
  workflows,
  findWorkflow: (id) => findWorkflow(id, definitions),
});
notionSync.on('status', (status) => getWebContents()?.send(IPC.notionStatusChanged, status));
onIntegrationsUpdated(() => notionSync.reload());
notionSync.start();

const workflowBridge = new LocalBridgeController(
  'workflow',
  integrations,
  (method, rawParams) => {
    if (method === 'ping') {
      return { appKind: 'workflow', version: app.getVersion(), pid: process.pid };
    }
    if (method === 'workflow.list') {
      return { workflows: listWorkflows(definitions) };
    }
    if (method === 'workflow.runs') {
      return { runs: workflows.list() };
    }
    if (method === 'workflow.start') {
      const req = rawParams as Partial<BridgeStartWorkflowParams> | undefined;
      if (!req?.workflowId || !req.params) {
        throw new BridgeCallError('INVALID_PARAMS', '缺少 workflowId 或啟動參數');
      }
      const definition = findWorkflow(req.workflowId, definitions);
      if (!definition) {
        throw new BridgeCallError('NOT_FOUND', `找不到工作流 ${req.workflowId}`);
      }
      const errors = validateRunParams({ params: workflowRunParams(definition) }, req.params);
      if (errors.length > 0) {
        throw new BridgeCallError('INVALID_PARAMS', errors.join('\n'));
      }
      try {
        const runId = workflows.start(definition, req.params, {
          maxTotalCostUsd: req.maxTotalCostUsd,
        });
        if (req.focusWindow !== false) focusWindow();
        return { runId };
      } catch (error) {
        throw new BridgeCallError(
          'REJECTED',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    if (method === 'workflow.resume') {
      const req = rawParams as Partial<BridgeResumeWorkflowParams> | undefined;
      if (!req?.runId || typeof req.approved !== 'boolean') {
        throw new BridgeCallError('INVALID_PARAMS', '缺少 runId 或 approved');
      }
      workflows.resume(req.runId, { approved: req.approved });
      return { ok: true };
    }
    throw new BridgeCallError('NOT_FOUND', `不支援的本機直連方法：${method}`);
  },
  userDataOverride,
);
registerBridgeIpc(workflowBridge, integrations);
onIntegrationsUpdated(() => void workflowBridge.sync());
void workflowBridge.sync();

app.on('before-quit', () => {
  notionSync.stop();
  void workflowBridge.stop();
});
