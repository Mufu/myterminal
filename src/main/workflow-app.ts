import { join } from 'node:path';
import { startApp } from './start-app';
import { registerWorkflowIpc } from './workflow/workflow-ipc';
import { WorkflowService, fileRunStore, lazyCheckpointSaver } from './workflow/workflow-service';
import { fileWorkflowStore } from './workflow/workflow-store';

const { userData, manager, runners, roles, getWebContents } = startApp('workflow', __dirname);
const workflows = new WorkflowService({
  runnerFactory: runners,
  sessions: manager,
  checkpointer: lazyCheckpointSaver(join(userData, 'workflow-runs')),
  roles: roles.registry,
  ...fileRunStore(join(userData, 'workflow-runs.json')),
});
const definitions = fileWorkflowStore(join(userData, 'workflows.json'), roles.registry);
registerWorkflowIpc(workflows, definitions, getWebContents);
