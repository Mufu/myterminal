import { homedir } from 'node:os';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import type {
  ConditionRule,
  RunNodeStatus,
  WorkflowDefinition,
  WorkflowNode,
} from '../../shared/workflow';
import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_TIMEOUT_SEC,
  validateWorkflow,
} from '../../shared/workflow';
import { findRoleIn } from '../../shared/roles';
import type { RoleRegistry } from '../role-library';
import { builtinRegistry } from '../role-library';
import { renderTemplate } from '../../shared/template';
import type { AdoptSpec } from '../session-manager';
import type { AgentPermission } from '../../shared/agent';
import type { IAgentRun, IAgentRunnerFactory } from '../agent-runner';
import type { INotionContextProvider } from '../notion/notion-context';
import type { SessionInfo } from '../../shared/session';
import { resolveAgentDirectory, resolveWorkflowRoot } from './workflow-directories';

/**
 * GraphCompiler：把一份 WorkflowDefinition 編譯成真的 LangGraph StateGraph。
 * 這裡沒有自己的排程器 —— 節點之間怎麼走、狀態怎麼合併、中斷之後怎麼接回去，
 * 全部是 LangGraph 的工作，本檔案只負責「定義 -> 圖」這層轉換。
 */

/** 一個節點跑完之後留在狀態裡的東西。sessionId 是 CLI 的，resumeFrom 要用。*/
export interface NodeOutput {
  text: string;
  sessionId?: string;
  ok: boolean;
  costUsd?: number;
  durationMs?: number;
}

const merge = <T>(left: Record<string, T>, right: Record<string, T>): Record<string, T> => ({
  ...left,
  ...right,
});

/**
 * require('@langchain/langgraph') 連著 @langchain/core 一次要 1.6 秒，而開機十之八九
 * 不會馬上跑工作流 —— 所以第一次真的要編譯圖 (或接續) 時才載，載過就留著。
 */
type LangGraph = typeof import('@langchain/langgraph');
let loading: Promise<LangGraph> | undefined;

export function loadLangGraph(): Promise<LangGraph> {
  return (loading ??= import('@langchain/langgraph'));
}

/** 圖的狀態。手寫而不是 typeof Annotation.Root(…).State —— Annotation 要等上面那個載入器。*/
export interface RunGraphState {
  outputs: Record<string, NodeOutput>;
  attempts: Record<string, number>;
  lastPort: Record<string, string>;
  totalCostUsd: number;
}

/** 狀態的合併規則，每次編譯現做 (Annotation 要 LangGraph 載進來才有)。*/
function annotation({ Annotation }: LangGraph) {
  return Annotation.Root({
    outputs: Annotation<Record<string, NodeOutput>>({ reducer: merge, default: () => ({}) }),
    attempts: Annotation<Record<string, number>>({ reducer: merge, default: () => ({}) }),
    lastPort: Annotation<Record<string, string>>({ reducer: merge, default: () => ({}) }),
    totalCostUsd: Annotation<number>({ reducer: (a, b) => a + b, default: () => 0 }),
  });
}

/** 內部出口：沒有任何連線對應得上，router 一律送到 END。*/
const ABORT = '__abort__';

/** approval 節點恢復執行時收到的值 (一定要是物件，見下面 interrupt 那段的註解)。*/
export interface ApprovalAnswer {
  approved: boolean;
}

/** SessionManager 在這裡的樣子：編排層只需要「把執行變成工作階段」這一件事。*/
export interface IWorkflowSessions {
  adoptAgentRun(run: IAgentRun, spec: AdoptSpec): SessionInfo;
}

/** 逾時用的計時器縫線，測試注入假的才不用真的等十分鐘。*/
export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * 節點進度回報。圖的狀態要等超步結束才看得到，但畫面要馬上知道
 * 「哪個節點在跑、開了哪個工作階段」，所以編排層直接回報。
 */
export type NodeReport = (event: {
  nodeId: string;
  status: RunNodeStatus;
  sessionId?: string;
  agentSessionId?: string;
  permission?: AgentPermission;
  costUsd?: number;
  /** CLI 回報的 token 總數 (Codex 只回報這個)。*/
  tokens?: number;
  attempts?: number;
}) => void;

