import { createHash, randomUUID } from 'node:crypto';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BridgeErrorCode,
  BridgeMethod,
  BridgePingResult,
  BridgeRequest,
  BridgeResponse,
  BridgeTarget,
} from '../../shared/bridge';

const MAX_FRAME_BYTES = 1024 * 1024; // 1 MB
const DEFAULT_CALL_TIMEOUT_MS = 1_500;
const PING_TIMEOUT_MS = 350;

export class BridgeCallError extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BridgeCallError';
  }
}

/**
 * 計算 Named Pipe 位址：
 * - 正式環境（scope 留空）：`\\.\pipe\myterminal-terminal-v1` / `\\.\pipe\myterminal-workflow-v1`。
 * - 隔離環境（例如 E2E 指定 --user-data-dir 或單元測試）：依 scope 雜湊出獨立 pipe，互不干擾。
 */
export function bridgePipePath(
  target: BridgeTarget,
  scope = '',
  platform: NodeJS.Platform = process.platform,
): string {
  const cleanScope = scope.trim();
  const suffix = cleanScope
    ? `${createHash('sha256').update(cleanScope).digest('hex').slice(0, 12)}-${target}-v1`
    : `${target}-v1`;
  if (platform === 'win32') return `\\\\.\\pipe\\myterminal-${suffix}`;
  return join(tmpdir(), `myterminal-${suffix}.sock`);
}

export type BridgeMethodHandler = (
  method: BridgeMethod,
  params: unknown,
) => Promise<unknown> | unknown;

/**
 * LocalBridgeServer — 以 Node 內建 node:net 監聽 Windows Named Pipe，
 * 採 NDJSON（一行一筆 JSON-RPC 風格請求）回應來自另一個 App 的即時指令。
 */
export class LocalBridgeServer {
  private server: Server | null = null;
  private listening = false;
  private readonly sockets = new Set<Socket>();

  constructor(
    readonly address: string,
    private readonly handler: BridgeMethodHandler,
  ) {}

  isListening(): boolean {
    return this.listening;
  }

  async start(): Promise<boolean> {
    if (this.server) return this.listening;
    return new Promise((resolve) => {
      const server = createServer((socket) => this.handleSocket(socket));
      this.server = server;

      const onError = (error: NodeJS.ErrnoException): void => {
        if (!this.listening) {
          this.server = null;
          // 例如已開了第二個同類型視窗導致 pipe 名稱已被佔用，優雅退讓不崩潰。
          console.error('[bridge] 無法監聽本機直連 pipe', this.address, error.code ?? error.message);
          resolve(false);
        }
      };

      server.on('error', onError);
      server.listen(this.address, () => {
        this.listening = true;
        resolve(true);
      });
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.listening = false;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private handleSocket(socket: Socket): void {
    this.sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';

    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => {
      this.sockets.delete(socket);
      socket.destroy();
    });

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, 'utf8') > MAX_FRAME_BYTES) {
        this.writeResponse(socket, {
          v: 1,
          id: '',
          ok: false,
          error: { code: 'INVALID_PARAMS', message: '訊息超過 1 MB 上限' },
        });
        socket.end();
        return;
      }

      let idx: number;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        void this.dispatchLine(socket, line);
      }
    });
  }

  private async dispatchLine(socket: Socket, line: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.writeResponse(socket, {
        v: 1,
        id: '',
        ok: false,
        error: { code: 'INVALID_PARAMS', message: '無效的 JSON 格式' },
      });
      return;
    }

    if (!isBridgeRequest(parsed)) {
      this.writeResponse(socket, {
        v: 1,
        id: '',
        ok: false,
        error: { code: 'INVALID_PARAMS', message: '請求缺少必要欄位 (v/id/method)' },
      });
      return;
    }

    try {
      const result = await this.handler(parsed.method, parsed.params);
      this.writeResponse(socket, { v: 1, id: parsed.id, ok: true, result });
    } catch (error) {
      const code = error instanceof BridgeCallError ? error.code : 'INTERNAL';
      const message = error instanceof Error ? error.message : String(error);
      this.writeResponse(socket, {
        v: 1,
        id: parsed.id,
        ok: false,
        error: { code, message },
      });
    }
  }

  private writeResponse(socket: Socket, response: BridgeResponse): void {
    if (socket.destroyed || !socket.writable) return;
    socket.write(`${JSON.stringify(response)}\n`);
  }
}

/** 透過 Named Pipe 送出單筆請求並等候對應回應。 */
export function sendBridgeRequest<T>(
  address: string,
  method: BridgeMethod,
  params?: unknown,
  timeoutMs = DEFAULT_CALL_TIMEOUT_MS,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const request: BridgeRequest = { v: 1, id, method, params };
    let settled = false;
    let buffer = '';

    const socket = createConnection(address);
    socket.setEncoding('utf8');

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new BridgeCallError('UNAVAILABLE', '本機直連逾時，對方程式可能未回應')));
    }, timeoutMs);

    socket.once('connect', () => {
      socket.write(`${JSON.stringify(request)}\n`);
    });

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const idx = buffer.indexOf('\n');
      if (idx === -1) return;
      const line = buffer.slice(0, idx).trim();
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        finish(() => reject(new BridgeCallError('INTERNAL', '對方回傳無效 JSON')));
        return;
      }
      const res = parsed as Partial<BridgeResponse>;
      if (res.ok) {
        finish(() => resolve(res.result as T));
      } else {
        finish(() =>
          reject(
            new BridgeCallError(
              res.error?.code ?? 'INTERNAL',
              res.error?.message ?? '本機直連呼叫失敗',
            ),
          ),
        );
      }
    });

    socket.once('error', (error: NodeJS.ErrnoException) => {
      const unavailable =
        error.code === 'ENOENT' ||
        error.code === 'ECONNREFUSED' ||
        error.code === 'EPIPE' ||
        error.code === 'ECONNRESET';
      finish(() =>
        reject(
          new BridgeCallError(
            unavailable ? 'UNAVAILABLE' : 'INTERNAL',
            unavailable ? '對方程式未開啟或未啟用本機直連' : error.message,
          ),
        ),
      );
    });

    socket.once('end', () => {
      if (!settled) {
        finish(() => reject(new BridgeCallError('UNAVAILABLE', '連線在收到回應前中斷')));
      }
    });
  });
}

/** 封裝呼叫另一端 App 的客戶端，自動尊重開關 1 設定。 */
export class LocalBridgeClient {
  constructor(
    readonly peerAddress: string,
    private readonly isEnabled: () => boolean,
  ) {}

  async ping(): Promise<{ online: boolean; info?: BridgePingResult }> {
    if (!this.isEnabled()) return { online: false };
    try {
      const info = await sendBridgeRequest<BridgePingResult>(
        this.peerAddress,
        'ping',
        undefined,
        PING_TIMEOUT_MS,
      );
      return { online: true, info };
    } catch {
      return { online: false };
    }
  }

  async call<T>(method: BridgeMethod, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.isEnabled()) {
      throw new BridgeCallError('UNAVAILABLE', '尚未啟用本機 App 直連');
    }
    return sendBridgeRequest<T>(this.peerAddress, method, params, timeoutMs);
  }
}

function isBridgeRequest(value: unknown): value is BridgeRequest {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<BridgeRequest>;
  return r.v === 1 && typeof r.id === 'string' && typeof r.method === 'string';
}
