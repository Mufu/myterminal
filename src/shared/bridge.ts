import type { ConnectionProfile } from './profile';
import type { RunState, WorkflowInfo } from './workflow';

/**
 * Windows Named Pipe 本機直連協定（層級 1 / 方案 A 即時層）。
 * 設計規格見 docs/NOTION-INTEGRATION.md 第 5 節。
 */

export type BridgeTarget = 'terminal' | 'workflow';

export type BridgeMethod =
  | 'ping'
  | 'terminal.openSession'
  | 'terminal.focus'
  | 'workflow.list'
  | 'workflow.start'
  | 'workflow.runs'
  | 'workflow.resume';

export type BridgeErrorCode =
  | 'UNAVAILABLE'
  | 'INVALID_PARAMS'
  | 'NOT_FOUND'
  | 'REJECTED'
  | 'INTERNAL';

export interface BridgeRequest {
  v: 1;
  id: string;
  method: BridgeMethod;
  params?: unknown;
}

export interface BridgeResponse {
  v: 1;
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: BridgeErrorCode; message: string };
}

export interface BridgePingResult {
  appKind: BridgeTarget;
  version: string;
  pid: number;
}

export interface BridgeOpenSessionParams {
  profile: ConnectionProfile;
  prefillInput?: string;
  focusWindow?: boolean;
}

export interface BridgeOpenSessionResult {
  sessionId: string;
}

export interface BridgeFocusParams {
  sessionId?: string;
}

export interface BridgeStartWorkflowParams {
  workflowId: string;
  params: Record<string, string>;
  maxTotalCostUsd?: number;
  focusWindow?: boolean;
}

export interface BridgeStartWorkflowResult {
  runId: string;
}

export interface BridgeResumeWorkflowParams {
  runId: string;
  approved: boolean;
}

export interface BridgeWorkflowListResult {
  workflows: WorkflowInfo[];
}

export interface BridgeWorkflowRunsResult {
  runs: RunState[];
}

/** renderer 查詢本機直連狀態的形狀。 */
export interface LocalBridgeStatus {
  enabled: boolean;
  peerOnline: boolean;
  peerVersion?: string;
}

/** Workflow 端嘗試把終端／接手送到 Terminal 的回傳。 */
export interface SendToTerminalResult {
  delivered: 'terminal' | 'local';
  sessionId?: string;
}
