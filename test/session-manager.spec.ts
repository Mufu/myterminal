import { describe, it, expect, beforeEach } from 'vitest';
import { SessionManager } from '../src/main/session-manager';
import { ShellFactory } from '../src/main/shell-factory';
import { FakePtySpawner } from './fakes/fake-pty';
import { FakeAgentRun, FakeAgentRunner } from './fakes/fake-agent';
import type { DataEvent, ExitEvent } from '../src/shared/ipc';
import type { SessionInfo } from '../src/shared/session';
import type { RoleInfo } from '../src/shared/roles';
import { ROLES, findRole } from '../src/shared/roles';
import { homedir } from 'node:os';

let spawner: FakePtySpawner;
let agents: FakeAgentRunner;
let manager: SessionManager;

beforeEach(() => {
  spawner = new FakePtySpawner();
  agents = new FakeAgentRunner();
  // schedule 注入成同步執行，讓「spawn 後送出啟動指令」在測試裡是決定性的。
  manager = new SessionManager(
    spawner,
    new ShellFactory((name) => name),
    (fn) => fn(),
    () => agents,
    undefined,
    // 測試裡的工作目錄都是假的，一律當成存在。
    () => true,
  );
});

describe('SessionManager 建立工作階段', () => {
  it('用 ShellFactory 的規格 spawn，並回傳 running 狀態', () => {
    const info = manager.create({ type: 'powershell' }, 80, 24);

    expect(info.type).toBe('powershell');
    expect(info.state).toBe('running');
    expect(info.logging).toBe(false);
    expect(spawner.last().spec.file).toBe('powershell.exe');
    expect(spawner.last().cols).toBe(80);
    expect(spawner.last().rows).toBe(24);
  });

  it('自動產生的名稱每種型別各自編號，並可被 profile.name 覆寫', () => {
    expect(manager.create({ type: 'powershell' }, 80, 24).name).toBe('PowerShell 1');
    expect(manager.create({ type: 'wsl' }, 80, 24).name).toBe('WSL 1');
    expect(manager.create({ type: 'powershell' }, 80, 24).name).toBe('PowerShell 2');
    // 取了名字的不佔號碼。
    expect(manager.create({ type: 'powershell', name: '打包用' }, 80, 24).name).toBe('打包用');
    expect(manager.create({ type: 'powershell' }, 80, 24).name).toBe('PowerShell 3');
  });

  it('每個工作階段的 id 都不同', () => {
    const a = manager.create({ type: 'powershell' }, 80, 24);
    const b = manager.create({ type: 'powershell' }, 80, 24);
    expect(a.id).not.toBe(b.id);
  });

  it('發出 created 事件', () => {
    const seen: SessionInfo[] = [];
    manager.on('created', (info) => seen.push(info));
    manager.create({ type: 'powershell' }, 80, 24);
    expect(seen).toHaveLength(1);
    expect(seen[0].name).toBe('PowerShell 1');
  });

  it('Claude 工作階段會在 spawn 後把啟動指令寫進 pty', () => {
    manager.create({ type: 'claude', baseShell: 'powershell' }, 80, 24);
    expect(spawner.last().writes).toEqual(['claude\r']);
  });

  it('沒有啟動指令的型別不會多寫任何東西', () => {
    manager.create({ type: 'powershell' }, 80, 24);
    expect(spawner.last().writes).toEqual([]);
  });

  it('互動式 CLI 選了權限等級時，啟動指令帶對應旗標且 SessionInfo 保留 permission', () => {
    const info = manager.create({ type: 'agy', baseShell: 'powershell', permission: 'full' }, 80, 24);
    expect(info.permission).toBe('full');
    expect(spawner.last().writes).toEqual(['agy --dangerously-skip-permissions\r']);
  });
});

describe('SessionManager 開不起來的工作階段', () => {
  /** node-pty 只會回「error code: 267」，看不出是哪一欄填錯了。*/
  it('工作目錄不存在時不 spawn，直接說是哪個目錄', () => {
    const missing = new SessionManager(
      spawner,
      new ShellFactory((name) => name),
      (fn) => fn(),
      () => agents,
      undefined,
      () => false,
    );
    expect(() => missing.create({ type: 'powershell', cwd: 'D:/no-such-dir' }, 80, 24)).toThrow(
      '工作目錄不存在：D:/no-such-dir',
    );
    expect(spawner.spawned).toEqual([]);
  });

  it('自訂命令的執行檔不存在時，訊息裡有那個檔名', () => {
    const missing = new SessionManager(
      spawner,
      new ShellFactory((name) => name),
      (fn) => fn(),
      () => agents,
      undefined,
      () => false,
    );
    expect(() => missing.create({ type: 'custom', file: 'D:/nope/tool.exe' }, 80, 24)).toThrow(
      '找不到執行檔：D:/nope/tool.exe',
    );
  });

  it('執行檔欄位是空的時說要填，不是一句 File not found', () => {
    expect(() => manager.create({ type: 'custom', file: '  ' }, 80, 24)).toThrow('請輸入執行檔');
  });

  it('spawn 自己丟的例外會帶上執行檔的名字', () => {
    spawner.failNext = new Error('Cannot create process, error code: 267');
    expect(() => manager.create({ type: 'powershell' }, 80, 24)).toThrow(
      '無法啟動 powershell.exe：Cannot create process, error code: 267',
    );
  });
});

