import { Worker } from 'node:worker_threads';
import type { InventorySnapshot } from './session-inventory.js';

type Pending = {
  resolve: (result: InventorySnapshot) => void;
  reject: (error: unknown) => void;
  timeout: NodeJS.Timeout;
};

// One physical scan at a time. Concurrent callers can share the raw snapshot
// because each checks its revision and applies its own authority after receipt.
export class SessionInventoryReader {
  private worker?: Worker;
  private pending = new Set<Pending>();
  private closed = false;
  private retiring?: Promise<number>;
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  private retire(worker: Worker, error: Error) {
    if (this.worker !== worker) return;
    this.worker = undefined;
    this.retiring = worker.terminate();
    for (const request of this.pending) request.reject(error);
  }

  private start() {
    const source = import.meta.url.endsWith('.ts');
    const worker = new Worker(
      new URL(
        source
          ? './session-inventory-worker.ts'
          : './session-inventory-worker.js',
        import.meta.url,
      ),
      {
        workerData: { databasePath: this.path },
        execArgv: source ? ['--import', 'tsx'] : [],
      },
    );
    this.worker = worker;
    worker.on('message', (snapshot: InventorySnapshot) => {
      if (this.worker !== worker) return;
      worker.unref();
      for (const request of this.pending) request.resolve(snapshot);
    });
    worker.once('error', (error) => this.retire(worker, error));
    worker.once('exit', () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const request of this.pending)
        request.reject(new Error('Session inventory worker exited'));
    });
    return worker;
  }

  async read(signal?: AbortSignal): Promise<InventorySnapshot> {
    if (this.retiring) await this.retiring;
    signal?.throwIfAborted();
    if (this.closed) throw new Error('Session inventory reader closed');
    if (this.pending.size >= 64)
      throw new Error('Too many pending session inventory reads');
    const worker = this.worker ?? this.start();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(request.timeout);
        signal?.removeEventListener('abort', cancel);
        this.pending.delete(request);
      };
      const cancel = () => {
        request.reject(signal?.reason);
        if (!this.pending.size)
          this.retire(worker, new Error('Session inventory cancelled'));
      };
      const request: Pending = {
        resolve: (result) => {
          cleanup();
          resolve(result);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
        timeout: setTimeout(
          () => this.retire(worker, new Error('Session inventory timed out')),
          10_000,
        ),
      };
      this.pending.add(request);
      signal?.addEventListener('abort', cancel, { once: true });
      if (this.pending.size === 1) {
        worker.ref();
        worker.postMessage('read');
      }
    });
  }

  close() {
    this.closed = true;
    if (this.worker)
      this.retire(this.worker, new Error('Session inventory reader closed'));
    return this.retiring;
  }
}
