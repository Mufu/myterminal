import { describe, it, expect } from 'vitest';
import { ShellFactory } from '../src/main/shell-factory';

/**
 * ShellFactory 是 Factory Method：把 ConnectionProfile 轉成 spawn 規格。
 * 測試時注入假的 resolver，避免依賴這台機器上真的有 plink / wsl。
 */
const resolver = (name: string) => `RESOLVED(${name})`;
const factory = new ShellFactory(resolver);

describe('ShellFactory', () => {
  it('PowerShell 用 -NoLogo 啟動並帶入 cwd', () => {
    const spec = factory.create({ type: 'powershell', cwd: 'D:/work' });
    expect(spec.file).toBe('RESOLVED(powershell.exe)');
    expect(spec.args).toEqual(['-NoLogo']);
    expect(spec.cwd).toBe('D:/work');
    expect(spec.startupCommand).toBeUndefined();
  });

  it('WSL 帶 distro 與 --cd，不把 Linux 路徑當成 Windows cwd', () => {
    const spec = factory.create({ type: 'wsl', distro: 'Ubuntu', cwd: '/home/robert' });
    expect(spec.file).toBe('RESOLVED(wsl.exe)');
    expect(spec.args).toEqual(['-d', 'Ubuntu', '--cd', '/home/robert']);
    expect(spec.cwd).toBeUndefined();
  });

  it('WSL 沒指定 distro / cwd 時不加多餘參數', () => {
    const spec = factory.create({ type: 'wsl' });
    expect(spec.args).toEqual([]);
  });

  it('SSH 組出 plink 參數，未指定 port 時用 22', () => {
    const spec = factory.create({ type: 'ssh', host: 'example.com', user: 'robert' });
    expect(spec.file).toBe('RESOLVED(plink.exe)');
    expect(spec.args).toEqual(['-ssh', '-no-antispoof', '-P', '22', 'robert@example.com']);
  });

  it('SSH 使用自訂 port', () => {
    const spec = factory.create({ type: 'ssh', host: 'h', user: 'u', port: 2222 });
    expect(spec.args).toEqual(['-ssh', '-no-antispoof', '-P', '2222', 'u@h']);
  });

  it('SSH 帶 -no-antispoof，否則使用者輸入的第一行會被 plink 的防偽提示吃掉', () => {
    const spec = factory.create({ type: 'ssh', host: 'h', user: 'u' });
    expect(spec.args).toContain('-no-antispoof');
    // -batch 會關掉主機金鑰確認提示，刻意不加。
    expect(spec.args).not.toContain('-batch');
  });

  it('Claude 以 PowerShell 為基礎 shell，並帶出啟動指令', () => {
    const spec = factory.create({ type: 'claude', baseShell: 'powershell', cwd: 'D:/repo' });
    expect(spec.file).toBe('RESOLVED(powershell.exe)');
    expect(spec.args).toEqual(['-NoLogo']);
    expect(spec.cwd).toBe('D:/repo');
    expect(spec.startupCommand).toBe('claude');
  });

  it('Codex 可以跑在 WSL 上，且啟動指令可被覆寫', () => {
    const spec = factory.create({
      type: 'codex',
      baseShell: 'wsl',
      startupCommand: 'codex --model o3',
    });
    expect(spec.file).toBe('RESOLVED(wsl.exe)');
    expect(spec.startupCommand).toBe('codex --model o3');
  });

  it('Antigravity 預設跑在 PowerShell 上，WSL 也可以', () => {
    const spec = factory.create({ type: 'agy', baseShell: 'powershell' });
    expect(spec.file).toBe('RESOLVED(powershell.exe)');
    expect(spec.startupCommand).toBe('agy');
    expect(factory.create({ type: 'agy', baseShell: 'wsl' }).file).toBe('RESOLVED(wsl.exe)');
  });

  it('Muse 預設跑在 PowerShell 上 (Windows 有原生安裝)，WSL 也可以', () => {
    const spec = factory.create({ type: 'muse', baseShell: 'powershell' });
    expect(spec.file).toBe('RESOLVED(powershell.exe)');
    expect(spec.startupCommand).toBe('muse');
    expect(factory.create({ type: 'muse', baseShell: 'wsl' }).file).toBe('RESOLVED(wsl.exe)');
  });

  it('OpenCode 預設跑在 PowerShell 上', () => {
    const spec = factory.create({ type: 'opencode', baseShell: 'powershell' });
    expect(spec.file).toBe('RESOLVED(powershell.exe)');
    expect(spec.startupCommand).toBe('opencode');
  });

  it('互動式 CLI 依權限等級補上各家對應旗標', () => {
    expect(factory.create({ type: 'claude', baseShell: 'powershell', permission: 'readonly' }).startupCommand).toBe(
      'claude --permission-mode plan',
    );
    expect(factory.create({ type: 'claude', baseShell: 'powershell', permission: 'edit' }).startupCommand).toBe(
      'claude --permission-mode acceptEdits',
    );
    expect(factory.create({ type: 'claude', baseShell: 'powershell', permission: 'full' }).startupCommand).toBe(
      'claude --dangerously-skip-permissions',
    );
    expect(factory.create({ type: 'codex', baseShell: 'powershell', permission: 'readonly' }).startupCommand).toBe(
      'codex --sandbox read-only',
    );
    expect(factory.create({ type: 'codex', baseShell: 'powershell', permission: 'edit' }).startupCommand).toBe(
      'codex --sandbox workspace-write',
    );
    expect(factory.create({ type: 'codex', baseShell: 'powershell', permission: 'full' }).startupCommand).toBe(
      'codex --sandbox danger-full-access',
    );
    expect(factory.create({ type: 'agy', baseShell: 'powershell', permission: 'readonly' }).startupCommand).toBe(
      'agy --mode plan',
    );
    expect(factory.create({ type: 'agy', baseShell: 'powershell', permission: 'edit' }).startupCommand).toBe(
      'agy --mode accept-edits',
    );
    expect(factory.create({ type: 'agy', baseShell: 'powershell', permission: 'full' }).startupCommand).toBe(
      'agy --dangerously-skip-permissions',
    );
    expect(factory.create({ type: 'muse', baseShell: 'powershell', permission: 'readonly' }).startupCommand).toBe(
      'muse --approval-mode untrusted --disable-write',
    );
    expect(factory.create({ type: 'muse', baseShell: 'powershell', permission: 'full' }).startupCommand).toBe(
      'muse --approval-mode never',
    );
    expect(factory.create({ type: 'opencode', baseShell: 'powershell', permission: 'readonly' }).startupCommand).toBe(
      'opencode --agent plan',
    );
    expect(factory.create({ type: 'opencode', baseShell: 'powershell', permission: 'edit' }).startupCommand).toBe(
      'opencode',
    );
    expect(factory.create({ type: 'opencode', baseShell: 'powershell', permission: 'full' }).startupCommand).toBe(
      'opencode --auto',
    );
  });

  it('自訂啟動指令優先於權限旗標', () => {
    const spec = factory.create({
      type: 'agy',
      baseShell: 'powershell',
      permission: 'full',
      startupCommand: 'agy --model gemini-4-neon',
    });
    expect(spec.startupCommand).toBe('agy --model gemini-4-neon');
  });

  it('自訂命令原樣傳出', () => {
    const spec = factory.create({ type: 'custom', file: 'cmd.exe', args: ['/k', 'dir'] });
    expect(spec.file).toBe('RESOLVED(cmd.exe)');
    expect(spec.args).toEqual(['/k', 'dir']);
  });

  it('自訂命令沒給 args 時是空陣列', () => {
    const spec = factory.create({ type: 'custom', file: 'notepad.exe' });
    expect(spec.args).toEqual([]);
  });

  it('每個規格都帶 TERM 讓 xterm.js 收到正確的跳脫序列', () => {
    const spec = factory.create({ type: 'powershell' });
    expect(spec.env.TERM).toBe('xterm-256color');
  });
});
