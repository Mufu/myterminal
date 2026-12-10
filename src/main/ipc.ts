import { BrowserWindow, clipboard, dialog, ipcMain, shell, type WebContents } from 'electron';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { IPC } from '../shared/ipc';
import type {
  AskAssistantRequest,
  ConnectionDirectoryRequest,
  CreateSessionRequest,
  WriteRequest,
  ResizeRequest,
  SaveCliSettingRequest,
  SetRolesDirRequest,
} from '../shared/ipc';
import type { SavedProfile } from '../shared/profile';
import type { CliId } from '../shared/cli-auth';
import { loginProfile, validateCliSetting } from '../shared/cli-auth';
import type {
  SaveIntegrationSettingsRequest,
  TestNotionConnectionRequest,
} from '../shared/integrations';
import { validateIntegrationSettings } from '../shared/integrations';
import type { SessionManager } from './session-manager';
import type { SessionLogger } from './session-logger';
import type { ProfileStore } from './profile-store';
import type { AssistantService } from './assistant-service';
import type { CliAuthBridge } from './cli-auth-bridge';
import type { IntegrationStore } from './integration-store';
import { NotionHttpClient } from './notion/notion-client';
import type { NotionTaskBoardService } from './notion/notion-task-board';
import type { RoleService } from './role-library';

/** 登入用的工作階段開出來時還沒有終端機，先給一個尺寸，show() 時會量過重設。*/
const LOGIN_COLS = 120;
const LOGIN_ROWS = 30;

/**
 * IPC 橋接層：刻意保持很薄。
 * 只做「頻道 -> SessionManager / SessionLogger 方法」的轉接，
 * 以及把 SessionManager 的事件推給 renderer；沒有任何商業邏輯。
 */
