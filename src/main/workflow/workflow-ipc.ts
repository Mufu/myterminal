import { ipcMain, type WebContents } from 'electron';
import { IPC } from '../../shared/ipc';
import type { ResumeWorkflowRequest, StartWorkflowRequest } from '../../shared/ipc';
import type { WorkflowDefinition } from '../../shared/workflow';
import { validateRunParams, workflowRunParams } from '../../shared/workflow';
import { resolveManualDirectory } from './workflow-directories';
import { findWorkflow, listWorkflows } from './catalog';
import type { WorkflowService } from './workflow-service';
import type { WorkflowStore } from './workflow-store';

export function registerWorkflowIpc(
  workflows: WorkflowService,
  definitions: WorkflowStore,
  getWebContents: () => WebContents | null,
): void {
  workflows.on('changed', (runs) => getWebContents()?.send(IPC.workflowChanged, runs));
  ipcMain.handle(IPC.listWorkflows, () => listWorkflows(definitions));
  ipcMain.handle(IPC.getWorkflow, (_e, id: string) => findWorkflow(id, definitions));
  ipcMain.handle(IPC.saveWorkflow, (_e, definition: WorkflowDefinition) => definitions.save(definition));
  ipcMain.handle(IPC.deleteWorkflow, (_e, id: string) => definitions.remove(id));
  ipcMain.handle(IPC.startWorkflow, (_e, req: StartWorkflowRequest) => {
    const definition = findWorkflow(req.workflowId, definitions);
    if (!definition) throw new Error(`找不到工作流 ${req.workflowId}`);
    const errors = validateRunParams({ params: workflowRunParams(definition) }, req.params);
    if (errors.length > 0) throw new Error(errors.join('\n'));
    return workflows.start(definition, req.params, { maxTotalCostUsd: req.maxTotalCostUsd });
  });
  ipcMain.handle(IPC.resumeWorkflow, (_e, req: ResumeWorkflowRequest) =>
    workflows.resume(req.runId, { approved: req.approved }),
  );
  ipcMain.handle(IPC.cancelWorkflow, (_e, runId: string) => workflows.cancel(runId));
  ipcMain.handle(IPC.workflowRuns, () => workflows.list());
  ipcMain.handle(IPC.resolveWorkflowDirectory, (_e, { root, cwd }: { root: string; cwd: string }) =>
    resolveManualDirectory(root, cwd),
  );
}