describe('SessionManager 轉送與控制', () => {
  it('把 pty 的輸出以 data 事件轉出去 (Observer)', () => {
    const events: DataEvent[] = [];
    manager.on('data', (e) => events.push(e));
    const info = manager.create({ type: 'powershell' }, 80, 24);

    spawner.last().emitData('PS D:\\> ');

    expect(events).toEqual([{ id: info.id, data: 'PS D:\\> ' }]);
  });

  it('write / resize 轉給對應的 pty', () => {
    const info = manager.create({ type: 'powershell' }, 80, 24);
    manager.write(info.id, 'dir\r');
    manager.resize(info.id, 120, 40);

    expect(spawner.last().writes).toEqual(['dir\r']);
    expect(spawner.last().resizes).toEqual([[120, 40]]);
  });

  it('對不存在的 id 操作不會丟例外', () => {
    expect(() => manager.write('nope', 'x')).not.toThrow();
    expect(() => manager.resize('nope', 80, 24)).not.toThrow();
    expect(() => manager.close('nope')).not.toThrow();
  });
});

describe('SessionManager 生命週期', () => {
  it('pty 結束時狀態轉成 exited 並保留在清單中', () => {
    const exits: ExitEvent[] = [];
    manager.on('exit', (e) => exits.push(e));
    const info = manager.create({ type: 'powershell' }, 80, 24);

    spawner.last().emitExit(1);

    expect(exits).toEqual([{ id: info.id, exitCode: 1 }]);
    const listed = manager.list()[0];
    expect(listed.state).toBe('exited');
    expect(listed.exitCode).toBe(1);
  });

  it('close 會 kill pty、移出清單並發出 closed', () => {
    const closed: string[] = [];
    manager.on('closed', (id) => closed.push(id));
    const info = manager.create({ type: 'powershell' }, 80, 24);

    manager.close(info.id);

    expect(spawner.last().killed).toBe(true);
    expect(manager.list()).toEqual([]);
    expect(closed).toEqual([info.id]);
  });

  it('關閉已結束的工作階段不會重複 kill，也仍會移出清單', () => {
    const info = manager.create({ type: 'powershell' }, 80, 24);
    spawner.last().emitExit(0);

    manager.close(info.id);

    expect(spawner.last().killed).toBe(false);
    expect(manager.list()).toEqual([]);
  });

  it('已結束的工作階段不再轉送 write / resize (pty 已關閉，再碰會丟例外)', () => {
    const info = manager.create({ type: 'powershell' }, 80, 24);
    const pty = spawner.last();
    pty.emitExit(0);

    manager.write(info.id, 'dir\r');
    manager.resize(info.id, 120, 40);

    expect(pty.writes).toEqual([]);
    expect(pty.resizes).toEqual([]);
  });

  it('不合法的尺寸不會送進 pty (FitAddon 在容器隱藏時會算出 0/NaN)', () => {
    const info = manager.create({ type: 'powershell' }, 80, 24);
    manager.resize(info.id, 0, 24);
    manager.resize(info.id, 80, -1);
    manager.resize(info.id, Number.NaN, 24);

    expect(spawner.last().resizes).toEqual([]);
  });

  it('list 依建立順序回傳所有工作階段', () => {
    const a = manager.create({ type: 'powershell' }, 80, 24);
    const b = manager.create({ type: 'wsl' }, 80, 24);
    expect(manager.list().map((s) => s.id)).toEqual([a.id, b.id]);
  });

  it('setLogging 會反映在 list 的 logging 欄位上', () => {
    const info = manager.create({ type: 'powershell' }, 80, 24);
    manager.setLogging(info.id, true);
    expect(manager.list()[0].logging).toBe(true);
  });

  it('closeAll 會 kill 所有還在跑的工作階段', () => {
    manager.create({ type: 'powershell' }, 80, 24);
    manager.create({ type: 'wsl' }, 80, 24);

    manager.closeAll();

    expect(spawner.spawned.every((p) => p.killed)).toBe(true);
    expect(manager.list()).toEqual([]);
  });
});

