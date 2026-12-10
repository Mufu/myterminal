import type { ApiProvider, CliAuthSetting, CliId } from '../shared/cli-auth';
import { OPENCODE_FREE_MODEL, OPENCODE_FREE_PROVIDER } from '../shared/cli-auth';
import type { BaseShell } from '../shared/profile';
import type { CliAuthStore } from './cli-auth-store';
import type { IntegrationStore } from './integration-store';
import type { CliInjection, CliSecrets } from './shell-factory';
import { mergeWslenv } from './shell-factory';

/**
 * OpenCode 的金鑰要放進哪個環境變數。這是 opencode 內建的 models.dev 註冊表裡
 * 那一家的 env 名稱；google 那家吃三個名字 (GOOGLE_API_KEY /
 * GOOGLE_GENERATIVE_AI_API_KEY / GEMINI_API_KEY)，但真正被 AI SDK 讀走的是
 * GOOGLE_GENERATIVE_AI_API_KEY，所以設這一個最保險。
 */
const PROVIDER_ENV: Partial<Record<ApiProvider, string>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_GENERATIVE_AI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  // opencode 自家的免費模型不必金鑰，所以沒有對應的環境變數。
};

/** Windows 的環境變數不會自動進 WSL，要列在 WSLENV 裡才會被帶過去。*/
export const MUSE_WSLENV = 'META_API_KEY/u';
export const AGY_WSLENV = 'GEMINI_API_KEY/u';
export const NOTION_WSLENV = 'NOTION_TOKEN/u';

/**
 * 一支 CLI 的工作階段要帶什麼環境變數進去。
 *
 * 選「登入」時什麼都不注入 —— Muse 特別要注意 META_API_KEY 的優先度高過帳號
 * 登入，留著會變成「以為在用訂閱，其實在刷 API 帳單」。
 */
export function cliInjection(
  id: CliId,
  setting: CliAuthSetting,
  key: string | undefined,
  baseShell: BaseShell,
): CliInjection {
  const secret = setting.mode === 'apiKey' && key ? key : undefined;

  switch (id) {
    case 'claude':
      return { env: secret ? { ANTHROPIC_API_KEY: secret } : {} };

    case 'codex':
      // codex 0.142 直接讀 OPENAI_API_KEY，但 ~/.codex/auth.json 裡的 ChatGPT
      // 登入優先；要用金鑰的人得先 codex logout (README 有寫)。
      return { env: secret ? { OPENAI_API_KEY: secret } : {} };

    case 'agy': {
      if (!secret) return { env: {} };
      const env: Record<string, string> = { GEMINI_API_KEY: secret };
      if (baseShell === 'wsl') env.WSLENV = AGY_WSLENV;
      return { env };
    }

    case 'muse': {
      if (!secret) return { env: {} };
      const env: Record<string, string> = { META_API_KEY: secret };
      // Windows 上是原生執行，環境變數直接就看得到；跑在 WSL 裡才需要 WSLENV。
      if (baseShell === 'wsl') env.WSLENV = MUSE_WSLENV;
      return { env };
    }

    case 'opencode': {
      const { provider } = setting;
      // 免費模型那一家不必填型號，沒填就用實測跑得起來的那一個。
      const name =
        setting.model?.trim() ||
        (provider === OPENCODE_FREE_PROVIDER ? OPENCODE_FREE_MODEL : undefined);
      const model = provider && name ? `${provider}/${name}` : undefined;
      const envName = provider ? PROVIDER_ENV[provider] : undefined;
      return {
        env: secret && envName ? { [envName]: secret } : {},
        startupCommand: model ? `opencode -m ${model}` : undefined,
        model,
      };
    }
  }
}

export type ExtraCliEnv = (baseShell: BaseShell) => Record<string, string>;

/**
 * 開關 3 設為 mcp-env 時，替五支 CLI 注入 NOTION_TOKEN（WSL 另併入 WSLENV），
 * 讓已設定 Notion MCP Server 的 CLI 能主動讀寫共享白板。
 */
export function notionMcpEnv(integrations: IntegrationStore): ExtraCliEnv {
  return (baseShell) => {
    const { notionAgentContext } = integrations.get();
    if (!notionAgentContext.enabled || notionAgentContext.mode !== 'mcp-env') return {};
    const token = integrations.notionToken();
    if (!token) return {};
    const env: Record<string, string> = { NOTION_TOKEN: token };
    if (baseShell === 'wsl') env.WSLENV = NOTION_WSLENV;
    return env;
  };
}

/** 正式環境的縫線：設定與金鑰都從 CliAuthStore 拿，必要時疊上整合環境變數。*/
export function cliSecrets(store: CliAuthStore, extraEnv?: ExtraCliEnv): CliSecrets {
  return (id, baseShell) => {
    const base = cliInjection(id, store.get(id), store.secretFor(id), baseShell);
    if (!extraEnv) return base;
    const extra = extraEnv(baseShell);
    const keys = Object.keys(extra);
    if (keys.length === 0) return base;
    const env = { ...base.env };
    for (const [key, value] of Object.entries(extra)) {
      if (key === 'WSLENV') env.WSLENV = mergeWslenv(env.WSLENV, value);
      else env[key] = value;
    }
    return { ...base, env };
  };
}