export interface CompileDeps {
  runnerFactory: IAgentRunnerFactory;
  sessions: IWorkflowSessions;
  checkpointer: BaseCheckpointSaver;
  /** 這次執行的用量上限 (估算美元)；沒有 maxTotalCostUsd 就是不限制。*/
  budget: { maxTotalCostUsd?: number };
  /** 啟動參數，樣板裡用 {{params.x}} 取用。*/
  params: Record<string, string>;
  report?: NodeReport;
  timers?: Timers;
  /** 角色從哪裡查；省略就是只有內建那五個。*/
  roles?: RoleRegistry;
  /** 開關 3：Notion 上下文讀取與節點摘要附加（可選，省略時完全離線）。*/
  notion?: INotionContextProvider;
}

/** invoke 的回傳：狀態再加上 LangGraph 中斷時塞進來的那個 key。*/
export type RunResult = RunGraphState & {
  __interrupt__?: Array<{ value?: { question?: string } }>;
};

export interface WorkflowApp {
  invoke(
    input: unknown,
    options: { configurable: { thread_id: string }; recursionLimit: number },
  ): Promise<RunResult>;
}

export interface CompiledWorkflow {
  app: WorkflowApp;
  /** 取消：砍掉正在跑的 CLI，之後輪到的節點一律直接收尾。*/
  cancel(): void;
}

/**
 * 節點名稱是執行時才知道的，LangGraph 的 builder 型別卻是靠 addNode 的回傳值
 * 一層層累積上去的。這裡放掉那層型別（節點函式本身仍然是 RunGraphState 進出）。
 */
type NodeAction = (state: RunGraphState) => Partial<RunGraphState> | Promise<Partial<RunGraphState>>;
interface Builder {
  addNode(key: string, action: NodeAction): Builder;
  addEdge(from: string, to: string): Builder;
  addConditionalEdges(
    from: string,
    router: (state: RunGraphState) => string,
    pathMap: string[],
  ): Builder;
  compile(options: { checkpointer: BaseCheckpointSaver }): WorkflowApp;
}

/** 取消旗標與目前正在跑的執行，compile 出來的每個節點共用同一個。*/
interface Control {
  cancelled: boolean;
  active?: IAgentRun;
  root?: ReturnType<typeof resolveWorkflowRoot>;
}

export async function compile(
  def: WorkflowDefinition,
  deps: CompileDeps,
): Promise<CompiledWorkflow> {
  const errors = validateWorkflow(def, (deps.roles ?? builtinRegistry)());
  if (errors.length > 0) throw new Error(`工作流定義不合法：${errors.join('、')}`);

  const lg = await loadLangGraph();
  const { END, START, StateGraph } = lg;
  const control: Control = { cancelled: false, root: resolveWorkflowRoot(def, deps.params) };
  const graph = new StateGraph(annotation(lg)) as unknown as Builder;

  for (const node of def.nodes) {
    graph.addNode(node.id, action(node, def, deps, control, lg.interrupt));
  }

  for (const node of def.nodes) {
    if (node.type === 'start') {
      graph.addEdge(START, node.id);
      const next = def.edges.find((edge) => edge.from === node.id);
      graph.addEdge(node.id, next?.to ?? END);
      continue;
    }
    if (node.type === 'end') {
      graph.addEdge(node.id, END);
      continue;
    }
    // 有出口的節點：router 只看 lastPort，對不上的出口 (含 ABORT) 就收尾。
    const targets: Record<string, string> = {};
    for (const edge of def.edges) {
      if (edge.from === node.id && edge.port) targets[edge.port] = edge.to;
    }
    const paths = [...new Set([...Object.values(targets), END])];
    graph.addConditionalEdges(node.id, (state) => targets[state.lastPort[node.id]] ?? END, paths);
  }

  return {
    app: graph.compile({ checkpointer: deps.checkpointer }),
    cancel: () => {
      control.cancelled = true;
      control.active?.cancel();
    },
  };
}

