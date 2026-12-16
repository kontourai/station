import { Worker } from 'node:worker_threads';
import type {
  HistoryQuery,
  HistorySelection,
} from './conversation-history-query.js';
import type { InventorySnapshot } from './session-inventory.js';
import type {
  ListingSelection,
  WorkerProjectionReader,
} from './session-listing-facts.js';
import type { ProjectionSnapshot } from './session-projection-reader.js';

export type InventoryRequest =
  | 'read'
  | { history: HistoryQuery }
  | { historyFacts: HistorySelection }
  | { ids: readonly string[]; selection?: ListingSelection };
export type InventoryResponse =
  | InventorySnapshot
  | ProjectionSnapshot
  | ReturnType<WorkerProjectionReader['rankHistory' | 'historyFacts']>;
type Pending = {
  resolve: (result: InventoryResponse) => void;
  reject: (error: unknown) => void;
};
type Job = { request: InventoryRequest; consumers: Set<Pending> };

// One physical read at a time. Only identical requests share a transaction.
// Each caller validates the result and reapplies live authority before use.
export class SessionInventoryReader {
  private worker?: Worker;
  private readonly jobs = new Map<string | symbol, Job>();
  private active?: Job;
  private pending = 0;
  private closed = false;
  private retiring?: Promise<number>;
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  private retire(worker: Worker, error: unknown) {
    if (this.worker !== worker) return;
    this.worker = undefined;
    this.active = undefined;
    this.retiring = worker.terminate();
    for (const job of this.jobs.values())
      for (const request of job.consumers) request.reject(error);
  }

  private pump(worker: Worker) {
    if (this.active || this.worker !== worker) return;
    this.active = this.jobs.values().next().value;
    if (!this.active) {
      worker.unref();
      return;
    }
    worker.ref();
    try {
      worker.postMessage(this.active.request);
    } catch (error) {
      this.retire(worker, error);
    }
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
    worker.on('message', (snapshot: InventoryResponse) => {
      if (this.worker !== worker || !this.active) return;
      const job = this.active;
      this.active = undefined;
      for (const request of job.consumers) request.resolve(snapshot);
      this.pump(worker);
    });
    worker.once('error', (error) => this.retire(worker, error));
    worker.once('exit', () =>
      this.retire(worker, new Error('Session inventory worker exited')),
    );
    return worker;
  }

  async read(signal?: AbortSignal): Promise<InventorySnapshot> {
    const result = await this.enqueue('read', signal);
    if (!('rows' in result))
      throw new Error('Invalid session inventory response');
    return result;
  }

  async project(
    ids: readonly string[],
    signal?: AbortSignal,
    selection?: ListingSelection,
  ): Promise<ProjectionSnapshot> {
    const result = await this.enqueue({ ids: [...ids], selection }, signal);
    if (!('threads' in result))
      throw new Error('Invalid session projection response');
    if (selection && !result.listing)
      throw new Error('Missing session listing facts');
    return result;
  }

  async rankHistory(history: HistoryQuery, signal?: AbortSignal) {
    const result = await this.enqueue({ history }, signal);
    if (!('page' in result))
      throw new Error('Invalid conversation history page');
    return result;
  }

  async historyFacts(historyFacts: HistorySelection, signal?: AbortSignal) {
    const result = await this.enqueue({ historyFacts }, signal);
    if (!('tails' in result))
      throw new Error('Invalid conversation history facts');
    return result;
  }

  private async enqueue(
    input: InventoryRequest,
    signal?: AbortSignal,
  ): Promise<InventoryResponse> {
    if (this.retiring) await this.retiring;
    signal?.throwIfAborted();
    if (this.closed) throw new Error('Session inventory reader closed');
    if (this.pending >= 64)
      throw new Error('Too many pending session inventory reads');
    const worker = this.worker ?? this.start();
    // Receipts, ownership and wake-ups can change without an event.
    // A new listing must never join an already running read.
    const key =
      input === 'read' || ('ids' in input && !input.selection)
        ? JSON.stringify(input)
        : Symbol();
    const job = this.jobs.get(key) ?? {
      request: input,
      consumers: new Set<Pending>(),
    };
    this.jobs.set(key, job);
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
        job.consumers.delete(request);
        this.pending--;
        if (!job.consumers.size) this.jobs.delete(key);
      };
      const cancel = () => {
        request.reject(signal?.reason);
        if (!this.pending)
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
      };
      const timeout = setTimeout(() => {
        const error = new Error('Session inventory timed out');
        if (this.active === job || this.active?.consumers.size === 0)
          this.retire(worker, error);
        else request.reject(error);
      }, 10_000);
      this.pending++;
      job.consumers.add(request);
      signal?.addEventListener('abort', cancel, { once: true });
      this.pump(worker);
    });
  }

  close() {
    this.closed = true;
    if (this.worker)
      this.retire(this.worker, new Error('Session inventory reader closed'));
    return this.retiring;
  }
}
