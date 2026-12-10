import { app, BrowserWindow, Menu } from 'electron';
import { mkdirSync, watch, type FSWatcher } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { SessionManager } from './session-manager';
import { SessionLogger, defaultLogDir, ensureLogDir } from './session-logger';
import { NodePtySpawner } from './node-pty-spawner';
import { ShellFactory } from './shell-factory';
import { fileProfileStore } from './profile-store';
import { fileSettingsStore } from './settings-store';
import { RoleService, fileRoleLibrary } from './role-library';
import { agentRunners } from './agent-runner';
import { AssistantService } from './assistant-service';
import { NodeProcessSpawner } from './process-spawner';
import { probeCliAuth } from './cli-auth-probe';
import { cliAuthBridge } from './cli-auth-bridge';
import { fileCliAuthStore } from './cli-auth-store';
import { fileIntegrationStore, integrationSettingsPath } from './integration-store';
import { LocalBridgeController } from './bridge/bridge-controller';
import { registerBridgeIpc } from './bridge/bridge-ipc';
import { BridgeCallError } from './bridge/local-bridge';
import { NotionTaskBoardService } from './notion/notion-task-board';
import type { BridgeFocusParams, BridgeOpenSessionParams } from '../shared/bridge';
import { safeStorageCipher } from './safe-storage-cipher';
import { cliSecrets, notionMcpEnv } from './cli-secrets';
import { IPC } from '../shared/ipc';
import type { AgentKind } from '../shared/agent';
import type { BillingMode } from '../shared/cli-auth';
import type { AppKind } from '../shared/api';
import { registerIpc } from './ipc';
import { appDataDirectory } from './app-data';

const PROBE_DELAY_MS = 300;

