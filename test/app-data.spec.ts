import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appDataDirectory } from '../src/main/app-data';

let appData: string;
let legacy: string;

beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), 'myterminal-app-data-'));
  legacy = appDataDirectory('terminal', appData, '');
});

afterEach(() => rmSync(appData, { recursive: true, force: true }));

it('首次啟動複製工作流與接續資料，之後各自儲存', () => {
  writeFileSync(join(legacy, 'workflows.json'), 'old workflow');
  writeFileSync(join(legacy, 'workflow-runs.json'), 'old run list');
  writeFileSync(join(legacy, 'profiles.json'), 'terminal profiles');
  mkdirSync(join(legacy, 'workflow-runs'));
  writeFileSync(join(legacy, 'workflow-runs', 'run.json'), 'checkpoint');

  const workflow = appDataDirectory('workflow', appData, '');
  expect(workflow).toBe(join(appData, 'myterminal-workflow'));
  expect(readFileSync(join(workflow, 'workflow-runs', 'run.json'), 'utf8')).toBe('checkpoint');
  expect(readFileSync(join(workflow, 'workflow-runs.json'), 'utf8')).toBe('old run list');
  expect(existsSync(join(workflow, 'profiles.json'))).toBe(false);
  expect(readFileSync(join(workflow, 'workflows.json'), 'utf8')).toBe('old workflow');

  writeFileSync(join(workflow, 'workflows.json'), 'new workflow');
  appDataDirectory('workflow', appData, '');
  expect(readFileSync(join(workflow, 'workflows.json'), 'utf8')).toBe('new workflow');
  expect(readFileSync(join(legacy, 'workflows.json'), 'utf8')).toBe('old workflow');
});

it('指定 user-data-dir 時使用指定路徑，略過首次匯入', () => {
  writeFileSync(join(legacy, 'workflows.json'), 'old workflow');
  const override = join(appData, 'isolated');
  expect(appDataDirectory('workflow', appData, override)).toBe(override);
  expect(existsSync(join(override, 'workflows.json'))).toBe(false);
});
