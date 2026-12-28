import { createReadStream, existsSync } from 'node:fs';
import { mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { K, OP } from '../../../src-shared/monitoring-keys.js';

interface RuntimeLogger {
  debug: (message: string, meta?: Record<string, unknown>) => void;
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
}

const EVENT_FILE_PATTERN = /^events-(\d{4}-\d{2}-\d{2})\.ndjson$/;
const MIB = 1024 * 1024;

const MAX_QUERY_EVENTS = 10_000;
const MAX_QUERY_BYTES = 8 * MIB;
const MAX_QUERY_SCAN_BYTES = 32 * MIB;
const MAX_EVENT_LINE_BYTES = MIB;

export interface RuntimeEventQueryOptions {
  limit?: number;
  matches?: (event: any) => boolean;
}

export interface RuntimeEventPage {
  events: any[];
  truncated: boolean;
}

export class EventHistoryLimitError extends Error {
  readonly code = 'event_history_limit_exceeded';
  constructor() {
    super(
      'Event history exceeds the read budget. Narrow the time range or archive oversized log files.',
    );
    this.name = 'EventHistoryLimitError';
  }
}

async function* boundedEventLines(
  path: string,
  budget: { scanned: number },
): AsyncGenerator<string> {
  const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
  let pending = Buffer.alloc(0);
  try {
    for await (const chunk of stream) {
      const bytes = chunk as Buffer;
      budget.scanned += bytes.length;
      if (budget.scanned > MAX_QUERY_SCAN_BYTES)
        throw new EventHistoryLimitError();
      let start = 0;
      for (
        let index = bytes.indexOf(10);
        index !== -1;
        index = bytes.indexOf(10, start)
      ) {
        if (pending.length + index - start > MAX_EVENT_LINE_BYTES)
          throw new EventHistoryLimitError();
        yield Buffer.concat([pending, bytes.subarray(start, index)]).toString(
          'utf8',
        );
        pending = Buffer.alloc(0);
        start = index + 1;
      }
      if (pending.length + bytes.length - start > MAX_EVENT_LINE_BYTES)
        throw new EventHistoryLimitError();
      pending = Buffer.concat([pending, bytes.subarray(start)]);
    }
    if (pending.length) yield pending.toString('utf8');
  } finally {
    stream.destroy();
  }
}

/** Page scans start at each file's append tail, so a busy day cannot spend
 * the whole scan budget on its oldest bytes before seeing recent activity. */
async function* boundedRecentEventLines(
  path: string,
  budget: { scanned: number },
): AsyncGenerator<string> {
  const file = await open(path, 'r');
  try {
    let position = (await file.stat()).size;
    let pending = Buffer.alloc(0);
    while (position > 0) {
      const size = Math.min(64 * 1024, position);
      if (budget.scanned + size > MAX_QUERY_SCAN_BYTES)
        throw new EventHistoryLimitError();
      position -= size;
      const chunk = Buffer.allocUnsafe(size);
      const { bytesRead } = await file.read(chunk, 0, size, position);
      budget.scanned += size;
      const bytes = Buffer.concat([chunk.subarray(0, bytesRead), pending]);
      let end = bytes.length;
      for (
        let index = bytes.lastIndexOf(10);
        index >= 0;
        index = bytes.lastIndexOf(10, end - 1)
      ) {
        if (end - index - 1 > MAX_EVENT_LINE_BYTES)
          throw new EventHistoryLimitError();
        yield bytes.subarray(index + 1, end).toString('utf8');
        end = index;
        if (end === 0) break;
      }
      if (end > MAX_EVENT_LINE_BYTES) throw new EventHistoryLimitError();
      pending = Buffer.from(bytes.subarray(0, end));
    }
    if (pending.length) yield pending.toString('utf8');
  } finally {
    await file.close();
  }
}

const DEFAULT_EVENT_LOG_RETENTION = {
  maxAgeDays: 30,
  maxBytes: 256 * MIB,
} as const;

interface EventLogRetentionPolicy {
  maxAgeDays: number;
  maxBytes: number;
}

interface RuntimeEventLogOptions {
  retention?: Partial<EventLogRetentionPolicy>;
  now?: () => Date;
}

interface EventLogFile {
  name: string;
  path: string;
  date: string;
  size: number;
}

export class RuntimeEventLog {
  private readonly retention: EventLogRetentionPolicy;
  private readonly now: () => Date;
  // Only file identity and timestamp bounds are retained, never event payloads.
  // Bounds come from contents: a file named for today may contain OTLP backfill.
  private readonly timeBounds = new Map<
    string,
    {
      signature: string;
      min: number;
      max: number;
    }
  >();
  private writeQueue: Promise<void> = Promise.resolve();
  private lastRetentionDay?: string;
  private retentionInFlight?: Promise<RetentionResult>;

  constructor(
    private readonly eventLogPath: string,
    private readonly logger: RuntimeLogger,
    options: RuntimeEventLogOptions = {},
  ) {
    this.retention = {
      maxAgeDays:
        options.retention?.maxAgeDays ??
        readPositiveInteger(
          process.env.STATION_EVENT_LOG_RETENTION_DAYS,
          DEFAULT_EVENT_LOG_RETENTION.maxAgeDays,
        ),
      maxBytes:
        options.retention?.maxBytes ??
        readPositiveInteger(
          process.env.STATION_EVENT_LOG_MAX_BYTES,
          DEFAULT_EVENT_LOG_RETENTION.maxBytes,
        ),
    };
    this.now = options.now ?? (() => new Date());
  }

  get directory(): string {
    return this.eventLogPath;
  }

  /**
   * `owner` is one user id, or every owner id the caller may read (its own
   * principal plus the other members of its personal conversation account).
   * A row matches when either owner field names one of them.
   */
  queryEvents(
    start: number,
    end: number,
    owner: string | readonly string[],
  ): Promise<any[]>;
  queryEvents(
    start: number,
    end: number,
    owner: string | readonly string[],
    options: RuntimeEventQueryOptions,
  ): Promise<RuntimeEventPage>;
  async queryEvents(
    start: number,
    end: number,
    owner: string | readonly string[],
    options?: RuntimeEventQueryOptions,
  ): Promise<any[] | RuntimeEventPage> {
    const owners = new Set(typeof owner === 'string' ? [owner] : owner);
    const events: any[] = [];
    type Row = {
      event: any;
      bytes: number;
      time: number;
      file: number;
      line: number;
    };
    // A min-heap retains the newest rows without retaining the scanned window.
    // Backfill can arrive out of timestamp order, so reaching N matches cannot
    // establish the latest N. Scan work and retained payloads have separate caps.
    const heap: Row[] = [];
    const compare = (a: Row, b: Row) =>
      a.time - b.time || a.file - b.file || a.line - b.line;
    const limit = Math.min(
      MAX_QUERY_EVENTS,
      Math.max(1, Math.floor(options?.limit ?? MAX_QUERY_EVENTS)),
    );
    let truncated = false;
    let resultBytes = 0;
    const result = () =>
      options
        ? { events: heap.sort(compare).map((row) => row.event), truncated }
        : events;
    const popOldest = () => {
      const first = heap[0]!;
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let index = 0;
        while (index * 2 + 1 < heap.length) {
          let child = index * 2 + 1;
          if (
            child + 1 < heap.length &&
            compare(heap[child + 1]!, heap[child]!) < 0
          )
            child++;
          if (compare(heap[index]!, heap[child]!) <= 0) break;
          [heap[index], heap[child]] = [heap[child]!, heap[index]!];
          index = child;
        }
      }
      resultBytes -= first.bytes;
      truncated = true;
    };
    const budget = { scanned: 0 };
    let names: string[];
    try {
      names = await readdir(this.eventLogPath);
    } catch (error) {
      if (isMissingFileError(error)) return result();
      throw error;
    }
    const files = names.filter((name) => EVENT_FILE_PATTERN.test(name)).sort();
    const present = new Set(files);
    for (const name of this.timeBounds.keys()) {
      if (!present.has(name)) this.timeBounds.delete(name);
    }
    // Prefer recent files if the scan budget is exhausted. Truncation means
    // latest among scanned rows, not a completeness guarantee over unread bytes.
    const indexedFiles = files.map((name, file) => ({ name, file }));
    for (const { name, file } of options
      ? indexedFiles.reverse()
      : indexedFiles) {
      const path = join(this.eventLogPath, name);
      // One warning per file per query, however many lines are malformed.
      const malformed: { count: number; firstError?: unknown } = { count: 0 };
      try {
        const before = await eventFileSignature(path);
        const known = this.timeBounds.get(name);
        if (
          known?.signature === before &&
          (known.max < start || known.min > end)
        )
          continue;
        let min = Number.POSITIVE_INFINITY;
        let max = Number.NEGATIVE_INFINITY;
        let lineNumber = 0;
        const lines = options
          ? boundedRecentEventLines(path, budget)
          : boundedEventLines(path, budget);
        for await (const line of lines) {
          lineNumber++;
          if (!line.trim()) continue;
          let event: any;
          try {
            event = JSON.parse(line);
          } catch (error) {
            malformed.count++;
            malformed.firstError ??= error;
            continue;
          }
          const time =
            typeof event?.['timestamp.ms'] === 'number' &&
            Number.isFinite(event['timestamp.ms'])
              ? event['timestamp.ms']
              : new Date(event?.timestamp).getTime();
          if (!Number.isFinite(time)) continue;
          min = Math.min(min, time);
          max = Math.max(max, time);
          if (
            time < start ||
            time > end ||
            !(owners.has(event.userId) || owners.has(event['station.user.id']))
          )
            continue;
          if (options?.matches && !options.matches(event)) continue;
          const bytes = Buffer.byteLength(line);
          if (!options) {
            resultBytes += bytes;
            if (
              events.length >= MAX_QUERY_EVENTS ||
              resultBytes > MAX_QUERY_BYTES
            )
              throw new EventHistoryLimitError();
            events.push(event);
            continue;
          }
          const row = {
            event,
            bytes,
            time,
            file,
            line: -lineNumber,
          };
          if (heap.length >= limit && compare(row, heap[0]!) <= 0) {
            truncated = true;
            continue;
          }
          heap.push(row);
          resultBytes += bytes;
          let index = heap.length - 1;
          while (index > 0) {
            const parent = Math.floor((index - 1) / 2);
            if (compare(heap[parent]!, heap[index]!) <= 0) break;
            [heap[parent], heap[index]] = [heap[index]!, heap[parent]!];
            index = parent;
          }
          while (heap.length > limit || resultBytes > MAX_QUERY_BYTES)
            popOldest();
        }
        // Never memoize partial observations or a file changed during the read.
        if (before === (await eventFileSignature(path)))
          this.timeBounds.set(name, { signature: before, min, max });
        else this.timeBounds.delete(name);
      } catch (error) {
        this.timeBounds.delete(name);
        if (options && error instanceof EventHistoryLimitError) {
          truncated = true;
          return result();
        }
        // Concurrent retention may remove a file; other I/O errors propagate.
        if (!isMissingFileError(error)) throw error;
      } finally {
        if (malformed.count)
          this.logger.warn('Skipped malformed event lines', {
            file: name,
            count: malformed.count,
            error: malformed.firstError,
          });
      }
    }
    return result();
  }

  async loadRecentEvents(): Promise<void> {
    try {
      if (!existsSync(this.eventLogPath)) {
        await mkdir(this.eventLogPath, { recursive: true });
        this.logger.debug('Created monitoring directory', {
          path: this.eventLogPath,
        });
        return;
      }

      const retention = await this.applyRetentionForCurrentDay();
      const files = await this.listEventLogFiles();
      const recentFiles = files.slice().reverse().slice(0, 2);

      this.logger.info('Discovered persisted event logs', {
        fileCount: files.length,
        recentFileCount: recentFiles.length,
        recentBytes: recentFiles.reduce((total, file) => total + file.size, 0),
        retainedBytes: files.reduce((total, file) => total + file.size, 0),
        removedFileCount: retention.removedFileCount,
        removedBytes: retention.removedBytes,
        retentionDays: this.retention.maxAgeDays,
        retentionMaxBytes: this.retention.maxBytes,
      });
    } catch (error) {
      this.logger.error('Failed to load events from disk', { error });
    }
  }

  /**
   * Appends one event as one NDJSON line. Writes are serialized: callers fire
   * and forget, and concurrent `appendFile` calls on separate descriptors
   * interleave once a line exceeds Node's 512 KiB write chunk, tearing both
   * lines into invalid JSON.
   */
  persist(event: any): Promise<void> {
    const write = this.writeQueue.then(() => this.persistNow(event));
    this.writeQueue = write.catch(() => {});
    return write;
  }

  private async persistNow(event: any): Promise<void> {
    try {
      if (!existsSync(this.eventLogPath)) {
        await mkdir(this.eventLogPath, { recursive: true });
      }

      try {
        await this.applyRetentionForCurrentDay();
      } catch (error) {
        this.logger.warn('Failed to apply monitoring event retention', {
          error,
        });
      }
      const logPath = this.getTodayEventLogPath();
      await appendEventLine(logPath, `${JSON.stringify(event)}\n`);
    } catch (error) {
      // Never the event: it can hold what a tool returned.
      this.logger.error('Failed to persist event', {
        error,
        operation: event?.[K.OP_NAME],
      });
    }
  }

  /**
   * Takes the words of deleted chats out of every day's file: what their tools
   * were given and returned, and what an agent thought. The times and numbers
   * stay for the usage figures. In line with the writes, and safe to repeat.
   */
  forget(conversationIds: readonly string[]): Promise<void> {
    const forgotten = this.writeQueue.then(async () => {
      if (!existsSync(this.eventLogPath)) return;
      for (const { path } of await this.listEventLogFiles())
        await forgetInFile(path, new Set(conversationIds));
    });
    this.writeQueue = forgotten.catch(() => {});
    return forgotten;
  }

  private getTodayEventLogPath(): string {
    const today = this.now().toISOString().split('T')[0];
    return join(this.eventLogPath, `events-${today}.ndjson`);
  }

  private async listEventLogFiles(): Promise<EventLogFile[]> {
    const names = await readdir(this.eventLogPath);
    const files = await Promise.all(
      names.flatMap((name) => {
        const match = EVENT_FILE_PATTERN.exec(name);
        if (!match) return [];
        const path = join(this.eventLogPath, name);
        return [
          stat(path)
            .then((info) => ({
              name,
              path,
              date: match[1],
              size: info.size,
            }))
            .catch((error) => {
              if (isMissingFileError(error)) return null;
              throw error;
            }),
        ];
      }),
    );
    return files
      .filter((file): file is EventLogFile => file !== null)
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  private async applyRetentionForCurrentDay(): Promise<RetentionResult> {
    const today = this.now().toISOString().split('T')[0];
    if (this.lastRetentionDay === today) {
      return { removedFileCount: 0, removedBytes: 0 };
    }
    if (this.retentionInFlight) {
      await this.retentionInFlight;
      if (this.lastRetentionDay === today) {
        return { removedFileCount: 0, removedBytes: 0 };
      }
    }

    const retention = this.applyRetention(today).then(
      (result) => {
        this.lastRetentionDay = today;
        return result;
      },
      (error) => {
        this.lastRetentionDay = today;
        throw error;
      },
    );
    this.retentionInFlight = retention;
    try {
      return await retention;
    } finally {
      if (this.retentionInFlight === retention) {
        this.retentionInFlight = undefined;
      }
    }
  }

  private async applyRetention(today: string): Promise<RetentionResult> {
    const files = await this.listEventLogFiles();
    const oldestRetainedDay = new Date(`${today}T00:00:00.000Z`);
    oldestRetainedDay.setUTCDate(
      oldestRetainedDay.getUTCDate() - (this.retention.maxAgeDays - 1),
    );
    const oldestRetainedDate = oldestRetainedDay.toISOString().split('T')[0];
    const remove = new Set(
      files
        .filter((file) => file.date !== today && file.date < oldestRetainedDate)
        .map((file) => file.name),
    );

    let retainedBytes = files
      .filter((file) => !remove.has(file.name))
      .reduce((total, file) => total + file.size, 0);
    for (const file of files) {
      if (retainedBytes <= this.retention.maxBytes) break;
      if (file.date === today || remove.has(file.name)) continue;
      remove.add(file.name);
      retainedBytes -= file.size;
    }

    const removedFiles = files.filter((file) => remove.has(file.name));
    await Promise.all(
      removedFiles.map(async (file) => {
        try {
          await unlink(file.path);
        } catch (error) {
          if (!isMissingFileError(error)) throw error;
        }
      }),
    );
    return {
      removedFileCount: removedFiles.length,
      removedBytes: removedFiles.reduce((total, file) => total + file.size, 0),
    };
  }
}

interface RetentionResult {
  removedFileCount: number;
  removedBytes: number;
}

function readPositiveInteger(
  value: string | undefined,
  fallback: number,
): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

/**
 * Writes the line with a single append `write`, so another appender (a second
 * Station process during a restart) cannot land inside it. A previous writer
 * killed mid-line leaves a tail with no newline; this line then starts on a
 * fresh one, so only the torn fragment is lost rather than this event too.
 */
async function appendEventLine(path: string, line: string): Promise<void> {
  const handle = await open(path, 'a+');
  try {
    const { size } = await handle.stat();
    let torn = false;
    if (size > 0) {
      const last = Buffer.alloc(1);
      await handle.read(last, 0, 1, size - 1);
      torn = last[0] !== 10;
    }
    const bytes = Buffer.from(torn ? `\n${line}` : line, 'utf8');
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesWritten } = await handle.write(
        bytes,
        offset,
        bytes.length - offset,
      );
      offset += bytesWritten;
    }
  } finally {
    await handle.close();
  }
}

