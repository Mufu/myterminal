import { app, BrowserWindow, Menu } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
import { safeStorageCipher } from './safe-storage-cipher';
import { cliSecrets } from './cli-secrets';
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
  const userData = appDataDirectory(kind, app.getPath('appData'), app.commandLine.getSwitchValue('user-data-dir'));
  app.setName(terminal ? 'myterminal' : 'myterminal-workflow');
  app.setPath('userData', userData);
  app.setAppUserModelId(terminal ? 'com.mufu.myterminal' : 'com.mufu.myterminal.workflow');
  process.on('uncaughtException', (error) => console.error('[main] 未捕捉的例外', error));

  const logDir = process.env.MYTERMINAL_LOG_DIR?.trim() ||
    (terminal ? defaultLogDir() : join(homedir(), 'myterminal-workflow-logs'));
  ensureLogDir(logDir);
  const logger = new SessionLogger(logDir);
  const cliStore = fileCliAuthStore(join(userData, 'cli-auth.json'), safeStorageCipher());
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
  const secrets = cliSecrets(cliStore);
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
  registerIpc(manager, logger, cli, roles, getWebContents, profiles, assistant);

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
    logger.stopAll();
    manager.closeAll();
  });
  return { userData, manager, runners, roles, getWebContents };
}
