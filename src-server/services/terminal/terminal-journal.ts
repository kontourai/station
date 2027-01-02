import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rm,
  unlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod/v3';
import { TerminalOutputSanitizer } from './terminal-output-sanitizer.js';

const sizeSchema = z
  .object({
    cols: z.number().int().min(1).max(1000),
    rows: z.number().int().min(1).max(1000),
  })
  .strict();
/**
 * An output record, or (#4625) a resize record: `data` is empty and `resize`
 * is the terminal's size from this record on. Journals written before resize
 * records have none and replay as before, at the viewer's size.
 */
const recordSchema = z
  .object({
    seq: z.number().int().positive().safe(),
    data: z.string(),
    resize: sizeSchema.optional(),
  })
  .strict();
type JournalRecord = z.infer<typeof recordSchema>;
export type TerminalJournalSize = z.infer<typeof sizeSchema>;
type PendingAppend = {
  bytes: number;
  resolve: () => void;
  reject: (error: unknown) => void;
} & ({ data: string } | { resize: TerminalJournalSize });
type Segment = {
  name: string;
  bytes: number;
  lines: number;
  first: number;
  last: number;
};

export interface TerminalJournalOptions {
  persist: boolean;
  maxBytes: number;
  maxLines: number;
  tailBytes: number;
  tailLines: number;
  segmentBytes: number;
  maxPendingBytes: number;
}

const defaults: TerminalJournalOptions = {
  persist: true,
  maxBytes: 16 * 1024 * 1024,
  maxLines: 5000,
  tailBytes: 2 * 1024 * 1024,
  tailLines: 5000,
  segmentBytes: 64 * 1024,
  maxPendingBytes: 1024 * 1024,
};

/** Dropping the oldest segment costs at most this share of the line limit. */
const SEGMENTS_PER_LIMIT = 16;

function lineBreaks(data: string): number {
  return data.match(/\n/g)?.length ?? 0;
}

/** Output keeps its UTF-8 budget; empty resize data still costs metadata. */
function retainedRecordBytes(record: JournalRecord): number {
  return record.resize
    ? Buffer.byteLength(`${JSON.stringify(record)}\n`)
    : Math.max(1, Buffer.byteLength(record.data));
}

export function resolveTerminalJournalOptions(
  input: Partial<TerminalJournalOptions> = {},
): TerminalJournalOptions {
  const options = { ...defaults, ...input };
  for (const key of [
    'maxBytes',
    'tailBytes',
    'segmentBytes',
    'maxPendingBytes',
  ] as const) {
    if (
      !Number.isSafeInteger(options[key]) ||
      options[key] < 1024 ||
      options[key] > 1024 ** 3
    )
      throw new Error(`Invalid terminal journal ${key}`);
  }
  for (const key of ['maxLines', 'tailLines'] as const) {
    if (
      !Number.isSafeInteger(options[key]) ||
      options[key] < 2 ||
      options[key] > 1_000_000
    )
      throw new Error(`Invalid terminal journal ${key}`);
  }
  return options;
}

/** Output is sanitized before sequencing; disk segments are never rewritten. */
export class TerminalJournal {
  private readonly options: TerminalJournalOptions;
  private readonly sanitizer = new TerminalOutputSanitizer();
  private tail: (JournalRecord | undefined)[] = [];
  /** Where the kept tail starts, so dropping a record moves nothing. */
  private tailStart = 0;
  /** The newest sequence memory-only retention has dropped. */
  private droppedThrough = 0;
  private tailBytes = 0;
  private tailLines = 0;
  private segments: Segment[] = [];
  private nextSeq = 1;
  private queue: Promise<void> = Promise.resolve();
  private queuedBytes = 0;
  private pendingAppends: PendingAppend[] = [];
  /** The size of the last resize record, restated by each new segment. */
  private size: TerminalJournalSize | undefined;
  private appendScheduled = false;
  private failure: unknown;
  private sealed = false;
  private retired = false;

  constructor(
    private readonly directory: string,
    options: Partial<TerminalJournalOptions> = {},
  ) {
    this.options = resolveTerminalJournalOptions(options);
  }