/** Text that says nothing of what was talked about. */
const KEPT_OF_A_DELETED_CHAT: ReadonlySet<string> = new Set([
  K.TIMESTAMP,
  K.TRACE_ID,
  K.SPAN_KIND,
  K.OP_NAME,
  K.PROVIDER,
  K.MODEL,
  K.CONVERSATION_ID,
  K.FINISH_REASONS,
  K.AGENT_SLUG,
  K.USER_ID,
]);

/** The line without a deleted chat's words; nothing when nothing is left. */
function withoutWords(line: string, ids: ReadonlySet<string>) {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line);
  } catch {
    // Cut off by a stop. Nobody can read it, and it names the chat.
    return undefined;
  }
  if (
    ![event[K.CONVERSATION_ID], event[K.TRACE_ID]].some(
      (id) => typeof id === 'string' && ids.has(id),
    )
  )
    return line;
  if (event[K.OP_NAME] === OP.EXECUTE_TOOL) return undefined;
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(event).filter(
        ([key, value]) =>
          typeof value === 'number' ||
          typeof value === 'boolean' ||
          KEPT_OF_A_DELETED_CHAT.has(key),
      ),
    ),
  );
}

/** The chat and the trace of a line, without reading the rest of it. */
const CHAT_OF_A_LINE = new RegExp(
  `"(?:${[K.CONVERSATION_ID, K.TRACE_ID]
    .map((key) => key.replaceAll('.', '\\.'))
    .join('|')})":("(?:[^"\\\\]|\\\\.)*")`,
  'g',
);

