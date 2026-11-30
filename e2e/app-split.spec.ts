import { expect, test } from '@playwright/test';
import type { WorkflowDefinition } from '../src/shared/workflow';
import { activeRows, freshUserData, launchApp } from './helpers';
import { join } from 'node:path';

const approvalWorkflow: WorkflowDefinition = {
  version: 1,
  id: 'local-approval',
  name: '獨立工作流',
  params: [],
  nodes: [
    { id: 'start', type: 'start', label: '開始', position: { x: 30, y: 150 } },
    { id: 'ask', type: 'approval', label: '批准', position: { x: 240, y: 150 }, config: { question: '繼續嗎？' } },
    { id: 'end', type: 'end', label: '結束', position: { x: 450, y: 150 } },
  ],
  edges: [
    { from: 'start', to: 'ask' },
    { from: 'ask', to: 'end', port: 'approved' },
  ],
};

test('Terminal 和工作流程式可以同時運作，各自處理終端與流程', async () => {
  test.setTimeout(100_000);
  const terminalData = freshUserData('split-app-terminal');
  const workflowData = freshUserData('split-app-workflow');
  const terminal = await launchApp(terminalData, { MYTERMINAL_LOG_DIR: join(terminalData, 'logs') });
  try {
    const workflow = await launchApp(workflowData, { MYTERMINAL_LOG_DIR: join(workflowData, 'logs') }, 'workflow');
    try {
      await expect(terminal.window.locator('#workflow-editor')).toHaveCount(0);
      const workflowEndpoint = terminal.window.evaluate(() => globalThis.window.myterminal.listWorkflows());
      await expect(workflowEndpoint).rejects.toThrow(/No handler registered/);
      await terminal.window.click('#btn-quick-launch');
      await terminal.window.click('[data-launch="powershell"]');
      await expect(activeRows(terminal.window)).toContainText('PS ', { timeout: 25_000 });

      await expect(workflow.window.locator('#workflow-editor')).toBeVisible();
      await expect(workflow.window.locator('#btn-quick-launch')).toBeHidden();
      await expect(workflow.window.locator('#session-list .session-item')).toHaveCount(0);
      const runId = await workflow.window.evaluate(async (definition) => {
        const api = globalThis.window.myterminal;
        await api.saveWorkflow(definition);
        return api.startWorkflow(definition.id, {});
      }, approvalWorkflow);
      await expect(workflow.window.locator('#workflow-list')).toContainText('繼續嗎？', { timeout: 25_000 });
      await workflow.window.evaluate((id) => globalThis.window.myterminal.resumeWorkflow(id, true), runId);
      await expect(workflow.window.locator('#workflow-list')).toContainText('完成');
    } finally {
      await workflow.app.close();
    }
    await expect(activeRows(terminal.window)).toContainText('PS ');
  } finally {
    await terminal.app.close();
  }
});