function action(
  node: WorkflowNode,
  def: WorkflowDefinition,
  deps: CompileDeps,
  control: Control,
  interrupt: LangGraph['interrupt'],
): NodeAction {
  switch (node.type) {
    case 'start':
    case 'end':
      return () => {
        deps.report?.({ nodeId: node.id, status: 'done' });
        // end 節點留下記號，這樣「有沒有真的走到結束」是狀態裡看得到的事。
        return node.type === 'end' ? { lastPort: { [node.id]: 'done' } } : {};
      };

    case 'condition':
      return (state) => {
        if (control.cancelled) return abort(node.id);
        const text = state.outputs[node.config.source]?.text ?? '';
        deps.report?.({ nodeId: node.id, status: 'done' });
        return { lastPort: { [node.id]: matches(node.config.rule, text) ? 'yes' : 'no' } };
      };

    case 'approval':
      return () => {
        if (control.cancelled) return abort(node.id);
        deps.report?.({ nodeId: node.id, status: 'waiting' });
        // interrupt 會丟出 GraphInterrupt 讓整張圖停在這裡，
        // 之後用 Command({ resume }) 回來時它才會回傳那個值。
        // 回來的值包成物件是必要的：LangGraph 的 mapCommand 用 `if (cmd.resume)`
        // 判斷，直接傳 false 會被當成空的輸入而丟 EmptyInputError。
        const answer = interrupt<{ question: string }, ApprovalAnswer>({
          question: node.config.question,
        });
        deps.report?.({ nodeId: node.id, status: 'done' });
        return { lastPort: { [node.id]: answer.approved ? 'approved' : 'rejected' } };
      };

    case 'agent':
      return (state) => runAgent(node, node.config, def, deps, control, state);
  }
}

/** 取消之後輪到的節點：什麼都不做，走一個沒有連線的出口讓 router 收尾。*/
function abort(id: string): Partial<RunGraphState> {
  return { lastPort: { [id]: ABORT } };
}

async function runAgent(
  node: WorkflowNode,
  config: Extract<WorkflowNode, { type: 'agent' }>['config'],
  def: WorkflowDefinition,
  deps: CompileDeps,
  control: Control,
  state: RunGraphState,
): Promise<Partial<RunGraphState>> {
  if (control.cancelled) return abort(node.id);

  const maxAttempts = config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const attempts = (state.attempts[node.id] ?? 0) + 1;
  if (attempts > maxAttempts) {
    deps.report?.({ nodeId: node.id, status: 'failed' });
    return {
      outputs: { [node.id]: { text: `重試 ${maxAttempts} 次仍未通過`, ok: false } },
      lastPort: { [node.id]: ABORT },
    };
  }

  const needsNotionContext = /\{\{\s*notion\.context\s*\}\}/.test(config.prompt);
  const notionContext =
    needsNotionContext && deps.notion ? await deps.notion.readContext(deps.params) : '';
  const prompt = render(config.prompt, state, deps.params, notionContext);
  deps.report?.({ nodeId: node.id, status: 'running', attempts });
  const cwd = control.root
    ? resolveAgentDirectory(
        control.root,
        renderTemplate(config.cwd ?? '', (head, field) =>
          head === 'params' ? deps.params[field] : field === 'text' ? state.outputs[head]?.text : undefined,
        ),
        `節點 ${node.label}`,
      )
    : render(config.cwd ?? '', state, deps.params).trim() || homedir();

  const permission = config.permission ?? 'readonly';
  const run = deps.runnerFactory(config.kind).start({
    kind: config.kind,
    prompt,
    cwd,
    permission,
    resumeId: config.resumeFrom ? state.outputs[config.resumeFrom]?.sessionId : undefined,
    systemPrompt: config.role
      ? findRoleIn((deps.roles ?? builtinRegistry)(), config.role)?.systemPrompt
      : undefined,
  });
  control.active = run;

  // 這一次執行在畫面上就是一個普通的工作階段，可以切過去看、也可以接手。
  const session = deps.sessions.adoptAgentRun(run, {
    name: `${def.name} · ${node.label}`,
    kind: config.kind,
    prompt,
    cwd,
    permission,
  });
  deps.report?.({ nodeId: node.id, status: 'running', sessionId: session.id, attempts });

  const timeoutSec = config.timeoutSec ?? DEFAULT_TIMEOUT_SEC;
  const outcome = await waitForResult(run, timeoutSec, deps.timers ?? realTimers);
  control.active = undefined;

  const cost = outcome.costUsd ?? 0;
  const cap = deps.budget.maxTotalCostUsd;
  const overBudget = cap !== undefined && state.totalCostUsd + cost > cap;
  const ok = outcome.ok && !overBudget;
  deps.report?.({
    nodeId: node.id,
    status: ok ? 'done' : 'failed',
    sessionId: session.id,
    agentSessionId: outcome.sessionId,
    permission,
    costUsd: outcome.costUsd,
    tokens: outcome.tokens,
    attempts,
  });

  const finalText = overBudget ? `超出這次執行的用量上限 (估算 $${cap})` : outcome.text;
  if (deps.notion && !control.cancelled) {
    await deps.notion.appendNodeOutput(deps.params, {
      workflowName: def.name,
      nodeLabel: node.label,
      kind: config.kind,
      attempts,
      ok,
      text: finalText,
    });
  }

  return {
    outputs: {
      [node.id]: {
        text: finalText,
        sessionId: outcome.sessionId,
        ok,
        costUsd: outcome.costUsd,
        durationMs: outcome.durationMs,
      },
    },
    attempts: { [node.id]: attempts },
    lastPort: { [node.id]: overBudget ? ABORT : ok ? 'ok' : 'fail' },
    totalCostUsd: cost,
  };
}

