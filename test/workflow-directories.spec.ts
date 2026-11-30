import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MemorySaver } from '@langchain/langgraph';
import type { WorkflowDefinition } from '../src/shared/workflow';
import { workflowRunParams } from '../src/shared/workflow';
import { compile } from '../src/main/workflow/graph-compiler';
import { agentResult, FakeSessions, ScriptedRunner } from './fakes/fake-workflow';
import {
  resolveAgentDirectory,
  resolveManualDirectory,
  resolveWorkflowRoot,
  validateWorkflowDirectories,
} from '../src/main/workflow/workflow-directories';

let workspace: string;
let root: string;
let outside: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'myterminal-root-'));
  root = join(workspace, 'project');
  outside = join(workspace, 'project-other');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(outside);
});

afterEach(() => rmSync(workspace, { recursive: true, force: true }));

function workflow(rootDir: string, cwd: string): WorkflowDefinition {
  const position = { x: 0, y: 0 };
  return {
    version: 1,
    id: 'root',
    name: '工作目錄',
    nodes: [
      { type: 'start', id: 'start', label: '開始', position, config: { rootDir } },
      { type: 'agent', id: 'worker', label: '測試', position, config: { kind: 'claude', prompt: '檢查', cwd } },
      { type: 'end', id: 'end', label: '結束', position },
    ],
    edges: [{ from: 'start', to: 'worker' }, { from: 'worker', to: 'end', port: 'ok' }],
  };
}

it('Agent 可使用根目錄或其現有子資料夾', () => {
  expect(resolveManualDirectory(root, '')).toBe(realpathSync.native(root));
  expect(resolveManualDirectory(root, 'src')).toBe(realpathSync.native(join(root, 'src')));
});

it('拒絕相似名稱的鄰近目錄、走出根目錄的相對路徑與連到外部的目錄連結', () => {
  expect(() => validateWorkflowDirectories(workflow(root, outside))).toThrow('必須在開始節點的根目錄內');
  expect(() => resolveManualDirectory(root, '../project-other')).toThrow('必須在開始節點的根目錄內');
  symlinkSync(outside, join(root, 'link'), 'junction');
  expect(() => validateWorkflowDirectories(workflow(root, 'link'), {})).toThrow('必須在開始節點的根目錄內');
  expect(() => resolveManualDirectory(root, 'link')).toThrow('必須在開始節點的根目錄內');
});

it('以執行參數設定根目錄，待輪到節點時才要求子資料夾存在', () => {
  const definition = workflow('{{params.cwd}}', 'later');
  expect(() => validateWorkflowDirectories(definition, { cwd: root })).not.toThrow();
  const selectedRoot = resolveWorkflowRoot(definition, { cwd: root })!;
  expect(() => resolveAgentDirectory(selectedRoot, 'later', '測試')).toThrow('不存在或不是資料夾');
  mkdirSync(join(root, 'later'));
  expect(resolveAgentDirectory(selectedRoot, 'later', '測試')).toBe(realpathSync.native(join(root, 'later')));
});

it('設定固定根目錄後，可省略未引用的預設工作目錄參數', () => {
  expect(workflowRunParams(workflow(root, 'src')).map((param) => param.name)).toEqual(['task']);
  expect(workflowRunParams(workflow('{{params.cwd}}', 'src')).map((param) => param.name)).toEqual(['task', 'cwd']);
});

it('前一個 Agent 回傳外部路徑時，編排器拒絕啟動下一個 Agent', async () => {
  const definition = workflow(root, 'src');
  definition.nodes.push({
    type: 'agent', id: 'next', label: '下一步', position: { x: 0, y: 0 },
    config: { kind: 'claude', prompt: '執行測試', cwd: '{{worker.text}}' },
  });
  definition.edges[1].to = 'next';
  definition.edges.push({ from: 'next', to: 'end', port: 'ok' });
  const runner = new ScriptedRunner(() => agentResult({ text: outside }));
  const compiled = await compile(definition, {
    params: {},
    runnerFactory: () => runner,
    sessions: new FakeSessions(),
    checkpointer: new MemorySaver(),
    budget: {},
  });
  await expect(compiled.app.invoke({}, {
    configurable: { thread_id: 'rooted-agent' },
    recursionLimit: 20,
  })).rejects.toThrow('必須在開始節點的根目錄內');
  expect(runner.tasks.map((task) => task.cwd)).toEqual([realpathSync.native(join(root, 'src'))]);
});