describe('SessionManager 的 agent 任務', () => {
  const task = { type: 'agent', kind: 'claude', prompt: '只回覆 OK', permission: 'readonly' } as const;

  it('不經過 node-pty，改交給 IAgentRunner', () => {
    const info = manager.create({ ...task, cwd: 'C:/work' }, 80, 24);

    expect(spawner.spawned).toEqual([]);
    expect(agents.tasks).toEqual([
      { kind: 'claude', prompt: '只回覆 OK', cwd: 'C:/work', permission: 'readonly' },
    ]);
    expect(info.type).toBe('agent');
    expect(info.name).toBe('Agent 1');
    expect(info.agentKind).toBe('claude');
    expect(info.cwd).toBe('C:/work');
  });

  /** 「接手」要靠它決定啟動指令帶不帶跳過權限的旗標。*/
  it('把這次跑的權限記在工作階段上', () => {
    expect(manager.create(task, 80, 24).permission).toBe('readonly');
    expect(manager.create({ ...task, permission: 'full' }, 80, 24).permission).toBe('full');
  });

  it('工作目錄不存在時也記得權限', () => {
    const missing = new SessionManager(
      spawner,
      new ShellFactory((name) => name),
      (fn) => fn(),
      () => agents,
      undefined,
      () => false,
    );
    expect(missing.create({ ...task, cwd: 'C:/nope', permission: 'full' }, 80, 24).permission).toBe(
      'full',
    );
  });

  it('選了角色就把前置指示一起交給 CLI，並記在工作階段上', () => {
    const info = manager.create({ ...task, role: 'reviewer' }, 80, 24);

    expect(agents.tasks[0].systemPrompt).toBe(findRole('reviewer')?.systemPrompt);
    expect(info.role).toBe('reviewer');
  });

  it('角色庫的角色從注入的 registry 查', () => {
    const libRole: RoleInfo = {
      id: 'lib:engineering/code-reviewer',
      label: 'Code Reviewer',
      systemPrompt: 'You are Code Reviewer.',
      defaultPermission: 'readonly',
      source: 'library',
    };
    const withLibrary = new SessionManager(
      spawner,
      new ShellFactory((name) => name),
      (fn) => fn(),
      () => agents,
      undefined,
      () => true,
      () => [...ROLES, libRole],
    );

    const info = withLibrary.create({ ...task, role: libRole.id }, 80, 24);
    expect(agents.tasks[0].systemPrompt).toBe(libRole.systemPrompt);
    expect(info.role).toBe(libRole.id);
  });

  it('沒填工作目錄時用家目錄', () => {
    const info = manager.create(task, 80, 24);
    expect(agents.tasks[0].cwd).toBe(homedir());
    expect(info.cwd).toBe(homedir());
  });

  it('CLI 回報 session id 之後填進 SessionInfo 並發出 updated', () => {
    const updated: SessionInfo[] = [];
    manager.on('updated', (info) => updated.push(info));
    manager.create(task, 80, 24);

    agents.last().emit({ type: 'init', sessionId: 'sess-1' });

    expect(manager.list()[0].agentSessionId).toBe('sess-1');
    expect(updated.map((i) => i.agentSessionId)).toEqual(['sess-1']);
  });

  it('agent 的輸出一樣走 data 事件，結束一樣走 exit', () => {
    const data: DataEvent[] = [];
    const exits: ExitEvent[] = [];
    manager.on('data', (e) => data.push(e));
    manager.on('exit', (e) => exits.push(e));
    const info = manager.create(task, 80, 24);

    agents.last().emit({ type: 'text', text: 'OK' });
    agents.last().emit({ type: 'result', ok: true, text: 'OK', exitCode: 0 });

    expect(data.map((e) => e.data)).toContain('OK\r\n');
    expect(exits).toEqual([{ id: info.id, exitCode: 0 }]);
  });

  /** 目錄不存在時 spawn 只會丟 ENOENT，看不出是目錄的問題。*/
  it('工作目錄不存在時不叫 CLI，終端機直接顯示原因並結束', async () => {
    const missing = new SessionManager(
      spawner,
      new ShellFactory((name) => name),
      (fn) => fn(),
      () => agents,
      undefined,
      () => false,
    );
    const data: DataEvent[] = [];
    const exits: ExitEvent[] = [];
    missing.on('data', (e) => data.push(e));
    missing.on('exit', (e) => exits.push(e));

    const info = missing.create({ ...task, cwd: 'D:/no-such-dir' }, 80, 24);
    await Promise.resolve();

    expect(agents.tasks).toEqual([]);
    expect(data.map((e) => e.data).join('')).toContain('✘ 失敗：工作目錄不存在：D:/no-such-dir');
    expect(exits).toEqual([{ id: info.id, exitCode: 1 }]);
    expect(missing.list()[0].state).toBe('exited');
  });

  it('關閉 agent 工作階段會取消執行', () => {
    const info = manager.create(task, 80, 24);
    manager.close(info.id);
    expect(agents.last().cancelled).toBe(true);
  });

  /** 工作流的節點也是同一件事：接手時要知道那個節點跑的是哪一檔權限。*/
  it('收編工作流的節點時把權限記在工作階段上', () => {
    const info = manager.adoptAgentRun(new FakeAgentRun(), {
      name: '我的流程 · 實作',
      kind: 'claude',
      prompt: 'x',
      cwd: 'C:/work',
      permission: 'full',
    });
    expect(info.permission).toBe('full');
    expect(manager.list()[0].permission).toBe('full');
  });
});