/** 兩個程式各自擁有視窗、工作階段及設定，共用終端與 CLI 的實作。 */
export function startApp(kind: AppKind, entryDirectory: string) {
  const terminal = kind === 'terminal';
  const title = terminal ? 'myterminal' : 'myterminal 工作流';
  const userDataOverride = app.commandLine.getSwitchValue('user-data-dir');
  const userData = appDataDirectory(kind, app.getPath('appData'), userDataOverride);
  app.setName(terminal ? 'myterminal' : 'myterminal-workflow');
  app.setPath('userData', userData);
  app.setAppUserModelId(terminal ? 'com.mufu.myterminal' : 'com.mufu.myterminal.workflow');
  process.on('uncaughtException', (error) => console.error('[main] 未捕捉的例外', error));

  const logDir = process.env.MYTERMINAL_LOG_DIR?.trim() ||
    (terminal ? defaultLogDir() : join(homedir(), 'myterminal-workflow-logs'));
  ensureLogDir(logDir);
  const logger = new SessionLogger(logDir);
  const cipher = safeStorageCipher();
  const cliStore = fileCliAuthStore(join(userData, 'cli-auth.json'), cipher);
  const integrationsFile = integrationSettingsPath(app.getPath('appData'), userData, userDataOverride);
  const integrations = fileIntegrationStore(integrationsFile, cipher, hostname());
  const cli = cliAuthBridge(
    () => probeCliAuth(new NodeProcessSpawner(), (id) => cliStore.get(id).hasKey),
    cliStore,
  );
  const billingMode = (kind: AgentKind): BillingMode => cli.latest()?.[kind].mode ?? 'unknown';
  const roles = new RoleService(
    fileRoleLibrary(),
    fileSettingsStore(join(userData, 'settings.json')),
    join(userData, 'roles'),
  );
  const secrets = cliSecrets(cliStore, notionMcpEnv(integrations));
  const runners = agentRunners(secrets);
  const manager = new SessionManager(
    new NodePtySpawner(), new ShellFactory(undefined, secrets),
    undefined, runners, billingMode, undefined, roles.registry,
  );
  const profiles = terminal ? fileProfileStore(join(userData, 'profiles.json')) : undefined;
  const assistant = terminal ? new AssistantService(new NodeProcessSpawner(), {
    env: () => secrets('claude', 'powershell').env,
    knowledgePath: app.isPackaged
      ? join(process.resourcesPath, 'ASSISTANT.md')
      : join(entryDirectory, '../../docs/ASSISTANT.md'),
    isClaudeLoggedIn: () => {
      const setting = cliStore.get('claude');
      if (setting.mode === 'apiKey' && setting.hasKey) return true;
      return cli.latest()?.claude.loggedIn ?? false;
    },
  }) : undefined;

  let win: BrowserWindow | null = null;
  const getWebContents = () => (win && !win.isDestroyed() ? win.webContents : null);
  const focusWindow = (): void => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  const integrationListeners = new Set<() => void>();
  const notifyIntegrationsReload = (): void => {
    for (const listener of integrationListeners) listener();
  };
  const notionBoard = terminal ? new NotionTaskBoardService({ store: integrations }) : undefined;
  if (notionBoard) integrationListeners.add(() => notionBoard.reload());

  let terminalBridge: LocalBridgeController | undefined;
  if (terminal) {
    terminalBridge = new LocalBridgeController(
      'terminal',
      integrations,
      (method, rawParams) => {
        if (method === 'ping') {
          return { appKind: 'terminal', version: app.getVersion(), pid: process.pid };
        }
        if (method === 'terminal.openSession') {
          const req = rawParams as Partial<BridgeOpenSessionParams> | undefined;
          if (!req?.profile) {
            throw new BridgeCallError('INVALID_PARAMS', '缺少工作階段連線設定');
          }
          const session = manager.create(req.profile, 80, 24);
          if (req.focusWindow !== false) focusWindow();
          getWebContents()?.send(IPC.bridgeSessionOpened, {
            sessionId: session.id,
            prefillInput: req.prefillInput,
          });
          return { sessionId: session.id };
        }
        if (method === 'terminal.focus') {
          const req = rawParams as BridgeFocusParams | undefined;
          focusWindow();
          if (req?.sessionId) {
            getWebContents()?.send(IPC.bridgeFocusSession, { sessionId: req.sessionId });
          }
          return { focused: true };
        }
        throw new BridgeCallError('NOT_FOUND', `不支援的本機直連方法：${method}`);
      },
      userDataOverride,
    );
    registerBridgeIpc(terminalBridge, integrations);
    integrationListeners.add(() => void terminalBridge?.sync());
  }

  registerIpc(
    manager,
    logger,
    cli,
    roles,
    getWebContents,
    profiles,
    assistant,
    integrations,
    notionBoard,
    notifyIntegrationsReload,
  );

  // 監聽共用整合設定檔：其中一個 App 儲存時，另一個開著的 App 也會同步更新畫面狀態。
  let integrationsWatcher: FSWatcher | null = null;
  let watchTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    const dir = dirname(integrationsFile);
    const targetName = basename(integrationsFile);
    mkdirSync(dir, { recursive: true });
    integrationsWatcher = watch(dir, (_event, file) => {
      if (file && file !== targetName) return;
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        getWebContents()?.send(IPC.integrationsChanged, integrations.get());
        notifyIntegrationsReload();
      }, 150);
    });
    integrationsWatcher.on('error', () => {});
  } catch {
    // 某些唯讀或受限環境不支援 fs.watch，不影響主程式運作。
  }

  function createWindow(): void {
    win = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 900,
      minHeight: 560,
      backgroundColor: '#111417',
      title,
      show: false,
      webPreferences: {
        preload: join(entryDirectory, '../preload/index.js'),
        additionalArguments: [`--myterminal-app=${kind}`],
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.once('ready-to-show', () => {
      win?.show();
      setTimeout(() => void cli.refresh(), PROBE_DELAY_MS);
      notionBoard?.start();
      void terminalBridge?.sync();
    });
    win.on('closed', () => (win = null));
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl) void win.loadURL(devUrl);
    else void win.loadFile(join(entryDirectory, '../renderer/index.html'));
  }

  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    if (watchTimer) clearTimeout(watchTimer);
    integrationsWatcher?.close();
    notionBoard?.stop();
    void terminalBridge?.stop();
    logger.stopAll();
    manager.closeAll();
  });
  const onIntegrationsUpdated = (listener: () => void): (() => void) => {
    integrationListeners.add(listener);
    return () => integrationListeners.delete(listener);
  };
  return {
    userData,
    userDataOverride,
    manager,
    runners,
    roles,
    integrations,
    onIntegrationsUpdated,
    focusWindow,
    getWebContents,
  };
}
