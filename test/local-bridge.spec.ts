import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Cipher } from '../src/main/cli-auth-store';
import { IntegrationStore } from '../src/main/integration-store';
import { LocalBridgeController } from '../src/main/bridge/bridge-controller';
import {
  BridgeCallError,
  LocalBridgeClient,
  LocalBridgeServer,
  bridgePipePath,
  sendBridgeRequest,
} from '../src/main/bridge/local-bridge';
import { defaultIntegrationSettings } from '../src/shared/integrations';

const servers: LocalBridgeServer[] = [];
const controllers: LocalBridgeController[] = [];

const fakeCipher: Cipher = {
  encrypt: (plain) => `enc:${plain}`,
  decrypt: (secret) => secret.slice(4),
};

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.stop();
  }
  while (controllers.length > 0) {
    await controllers.pop()?.stop();
  }
});

describe('bridgePipePath', () => {
  it('正式環境與測試隔離環境產生各自獨立的 Windows Named Pipe 路徑', () => {
    expect(bridgePipePath('terminal', '', 'win32')).toBe('\\\\.\\pipe\\myterminal-terminal-v1');
    expect(bridgePipePath('workflow', '', 'win32')).toBe('\\\\.\\pipe\\myterminal-workflow-v1');

    const isolatedA = bridgePipePath('terminal', 'D:/tmp/e2e-a', 'win32');
    const isolatedB = bridgePipePath('terminal', 'D:/tmp/e2e-b', 'win32');
    expect(isolatedA).toMatch(/^\\\\\.\\pipe\\myterminal-[0-9a-f]{12}-terminal-v1$/);
    expect(isolatedA).not.toBe(isolatedB);
  });
});

describe('LocalBridgeServer + LocalBridgeClient', () => {
  it('透過真實 Named Pipe 雙向呼叫 ping 與傳遞 payload', async () => {
    const addr = bridgePipePath('terminal', `test-${randomUUID()}`);
    const received: Array<{ method: string; params: unknown }> = [];
    const server = new LocalBridgeServer(addr, (method, params) => {
      received.push({ method, params });
      if (method === 'ping') return { appKind: 'terminal', version: '0.2.1', pid: 42 };
      if (method === 'terminal.openSession') return { sessionId: 'sess-77' };
      throw new BridgeCallError('NOT_FOUND', `unknown ${method}`);
    });
    servers.push(server);
    expect(await server.start()).toBe(true);

    const client = new LocalBridgeClient(addr, () => true);
    const pong = await client.ping();
    expect(pong).toEqual({
      online: true,
      info: { appKind: 'terminal', version: '0.2.1', pid: 42 },
    });

    const opened = await client.call<{ sessionId: string }>('terminal.openSession', {
      profile: { type: 'powershell', cwd: 'D:/work' },
      prefillInput: 'npm test',
    });
    expect(opened).toEqual({ sessionId: 'sess-77' });
    expect(received[1].params).toMatchObject({ prefillInput: 'npm test' });
  });

  it('遠端回報錯誤時保留 BridgeCallError 錯誤碼與訊息', async () => {
    const addr = bridgePipePath('workflow', `test-${randomUUID()}`);
    const server = new LocalBridgeServer(addr, () => {
      throw new BridgeCallError('REJECTED', '工作目錄不存在');
    });
    servers.push(server);
    await server.start();

    await expect(sendBridgeRequest(addr, 'workflow.start', {})).rejects.toMatchObject({
      code: 'REJECTED',
      message: '工作目錄不存在',
    });
  });

  it('對方未開啟時回報 UNAVAILABLE，開關關閉時不嘗試連線', async () => {
    const addr = bridgePipePath('terminal', `missing-${randomUUID()}`);
    const onlineClient = new LocalBridgeClient(addr, () => true);
    expect(await onlineClient.ping()).toEqual({ online: false });
    await expect(onlineClient.call('terminal.focus')).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });

    const disabledClient = new LocalBridgeClient(addr, () => false);
    expect(await disabledClient.ping()).toEqual({ online: false });
    await expect(disabledClient.call('ping')).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
  });
});

describe('LocalBridgeController', () => {
  it('隨開關 1 動態啟停 Named Pipe，兩端互 ping 與呼叫工作流啟動', async () => {
    let raw: string | null = null;
    const store = new IntegrationStore(
      () => raw,
      (content) => {
        raw = content;
      },
      fakeCipher,
    );
    const scope = `ctrl-${randomUUID()}`;
    const defaults = defaultIntegrationSettings();

    const terminal = new LocalBridgeController(
      'terminal',
      store,
      (method) => {
        if (method === 'ping') return { appKind: 'terminal', version: '0.2.1', pid: 1 };
        return { sessionId: 'term-s1' };
      },
      scope,
    );
    const workflow = new LocalBridgeController(
      'workflow',
      store,
      (method) => {
        if (method === 'ping') return { appKind: 'workflow', version: '0.2.1', pid: 2 };
        if (method === 'workflow.start') return { runId: 'run-99' };
        return {};
      },
      scope,
    );
    controllers.push(terminal, workflow);

    // 預設關閉：不監聽、status 回 enabled: false。
    await terminal.sync();
    await workflow.sync();
    expect(await terminal.status()).toEqual({ enabled: false, peerOnline: false });

    // 開啟開關 1：兩端 sync 後互 ping 皆在線，且能互相呼叫。
    store.save({
      localBridge: { enabled: true, preferTerminalForHandoff: true },
      notionHub: defaults.notionHub,
      notionAgentContext: defaults.notionAgentContext,
    });
    await terminal.sync();
    await workflow.sync();

    expect(await terminal.status()).toEqual({
      enabled: true,
      peerOnline: true,
      peerVersion: '0.2.1',
    });
    expect(
      await terminal.callPeer<{ runId: string }>('workflow.start', {
        workflowId: 'agy-claude-cross-review',
        params: { task: 'test', cwd: 'D:/work' },
      }),
    ).toEqual({ runId: 'run-99' });
    expect(await workflow.callPeer<{ sessionId: string }>('terminal.openSession', {})).toEqual({
      sessionId: 'term-s1',
    });

    // 關閉 workflow 端後，terminal 端偵測到對方離線但不崩潰。
    await workflow.stop();
    expect(await terminal.status()).toEqual({
      enabled: true,
      peerOnline: false,
      peerVersion: undefined,
    });
  });
});