export function registerIpc(
  manager: SessionManager,
  logger: SessionLogger,
  cli: CliAuthBridge,
  roles: RoleService,
  getWebContents: () => WebContents | null,
  profiles?: ProfileStore,
  assistant?: AssistantService,
  integrations?: IntegrationStore,
  notionBoard?: NotionTaskBoardService,
  onIntegrationsSaved?: () => void,
): void {
  const send = (channel: string, payload: unknown): void => {
    getWebContents()?.send(channel, payload);
  };
  const pushSessions = (): void => send(IPC.sessionsChanged, manager.list());

  /** 正在跑登入流程的工作階段；結束時要重探登入狀態。*/
  const loginSessions = new Set<string>();

  // main -> renderer
  manager.on('data', (event) => {
    logger.write(event.id, event.data);
    send(IPC.data, event);
  });
  manager.on('exit', (event) => {
    send(IPC.exit, event);
    pushSessions();
    // 使用者在那個工作階段裡把登入走完了，晶片上的字要跟著換。
    if (loginSessions.delete(event.id)) {
      void cli.refresh().then((status) => send(IPC.cliAuthChanged, status));
    }
  });
  manager.on('created', pushSessions);
  manager.on('updated', pushSessions);
  manager.on('closed', pushSessions);

  // renderer -> main
  ipcMain.handle(IPC.createSession, (_e, req: CreateSessionRequest) =>
    manager.create(req.profile, req.cols, req.rows),
  );
  ipcMain.handle(IPC.write, (_e, req: WriteRequest) => manager.write(req.id, req.data));
  ipcMain.handle(IPC.resize, (_e, req: ResizeRequest) =>
    manager.resize(req.id, req.cols, req.rows),
  );
  ipcMain.handle(IPC.close, (_e, id: string) => {
    logger.stop(id);
    manager.close(id);
  });
  ipcMain.handle(IPC.list, () => manager.list());
  ipcMain.handle(IPC.connectionDirectory, (_event, { cwd, useHome }: ConnectionDirectoryRequest) =>
    resolve(cwd || (useHome ? homedir() : process.cwd())),
  );
  ipcMain.handle(IPC.pickConnectionDirectory, async (event, defaultPath?: string) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) return null;
    const result = await dialog.showOpenDialog(owner, {
      title: '選擇工作目錄',
      defaultPath,
      properties: ['openDirectory'],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle(IPC.readClipboardText, () => clipboard.readText());
  ipcMain.handle(IPC.writeClipboardText, (_event, text: string) => clipboard.writeText(text));

  ipcMain.handle(IPC.startLog, (_e, id: string) => {
    const session = manager.list().find((s) => s.id === id);
    if (!session) throw new Error(`找不到工作階段 ${id}`);
    const path = logger.start(id, session.name);
    manager.setLogging(id, true);
    pushSessions();
    return path;
  });

  ipcMain.handle(IPC.stopLog, (_e, id: string) => {
    logger.stop(id);
    manager.setLogging(id, false);
    pushSessions();
  });

  if (profiles) {
    const pushProfiles = (): void => send(IPC.profilesChanged, profiles.list());
    ipcMain.handle(IPC.listProfiles, () => profiles.list());
    ipcMain.handle(IPC.saveProfile, (_e, profile: SavedProfile) => {
      profiles.save(profile);
      pushProfiles();
    });
    ipcMain.handle(IPC.removeProfile, (_e, name: string) => {
      profiles.remove(name);
      pushProfiles();
    });
  }
  // 探測是視窗出來之後才開始的，這裡等的是同一個 Promise。
  ipcMain.handle(IPC.cliAuth, () => cli.status());

  // 「重新偵測」：在外面的終端機登入 / 登出之後不必重開 app。
  // 別的地方 (例如畫布) 也在看晶片，所以重探完一樣推一次。
  ipcMain.handle(IPC.cliRefresh, async () => {
    const status = await cli.refresh();
    send(IPC.cliAuthChanged, status);
    return status;
  });

  ipcMain.handle(IPC.cliSettings, () => cli.store.settings());

  ipcMain.handle(IPC.saveCliSetting, (_e, req: SaveCliSettingRequest) => {
    // 跟連線設定一樣：renderer 先驗一次，main 這邊仍然是最後一道。
    const errors = validateCliSetting(req, cli.store.get(req.id).hasKey);
    if (errors.length > 0) throw new Error(errors.join('\n'));
    cli.store.set(req.id, req);
    return cli.store.settings();
  });

  ipcMain.handle(IPC.clearCliKey, (_e, id: CliId) => {
    cli.store.clearKey(id);
    return cli.store.settings();
  });

  // 角色庫：清單、重新掃描、換資料夾。三個都回同一種結果，
  // renderer 那邊就只有一條「拿到新的角色清單」的路徑。
  ipcMain.handle(IPC.rolesList, () => roles.list());
  ipcMain.handle(IPC.rolesRescan, () => roles.rescan());
  ipcMain.handle(IPC.rolesSetDir, (_e, req: SetRolesDirRequest) => roles.setDir(req.dir));

  // 「瀏覽…」：原生的選資料夾對話框，取消就回 null (畫面上什麼都不動)。
  ipcMain.handle(IPC.rolesPickDir, async () => {
    const result = await dialog.showOpenDialog({
      title: '選擇角色資料夾',
      defaultPath: roles.dir(),
      properties: ['openDirectory'],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  // 助理：答案一段一段推回 renderer，invoke 的回覆等它講完才回去。
  // 先等開機那一輪探測 —— 還沒探完的時候問「Claude 登入了沒有」會得到「沒有」，
  // 剛開 app 就問第一句會被誤判成未登入 (實測 e2e 撞到過)。
  if (assistant) {
    ipcMain.handle(IPC.assistantAsk, async (_e, req: AskAssistantRequest) => {
      await cli.status();
      await assistant.ask(req.question, req.context, (event) => send(IPC.assistantEvent, event));
    });
    ipcMain.handle(IPC.assistantReset, () => assistant.reset());
    ipcMain.handle(IPC.assistantCancel, () => assistant.cancel());
  }

  ipcMain.handle(IPC.cliLogin, (_e, id: CliId) => {
    // 就是一個普通的工作階段：出現在清單裡，使用者自己在裡面把瀏覽器流程走完。
    const session = manager.create(loginProfile(id), LOGIN_COLS, LOGIN_ROWS);
    loginSessions.add(session.id);
    return session.id;
  });

  if (integrations) {
    ipcMain.handle(IPC.integrationsGet, () => integrations.get());
    ipcMain.handle(IPC.integrationsSave, (_e, req: SaveIntegrationSettingsRequest) => {
      const errors = validateIntegrationSettings(req, integrations.get().hasNotionToken);
      if (errors.length > 0) throw new Error(errors.join('\n'));
      const saved = integrations.save(req);
      send(IPC.integrationsChanged, saved);
      onIntegrationsSaved?.();
      return saved;
    });
    ipcMain.handle(IPC.integrationsTestNotion, async (_e, req?: TestNotionConnectionRequest) => {
      const token = req?.notionToken?.trim() || integrations.notionToken();
      if (!token) return { ok: false, error: '尚未設定 Notion Token' };
      const client = new NotionHttpClient(token);
      return client.testConnection({ databaseId: req?.databaseId, pageId: req?.pageId });
    });
  }

  ipcMain.handle(IPC.notionOpenUrl, async (_e, url: string) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
      await shell.openExternal(parsed.toString());
    } catch {
      // 非法網址直接略過，不打開任意協定。
    }
  });

  if (notionBoard) {
    notionBoard.on('changed', (tasks) => send(IPC.notionTasksChanged, tasks));
    notionBoard.on('status', (status) => send(IPC.notionStatusChanged, status));
    ipcMain.handle(IPC.notionTasks, () => notionBoard.tasks());
    ipcMain.handle(IPC.notionRefresh, () => notionBoard.refresh());
    ipcMain.handle(
      IPC.notionMarkDone,
      (_e, req: { pageId: string; summary?: string }) =>
        notionBoard.markDone(req.pageId, req.summary),
    );
  } else {
    ipcMain.handle(IPC.notionTasks, () => []);
    ipcMain.handle(IPC.notionRefresh, () => []);
    ipcMain.handle(IPC.notionMarkDone, () => []);
  }
}