  async load(): Promise<void> {
    if (!this.options.persist) return;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const names = (await readdir(this.directory))
      .filter((name) => /^\d{16}\.jsonl$/.test(name))
      .sort();
    let previous = 0;
    for (const name of names) {
      const text = await readFile(join(this.directory, name), 'utf8');
      // An interrupted append is unavailable, never silently presented as a
      // complete durable stream. The operator can retain it for diagnosis.
      if (!text.endsWith('\n'))
        throw new Error('Incomplete terminal journal segment');
      const records = this.decode(text);
      if (!records.length) throw new Error('Empty terminal journal segment');
      let count = 0;
      for (const record of records) {
        if (previous && record.seq !== previous + 1)
          throw new Error('Terminal journal sequence gap');
        previous = record.seq;
        count += lineBreaks(record.data);
        this.remember(record);
      }
      this.segments.push({
        name,
        bytes: Buffer.byteLength(text),
        lines: count,
        first: records[0]!.seq,
        last: previous,
      });
    }
    this.nextSeq = previous + 1;
    // A journal reopened by a new writer (a restarted session, possibly in
    // another process) continues numbering in a new segment, so an earlier
    // run's records are never mixed into the same file as the next run's.
    this.sealed = this.segments.length > 0;
    await this.compact();
  }

  append(data: string): Promise<void> {
    if (this.retired)
      return Promise.reject(new Error('Terminal journal retired'));
    if (this.failure) return Promise.reject(this.failure);
    const bytes = Buffer.byteLength(data);
    if (this.queuedBytes + bytes > this.options.maxPendingBytes) {
      this.failure = new Error('Terminal journal writer overloaded');
      return Promise.reject(this.failure);
    }
    this.queuedBytes += bytes;
    const task = new Promise<void>((resolve, reject) => {
      this.pendingAppends.push({ data, bytes, resolve, reject });
    });
    if (!this.appendScheduled) this.scheduleAppends();
    return task;
  }

  /**
   * Records that output from here on is written for a `cols`x`rows`
   * terminal (#4625), in order with the output appended around it. A size
   * equal to the last recorded one adds nothing. Replay applies it, so a
   * screen repainted for one size is not replayed over lines at another.
   */
  resize(cols: number, rows: number): Promise<void> {
    if (this.retired)
      return Promise.reject(new Error('Terminal journal retired'));
    if (this.failure) return Promise.reject(this.failure);
    const resize = sizeSchema.parse({ cols, rows });
    const bytes = retainedRecordBytes({
      seq: Number.MAX_SAFE_INTEGER,
      data: '',
      resize,
    });
    if (this.queuedBytes + bytes > this.options.maxPendingBytes) {
      this.failure = new Error('Terminal journal writer overloaded');
      return Promise.reject(this.failure);
    }
    this.queuedBytes += bytes;
    const task = new Promise<void>((resolve, reject) => {
      this.pendingAppends.push({ resize, bytes, resolve, reject });
    });
    if (!this.appendScheduled) this.scheduleAppends();
    return task;
  }

  private scheduleAppends(): void {
    const batch = this.pendingAppends;
    this.appendScheduled = true;
    this.queue = this.queue.then(async () => {
      if (this.pendingAppends === batch) {
        this.pendingAppends = [];
        this.appendScheduled = false;
      }
      let failed = false;
      try {
        if (this.failure) throw this.failure;
        // Output between resizes is sanitized as one stream, as before.
        const items: { data: string; resize?: TerminalJournalSize }[] = [];
        let output = '';
        const takeOutput = () => {
          if (output)
            for (const data of this.chunks(this.sanitizer.append(output)))
              items.push({ data });
          output = '';
        };
        for (const item of batch)
          if ('data' in item) output += item.data;
          else {
            takeOutput();
            items.push({ data: '', resize: item.resize });
          }
        takeOutput();
        await this.appendRecords(items);
        if (this.failure) throw this.failure;
      } catch (error) {
        failed = true;
        this.failure = error;
      }
      this.queuedBytes -= batch.reduce((sum, item) => sum + item.bytes, 0);
      for (const item of batch) {
        if (failed) item.reject(this.failure);
        else item.resolve();
      }
    });
  }

  /** The last numbered record, 0 before any; settled appends only. */
  get lastSeq(): number {
    return this.nextSeq - 1;
  }

  get backpressured(): boolean {
    return this.queuedBytes >= this.options.maxPendingBytes / 2;
  }
  get drained(): boolean {
    return this.queuedBytes <= this.options.maxPendingBytes / 4;
  }

