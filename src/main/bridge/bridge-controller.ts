import type {
  BridgeMethod,
  BridgeTarget,
  LocalBridgeStatus,
} from '../../shared/bridge';
import type { IntegrationStore } from '../integration-store';
import type { BridgeMethodHandler } from './local-bridge';
import { LocalBridgeClient, LocalBridgeServer, bridgePipePath } from './local-bridge';

/**
 * LocalBridgeController — 管理單一 App 的 Named Pipe Server（收對方的指令）
 * 與 Client（送指令給對方），並隨開關 1 設定即時啟停，不必重開程式。
 */
export class LocalBridgeController {
  private readonly server: LocalBridgeServer;
  readonly client: LocalBridgeClient;

  constructor(
    readonly selfKind: BridgeTarget,
    private readonly store: IntegrationStore,
    handler: BridgeMethodHandler,
    scope = '',
  ) {
    const peerKind: BridgeTarget = selfKind === 'terminal' ? 'workflow' : 'terminal';
    this.server = new LocalBridgeServer(bridgePipePath(selfKind, scope), handler);
    this.client = new LocalBridgeClient(
      bridgePipePath(peerKind, scope),
      () => this.store.get().localBridge.enabled,
    );
  }

  /** 依目前開關 1 設定啟動或停止監聽。 */
  async sync(): Promise<void> {
    if (this.store.get().localBridge.enabled) {
      await this.server.start();
    } else {
      await this.server.stop();
    }
  }

  async stop(): Promise<void> {
    await this.server.stop();
  }

  async status(): Promise<LocalBridgeStatus> {
    const enabled = this.store.get().localBridge.enabled;
    if (!enabled) return { enabled: false, peerOnline: false };
    const ping = await this.client.ping();
    return {
      enabled: true,
      peerOnline: ping.online,
      peerVersion: ping.info?.version,
    };
  }

  callPeer<T>(method: BridgeMethod, params?: unknown, timeoutMs?: number): Promise<T> {
    return this.client.call<T>(method, params, timeoutMs);
  }
}