interface Outcome {
  ok: boolean;
  text: string;
  sessionId?: string;
  costUsd?: number;
  /** token 總數；畫面上只寫總數，所以進到這裡就壓成一個數字。*/
  tokens?: number;
  durationMs?: number;
}

/** 等 CLI 回報結果；超時就取消執行並當成失敗。*/
function waitForResult(run: IAgentRun, timeoutSec: number, timers: Timers): Promise<Outcome> {
  return new Promise((resolve) => {
    let settled = false;
    let handle: unknown;
    const finish = (outcome: Outcome): void => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(handle);
      resolve(outcome);
    };
    handle = timers.setTimeout(() => {
      if (settled) return;
      run.cancel();
      finish({ ok: false, text: `超過 ${timeoutSec} 秒還沒有結果` });
    }, timeoutSec * 1000);

    run.onEvent((event) => {
      if (event.type === 'result') {
        finish({
          ok: event.ok,
          text: event.text,
          sessionId: event.sessionId,
          costUsd: event.costUsd,
          tokens: event.tokens?.total,
          durationMs: event.durationMs,
        });
      } else if (event.type === 'error') {
        finish({ ok: false, text: event.message });
      }
    });
  });
}

/** 提示樣板：{{節點id.text}} 代入上游輸出，{{params.x}} 代入啟動參數，{{notion.context}} 代入 Notion 頁面內容。*/
export function render(
  template: string,
  state: RunGraphState,
  params: Record<string, string>,
  notionContext = '',
): string {
  return renderTemplate(template, (head, field) => {
    // 執行時代不出來的一律是空字串 —— 把 {{…}} 原樣送給 CLI 更難懂。
    if (head === 'params') return params[field] ?? '';
    if (head === 'notion' && field === 'context') return notionContext;
    if (field === 'text') return state.outputs[head]?.text ?? '';
    return undefined;
  });
}

export function matches(rule: ConditionRule, text: string): boolean {
  if (rule.type === 'regex') return new RegExp(rule.pattern).test(text);
  const lines = text.trimEnd().split('\n');
  return (lines.at(-1) ?? '').trim() === rule.value;
}

/**
 * 這次執行算不算成功：有走到 end 節點就是成功，
 * 人按了「退回」是 rejected (不是壞掉，所以沒有原因)，
 * 其他情況 (節點失敗、重試用完、超出預算、取消) 都要給一句原因。
 */
export function runOutcome(
  def: WorkflowDefinition,
  state: RunGraphState,
): { ok: boolean; rejected?: boolean; error?: string } {
  if (def.nodes.some((node) => node.type === 'end' && state.lastPort[node.id] !== undefined)) {
    return { ok: true };
  }
  const rejected = def.nodes.find(
    (node) => node.type === 'approval' && state.lastPort[node.id] === 'rejected',
  );
  if (rejected) return { ok: false, rejected: true };

  const failed = def.nodes.filter((node) => state.outputs[node.id]?.ok === false).at(-1);
  if (failed) return { ok: false, error: `${failed.label}：${state.outputs[failed.id].text}` };
  return { ok: false, error: '工作流沒有走到結束節點' };
}