  read(fromSeq = 0, maxReadBytes = Number.MAX_SAFE_INTEGER) {
    // Seal the queued batch so later appends cannot jump this read barrier.
    if (this.appendScheduled) {
      this.pendingAppends = [];
      this.appendScheduled = false;
    }
    const task = this.queue.then(() =>
      this.readSnapshot(fromSeq, maxReadBytes),
    );
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async readSnapshot(fromSeq: number, maxReadBytes: number) {
    if (this.retired) throw new Error('Terminal journal retired');
    if (!Number.isSafeInteger(maxReadBytes) || maxReadBytes < 2048)
      throw new Error('Invalid terminal journal read limit');
    if (!Number.isSafeInteger(fromSeq) || fromSeq < 0)
      throw new Error('Invalid terminal journal sequence');
    if (this.failure) throw this.failure;
    const oldest = this.tail[this.tailStart]?.seq ?? this.nextSeq;
    const firstSeq = this.options.persist
      ? (this.segments[0]?.first ?? this.nextSeq)
      : oldest;
    const lastSeq = this.nextSeq - 1;
    if (fromSeq > lastSeq)
      throw new Error('Terminal journal sequence is in the future');
    // In memory the first record can be a size standing in for dropped output.
    const reset = this.options.persist
      ? fromSeq < firstSeq - 1
      : fromSeq < this.droppedThrough;
    const start = reset ? 0 : fromSeq;
    const records: JournalRecord[] = [];
    let bytes = 0;
    const take = (record: JournalRecord) => {
      if (record.seq <= start) return true;
      const size = retainedRecordBytes(record);
      if (bytes + size > maxReadBytes) return false;
      records.push(record);
      bytes += size;
      return true;
    };
    if (!this.options.persist || start >= oldest - 1) {
      // Tail sequences are contiguous, even when a size replaces dropped output.
      const firstIndex = this.tailStart + Math.max(0, start - oldest + 1);
      for (let index = firstIndex; index < this.tail.length; index++)
        if (!take(this.tail[index]!)) break;
    } else {
      outer: for (const segment of this.segments) {
        if (segment.last <= start) continue;
        for (const record of this.decode(
          await readFile(join(this.directory, segment.name), 'utf8'),
        ))
          if (!take(record)) break outer;
      }
    }
    return { firstSeq, lastSeq, reset, records };
  }

  /** Retention owns this directory only after its shell has ended. */
  async discard(): Promise<void> {
    this.retired = true;
    await this.queue;
    await rm(this.directory, { recursive: true, force: true });
  }

  async flush(): Promise<void> {
    await this.queue;
    if (this.failure) throw this.failure;
  }

  seal(): void {
    this.sealed = true;
  }

  private *chunks(data: string): Generator<string> {
    const limit = Math.min(
      2048,
      Math.floor(this.options.tailBytes / 8),
      Math.floor(this.options.maxBytes / 8),
      Math.floor(this.options.segmentBytes / 8),
    );
    const lineLimit = Math.min(this.options.maxLines, this.options.tailLines);
    // Even all newlines fit. Copy each record so a short retained tail
    // cannot keep an entire output burst alive through string slices.
    if (lineLimit > limit && Buffer.byteLength(data) === data.length) {
      const ascii = Buffer.from(data);
      for (let start = 0; start < ascii.length; start += limit)
        yield ascii.toString('ascii', start, start + limit);
      return;
    }
    let text = '';
    let bytes = 0;
    let newlines = 0;
    for (const char of data) {
      const size = Buffer.byteLength(char);
      if (
        bytes + size > limit ||
        newlines + (char === '\n' ? 1 : 0) >= lineLimit
      ) {
        if (text) yield text;
        text = '';
        bytes = 0;
        newlines = 0;
      }
      text += char;
      bytes += size;
      if (char === '\n') newlines++;
    }
    if (text) yield text;
  }

  private async appendRecords(
    items: Iterable<{ data: string; resize?: TerminalJournalSize }>,
  ): Promise<void> {
    if (this.failure) throw this.failure;
    let segment = this.segments.at(-1);
    // Compaction drops whole segments, so none may hold much of the history:
    // short lines would otherwise put all of it in one.
    const segmentLines = Math.ceil(this.options.maxLines / SEGMENTS_PER_LIMIT);
    /** The size in effect after the records so far. */
    let size = this.size;
    let records: JournalRecord[] = [];
    let encoded = '';
    let bytes = 0;
    let lines = 0;
    const flush = async () => {
      if (!records.length) return;
      if (this.options.persist) {
        await appendFile(join(this.directory, segment!.name), encoded, {
          mode: 0o600,
        });
        segment!.bytes += bytes;
        segment!.lines += lines;
        segment!.last = records.at(-1)!.seq;
      }
      for (const record of records) {
        this.nextSeq++;
        this.remember(record);
      }
      records = [];
      encoded = '';
      bytes = 0;
      lines = 0;
      await this.compact();
    };
    const push = (record: JournalRecord) => {
      const text = `${JSON.stringify(record)}\n`;
      records.push(record);
      encoded += text;
      bytes += Buffer.byteLength(text);
      lines += lineBreaks(record.data);
      if (record.resize) size = record.resize;
    };
    for (const item of items) {
      if (
        item.resize &&
        size?.cols === item.resize.cols &&
        size.rows === item.resize.rows
      )
        continue;
      let record: JournalRecord = {
        seq: this.nextSeq + records.length,
        data: item.data,
        ...(item.resize && { resize: item.resize }),
      };
      // Only disk segments need encoded lengths. Keep the original string
      // length checks for oversized batches with a custom writer budget.
      if (
        !this.options.persist &&
        this.queuedBytes <= defaults.maxPendingBytes
      ) {
        records.push(record);
        if (record.resize) size = record.resize;
        continue;
      }
      const length = Buffer.byteLength(`${JSON.stringify(record)}\n`);
      const newlines = lineBreaks(item.data);
      if (
        this.options.persist &&
        (this.sealed ||
          !segment ||
          segment.bytes + bytes + length >
            Math.min(this.options.segmentBytes, this.options.maxBytes) ||
          segment.lines + lines + newlines + 1 > segmentLines)
      ) {
        await flush();
        segment = {
          name: `${String(record.seq).padStart(16, '0')}.jsonl`,
          bytes: 0,
          lines: 0,
          first: record.seq,
          last: record.seq,
        };
        this.segments.push(segment);
        this.sealed = false;
        // Compaction drops whole segments, so each one opens with the size
        // its output was written for (#4625).
        if (size && !item.resize) {
          push({ seq: record.seq, data: '', resize: size });
          record = { ...record, seq: record.seq + 1 };
        }
      }
      push(record);
    }
    await flush();
  }

  private remember(record: JournalRecord): void {
    if (record.resize) this.size = record.resize;
    this.tail.push(record);
    this.tailBytes += retainedRecordBytes(record);
    this.tailLines += lineBreaks(record.data);
    while (
      this.tailBytes > this.options.tailBytes ||
      this.tailLines - this.oldestTailLines() >= this.options.tailLines
    )
      this.evictTailRecord();
    // Reclaim dropped slots once they outnumber the kept ones.
    if (this.tailStart > 1024 && this.tailStart * 2 > this.tail.length) {
      this.tail = this.tail.slice(this.tailStart);
      this.tailStart = 0;
    }
  }

  /** The line breaks {@link evictTailRecord} would drop next. */
  private oldestTailLines(): number {
    const first = this.tail[this.tailStart];
    const next = this.tail[this.tailStart + 1];
    if (!first) return 0;
    const dropped =
      first.resize && next && !this.options.persist ? next : first;
    return lineBreaks(dropped.data);
  }

  /**
   * Drops the oldest record. Without disk segments to reread, the size that
   * output was written for takes the dropped record's place, so what is kept
   * still replays at its own size (#4625).
   */
  private evictTailRecord(): void {
    const first = this.forgetTailRecord();
    if (this.options.persist) return;
    this.droppedThrough = first.seq;
    const next = this.tail[this.tailStart];
    if (!first.resize || !next || next.resize) return;
    const { seq } = this.forgetTailRecord();
    this.droppedThrough = seq;
    const size: JournalRecord = { seq, data: '', resize: first.resize };
    this.tail[--this.tailStart] = size;
    this.tailBytes += retainedRecordBytes(size);
  }

  private forgetTailRecord(): JournalRecord {
    const first = this.tail[this.tailStart]!;
    this.tail[this.tailStart++] = undefined;
    this.tailBytes -= retainedRecordBytes(first);
    this.tailLines -= lineBreaks(first.data);
    return first;
  }

  private async compact(): Promise<void> {
    let bytes = this.segments.reduce((sum, segment) => sum + segment.bytes, 0);
    let count = this.segments.reduce((sum, segment) => sum + segment.lines, 0);
    while (
      this.segments.length > 1 &&
      (bytes > this.options.maxBytes ||
        count - this.segments[0]!.lines >= this.options.maxLines)
    ) {
      const first = this.segments[0]!;
      try {
        // Oldest first, so an interrupted trim leaves no gap.
        await unlink(join(this.directory, first.name));
      } catch (error) {
        // Too much history is no reason to end the terminal: the next
        // append tries again.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') break;
      }
      this.segments.shift();
      bytes -= first.bytes;
      count -= first.lines;
    }
    const firstSeq = this.segments[0]?.first;
    while (
      firstSeq !== undefined &&
      (this.tail[this.tailStart]?.seq ?? firstSeq) < firstSeq
    )
      this.forgetTailRecord();
  }

  private decode(text: string): JournalRecord[] {
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => recordSchema.parse(JSON.parse(line)));
  }
}
