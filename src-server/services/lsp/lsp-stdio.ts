import type { ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { isRecord } from '../../utils/is-record.js';
import { forceKillProcess, spawnOwnedChild } from '../infra/process-utils.js';

const MAX_HEADER_BYTES = 4096;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 8000;

export class LspFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type Pending = {
  resolve(value: unknown): void;
  reject(error: LspFailure): void;
};

export class LspStdio {
  private readonly child: ChildProcess;
  private readonly release: () => void;
  private readonly exited: Promise<void>;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private data = Buffer.alloc(0);
  private bodyLength: number | undefined;
  private failure?: LspFailure;
  private stopping?: Promise<void>;

  constructor(command: string, args: string[], cwd: string) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(path|systemroot|windir|temp|tmp|tmpdir|lang|lc_all)$/i.test(key),
      ),
    );
    const { proc, release } = spawnOwnedChild(command, args, { cwd, env });
    this.child = proc;
    this.release = release;
    this.exited = new Promise((resolve) => proc.once('close', () => resolve()));
    proc.stdout?.on('data', (chunk: Buffer) => this.receive(chunk));
    proc.stderr?.resume();
    proc.stdin?.on('error', () =>
      this.fail(
        'lsp_transport_closed',
        'The language server connection closed.',
      ),
    );
    proc.once('error', () =>
      this.fail(
        'lsp_server_unavailable',
        'The configured language server could not be started.',
      ),
    );
    proc.once('exit', () =>
      this.fail('lsp_transport_closed', 'The language server exited.'),
    );
  }

  private fail(code: string, message: string) {
    this.failure ??= new LspFailure(code, message);
    for (const request of this.pending.values()) request.reject(this.failure);
    this.pending.clear();
  }

  private write(fields: Record<string, unknown>) {
    if (this.failure) throw this.failure;
    const body = JSON.stringify({ jsonrpc: '2.0', ...fields });
    const length = Buffer.byteLength(body);
    if (length > MAX_MESSAGE_BYTES)
      throw new LspFailure(
        'lsp_message_too_large',
        'The language server request exceeds the message limit.',
      );
    this.child.stdin?.write(`Content-Length: ${length}\r\n\r\n${body}`);
  }

  notify(method: string, params?: unknown) {
    this.write({ method, params });
  }

  async request(
    method: string,
    params?: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<unknown> {
    const id = this.nextId++;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        timer = setTimeout(
          () => this.fail('lsp_timeout', 'The language server timed out.'),
          timeoutMs,
        );
        timer.unref();
        this.write({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  private receive(chunk: Buffer) {
    if (this.failure) return;
    try {
      this.data = Buffer.concat([this.data, chunk]);
      while (this.data.length > 0) {
        if (this.bodyLength === undefined) {
          const split = this.data.indexOf('\r\n\r\n');
          if (split === -1 && this.data.length < MAX_HEADER_BYTES) return;
          if (split === -1 || split > MAX_HEADER_BYTES)
            throw new Error('Invalid header size');
          const headers = this.data
            .subarray(0, split)
            .toString('ascii')
            .split('\r\n');
          const lengths = headers.filter((line) =>
            /^content-length:/i.test(line),
          );
          const length = /^content-length:\s*([0-9]+)$/i.exec(lengths[0] ?? '');
          if (!length || lengths.length !== 1)
            throw new Error('Invalid Content-Length');
          this.bodyLength = Number(length[1]);
          if (this.bodyLength < 1 || this.bodyLength > MAX_MESSAGE_BYTES)
            throw new Error('Invalid message size');
          this.data = this.data.subarray(split + 4);
        }
        if (this.data.length < this.bodyLength) return;
        const message: unknown = JSON.parse(
          this.data.subarray(0, this.bodyLength).toString('utf8'),
        );
        this.data = this.data.subarray(this.bodyLength);
        this.bodyLength = undefined;
        this.dispatch(message);
      }
    } catch {
      this.fail(
        'lsp_protocol_error',
        'The language server sent an invalid response.',
      );
    }
  }

  private dispatch(message: unknown) {
    if (!isRecord(message) || message.jsonrpc !== '2.0')
      throw new Error('Invalid JSON-RPC');
    if (typeof message.method === 'string') {
      if (typeof message.id === 'number' || typeof message.id === 'string') {
        this.write({
          id: message.id,
          error: { code: -32601, message: 'Method not supported' },
        });
      }
      return;
    }
    if (typeof message.id !== 'number') return;
    const request = this.pending.get(message.id);
    if (message.error !== undefined || !Object.hasOwn(message, 'result')) {
      request?.reject(
        new LspFailure(
          'lsp_operation_unavailable',
          'The language server refused this operation.',
        ),
      );
    } else {
      request?.resolve(message.result);
    }
  }

  get failed(): boolean {
    return this.failure !== undefined;
  }

  close(): Promise<void> {
    this.stopping ??= this.stop();
    return this.stopping;
  }

  private async stop() {
    if (!this.failed) {
      try {
        await this.request('shutdown', null, 500);
        this.notify('exit');
        this.child.stdin?.end();
        await Promise.race([
          this.exited,
          delay(250, undefined, { ref: false }),
        ]);
      } catch {
        // Fall through to process-tree teardown when graceful shutdown fails.
      }
    }
    if (this.child.pid) await forceKillProcess(this.child);
    this.release();
  }
}
