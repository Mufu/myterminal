import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipc';
import type {
  BridgeOpenSessionParams,
  BridgeOpenSessionResult,
  BridgeStartWorkflowParams,
  BridgeStartWorkflowResult,
  BridgeWorkflowListResult,
  SendToTerminalResult,
} from '../../shared/bridge';
import type { IntegrationStore } from '../integration-store';
import type { LocalBridgeController } from './bridge-controller';
import { BridgeCallError } from './local-bridge';

/**
 * 註冊層級 1（本機直連）的 IPC 頻道。
 * 兩支 App 共用同一套介面，依 selfKind 決定支援的方向。
 */
export function registerBridgeIpc(
  bridge: LocalBridgeController,
  integrations: IntegrationStore,
): void {
  ipcMain.handle(IPC.bridgeStatus, () => bridge.status());

  ipcMain.handle(
    IPC.bridgeSendToTerminal,
    async (_e, req: BridgeOpenSessionParams): Promise<SendToTerminalResult> => {
      const { localBridge } = integrations.get();
      if (!localBridge.enabled || !localBridge.preferTerminalForHandoff) {
        return { delivered: 'local' };
      }
      try {
        const opened = await bridge.callPeer<BridgeOpenSessionResult>('terminal.openSession', {
          ...req,
          focusWindow: req.focusWindow ?? true,
        });
        return { delivered: 'terminal', sessionId: opened.sessionId };
      } catch (error) {
        // Terminal 未開啟或逾時時優雅降級回工作流本機視窗。
        if (error instanceof BridgeCallError && error.code === 'UNAVAILABLE') {
          return { delivered: 'local' };
        }
        throw error;
      }
    },
  );

  ipcMain.handle(IPC.bridgeListWorkflows, async () => {
    const res = await bridge.callPeer<BridgeWorkflowListResult>('workflow.list');
    return res.workflows;
  });

  ipcMain.handle(IPC.bridgeStartWorkflow, (_e, req: BridgeStartWorkflowParams) =>
    bridge.callPeer<BridgeStartWorkflowResult>('workflow.start', {
      ...req,
      focusWindow: req.focusWindow ?? true,
    }),
  );
}