/** Whether the line may be of one of these chats. One look for each line. */
function names(line: string, ids: ReadonlySet<string>): boolean {
  // Cut off by a stop: what it names may be cut off too.
  if (!line.endsWith('}')) return [...ids].some((id) => line.includes(id));
  for (const [, value] of line.matchAll(CHAT_OF_A_LINE))
    if (ids.has(JSON.parse(value!) as string)) return true;
  return false;
}

async function forgetInFile(
  path: string,
  ids: ReadonlySet<string>,
): Promise<void> {
  const next = `${path}.next`;
  const output = await open(next, 'w', 0o600);
  let changed = false;
  try {
    let pending: string[] = [];
    let size = 0;
    const flush = async () => {
      if (pending.length) await output.writeFile(`${pending.join('\n')}\n`);
      pending = [];
      size = 0;
    };
    for await (const line of createInterface({
      input: createReadStream(path, 'utf8'),
      crlfDelay: Number.POSITIVE_INFINITY,
    })) {
      const kept = names(line, ids) ? withoutWords(line, ids) : line;
      changed ||= kept !== line;
      if (kept === undefined) continue;
      pending.push(kept);
      size += kept.length;
      if (size > MIB) await flush();
    }
    await flush();
    await output.close();
    if (changed) await rename(next, path);
    else await unlink(next);
  } catch (error) {
    await output.close().catch(() => {});
    await unlink(next).catch(() => {});
    throw error;
  }
}

async function eventFileSignature(path: string): Promise<string> {
  const info = await stat(path, { bigint: true });
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}
