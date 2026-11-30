import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AppKind } from '../shared/api';

const WORKFLOW_DATA = ['workflows.json', 'workflow-runs.json', 'workflow-runs', 'cli-auth.json', 'settings.json', 'roles'];

export function appDataDirectory(kind: AppKind, appData: string, override: string): string {
  const terminalData = join(appData, 'myterminal');
  const directory = override ? resolve(override) : kind === 'terminal'
    ? terminalData : join(appData, 'myterminal-workflow');
  mkdirSync(directory, { recursive: true });
  if (kind === 'workflow' && !override) importWorkflowData(terminalData, directory);
  return directory;
}

function importWorkflowData(source: string, destination: string): void {
  const marker = join(destination, '.legacy-workflow-imported');
  if (existsSync(marker)) return;
  try {
    // 匯入可重試，避免第一次開啟時覆蓋目標程式已經寫過的設定。
    for (const name of WORKFLOW_DATA) {
      const from = join(source, name);
      if (existsSync(from)) cpSync(from, join(destination, name), { recursive: true, force: false });
    }
    writeFileSync(marker, '');
  } catch (error) {
    console.error('[workflow] 匯入既有資料失敗', error);
  }
}
