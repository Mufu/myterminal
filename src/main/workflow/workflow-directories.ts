import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { renderTemplate } from '../../shared/template';
import type { WorkflowDefinition } from '../../shared/workflow';
import { workflowRoot } from '../../shared/workflow';

interface RootDirectory {
  path: string;
  actual: string;
}

function absoluteRoot(value: string): string {
  if (value.includes('{{')) throw new Error('開始節點的根目錄還有未填寫的參數');
  if (!isAbsolute(value) || (process.platform === 'win32' && /^[\\/](?![\\/])/.test(value))) {
    throw new Error('開始節點的根目錄必須是完整路徑');
  }
  return resolve(value);
}

function directory(path: string, label: string): string {
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`${label}不存在或不是資料夾：${path}`);
  return realpathSync.native(path);
}

function inside(root: string, path: string): boolean {
  const delta = relative(root, path);
  return delta !== '..' && !delta.startsWith(`..${sep}`) && !isAbsolute(delta);
}

function targetDirectory(root: RootDirectory, cwd: string, label: string): string {
  if (cwd.includes('{{')) throw new Error(`${label}的工作目錄還有未填寫的參數`);
  const target = resolve(root.path, cwd);
  if (!inside(root.path, target) && !inside(root.actual, target)) {
    throw new Error(`${label}的工作目錄必須在開始節點的根目錄內：${target}`);
  }
  return target;
}

function readRoot(root: string): RootDirectory {
  const path = absoluteRoot(root.trim());
  return { path, actual: directory(path, '開始節點的根目錄') };
}

export function resolveAgentDirectory(root: RootDirectory, cwd: string, label: string): string {
  const path = targetDirectory(root, cwd.trim(), label);
  const actual = directory(path, `${label}的工作目錄`);
  if (!inside(root.actual, actual)) {
    throw new Error(`${label}的工作目錄必須在開始節點的根目錄內：${actual}`);
  }
  return actual;
}

export function resolveManualDirectory(root: string, cwd: string): string {
  return resolveAgentDirectory(readRoot(root), cwd, 'Agent');
}

function fillDirectory(template: string, params: Record<string, string>): string {
  return renderTemplate(template, (head, field) => head === 'params' ? params[field] : undefined).trim();
}

export function resolveWorkflowRoot(def: WorkflowDefinition, params: Record<string, string>): RootDirectory | undefined {
  const template = workflowRoot(def);
  return template === undefined ? undefined : readRoot(fillDirectory(template, params));
}

/** 存檔先檢查可確定的路徑，執行前再驗證已存在的根目錄與子目錄。 */
export function validateWorkflowDirectories(def: WorkflowDefinition, params?: Record<string, string>): void {
  const template = workflowRoot(def);
  if (template === undefined) return;
  if (!params && template.includes('{{')) return;
  const path = absoluteRoot(fillDirectory(template, params ?? {}));
  const root = params ? readRoot(path) : { path, actual: path };
  for (const node of def.nodes) {
    if (node.type !== 'agent') continue;
    const cwd = fillDirectory(node.config.cwd ?? '', params ?? {});
    if (cwd.includes('{{')) continue;
    const label = `節點 ${node.label}`;
    const target = targetDirectory(root, cwd, label);
    // 有些資料夾會由前置節點建立，輪到該節點時再要求存在。
    if (params && existsSync(target)) resolveAgentDirectory(root, cwd, label);
  }
}
