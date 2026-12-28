import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import {
  chmod,
  link,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  type StationDailyPing,
  TELEMETRY_OUTBOX_LIMITS,
  type TelemetryConfirmationReceipt,
  type TelemetryLiteNoticeReceipt,
  type TelemetryOutboxEntry,
} from '@kontourai/station-contracts/product-telemetry';
import {
  mutateJsonFile,
  publishJsonFileWithOwnedLock,
  readJsonFile,
} from '@kontourai/station-shared/json-file-storage';

type Publisher =
  import('@kontourai/station-contracts/product-telemetry').TelemetryPublisherId;
export interface TelemetryDailyState {
  lowerings?: Partial<Record<Publisher, { at: string; feedbackSent: boolean }>>;
  feedbackDays?: Partial<Record<Publisher, string>>;
  firstRun: string;
  lastActiveDay: string;
  lastActiveWeek: string;
  lastActiveMonth: string;
  day: string;
  ping: { -readonly [K in keyof StationDailyPing]: StationDailyPing[K] };
  previous?: { day: string; ping: StationDailyPing };
  reported: Partial<Record<Publisher, string>>;
  engineFailures: Partial<
    Record<StationDailyPing['engines_used_today'][number], number>
  >;
  attempted: Partial<Record<Publisher, string>>;
  notices: Partial<Record<Publisher, TelemetryLiteNoticeReceipt>>;
  confirmations?: Partial<Record<Publisher, TelemetryConfirmationReceipt>>;
  /**
   * A yes given under earlier words was taken back and is asked about once
   * more, so the question can say why. Gone with the next answer.
   */
  askedAgain?: true;
  /**
   * The UTC day sharing last became active, per destination. Only later days
   * are reported. A destination that is not sharing has no entry; the whole
   * map is missing only in a home an older version last wrote.
   */
  sharingSince?: Partial<Record<Publisher, string>>;
}

/** A tier map as the app config stores it, or null when it holds none. */
export type PendingConsentTiers = Record<
  string,
  'off' | 'lite' | 'full'
> | null;

/**
 * One record a usage-sharing choice writes, with what it replaces and exactly
 * what it will write. A receipt file's bytes are kept raw (base64), so a
 * malformed or oddly formatted old file is put back exactly; a notice is the
 * entry that stood for that destination, or null. Both are recorded before the
 * choice writes anything. A record is put back only while it still holds
 * `intended`, so a write another part of Station made in between survives.
 */
export type PendingConsentRecord =
  | {
      kind: 'receipt';
      publisher: 'kontour' | 'operator';
      before: string | null;
      intended: string;
    }
  | {
      kind: 'notice';
      publisher: 'kontour' | 'operator';
      before: TelemetryLiteNoticeReceipt | null;
      intended: TelemetryLiteNoticeReceipt;
    };

/**
 * The durable record of a choice whose receipts and preference are being
 * written. Created, whole, before anything lands, under the per-home lock. While
 * it exists nothing is admitted for delivery, and whoever finds it undoes both
 * stores from its own contents: the tier in `app.json` (`tier`, once the choice
 * has one) and every record that still holds what the choice wrote.
 */
export interface PendingConsentJournal {
  version: 1;
  id: string;
  startedAt: string;
  tier: { prior: PendingConsentTiers; intended: PendingConsentTiers } | null;
  records: PendingConsentRecord[];
}

/** The journal is there but cannot be trusted: nothing is admitted on it. */
class TelemetryConsentJournalError extends Error {
  constructor(detail: string) {
    super(`The pending usage-sharing record is not readable (${detail}).`);
    this.name = 'TelemetryConsentJournalError';
  }
}

/** The per-home lock is held by a live process for longer than a caller waits. */
export class TelemetryConsentBusyError extends Error {
  constructor() {
    super('Another usage-sharing change is in progress. Try again.');
    this.name = 'TelemetryConsentBusyError';
  }
}

/** A held per-home consent lock. */
export interface ConsentLock {
  /** Still ours: not broken as stale by another process. */
  stillHeld(): Promise<boolean>;
  /** Gives it up, only if it is still ours. */
  release(): Promise<void>;
}

/** How long a caller waits for a lock a live process holds. */
export const consentLockTiming = { waitMs: 20_000, pollMs: 15 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTiers(value: unknown): PendingConsentTiers {
  if (value === null) return null;
  if (!isRecord(value)) throw new TelemetryConsentJournalError('tier');
  for (const tier of Object.values(value))
    if (tier !== 'off' && tier !== 'lite' && tier !== 'full')
      throw new TelemetryConsentJournalError('tier');
  return value as PendingConsentTiers;
}

function parseNotice(
  value: unknown,
  publisher: Publisher,
  where: string,
): TelemetryLiteNoticeReceipt {
  if (
    !isRecord(value) ||
    value.publisher !== publisher ||
    typeof value.inventoryRevision !== 'string' ||
    typeof value.shownAt !== 'string'
  )
    throw new TelemetryConsentJournalError(where);
  return {
    publisher,
    inventoryRevision: value.inventoryRevision,
    shownAt: value.shownAt,
  };
}

/**
 * Reads a journal strictly: the schema, every field of every record, and the
 * kinds. Anything else is an error, never a journal with the odd entry skipped.
 */
function parseConsentJournal(raw: string): PendingConsentJournal {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new TelemetryConsentJournalError('not JSON');
  }
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.id !== 'string' ||
    value.id === '' ||
    typeof value.startedAt !== 'string' ||
    !Array.isArray(value.records)
  )
    throw new TelemetryConsentJournalError('schema');
  let tier: PendingConsentJournal['tier'] = null;
  if (value.tier !== null) {
    if (!isRecord(value.tier)) throw new TelemetryConsentJournalError('tier');
    tier = {
      prior: parseTiers(value.tier.prior),
      intended: parseTiers(value.tier.intended),
    };
  }
  const records = value.records.map((entry, index): PendingConsentRecord => {
    const where = `record ${index}`;
    if (
      !isRecord(entry) ||
      (entry.publisher !== 'kontour' && entry.publisher !== 'operator')
    )
      throw new TelemetryConsentJournalError(where);
    if (entry.kind === 'receipt') {
      if (
        (entry.before !== null && typeof entry.before !== 'string') ||
        typeof entry.intended !== 'string'
      )
        throw new TelemetryConsentJournalError(where);
      return {
        kind: 'receipt',
        publisher: entry.publisher,
        before: entry.before,
        intended: entry.intended,
      };
    }
    if (entry.kind === 'notice')
      return {
        kind: 'notice',
        publisher: entry.publisher,
        before:
          entry.before === null
            ? null
            : parseNotice(entry.before, entry.publisher, where),
        intended: parseNotice(entry.intended, entry.publisher, where),
      };
    throw new TelemetryConsentJournalError(where);
  });
  return {
    version: 1,
    id: value.id,
    startedAt: value.startedAt,
    tier,
    records,
  };
}

/**
 * Lock owners this process holds right now. A lock that names this process but
 * an owner not in here was left by an earlier run whose process id has been
 * reused (a restarted container, a recycled Windows pid): its writer is gone.
 */
const heldLockOwners = new Set<string>();

function lockIsStale(holder: { owner: string; pid: number }): boolean {
  return holder.pid === process.pid
    ? !heldLockOwners.has(holder.owner)
    : !processIsAlive(holder.pid);
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    // No such process: gone. Anything else (no permission) means it exists.
    return error?.code !== 'ESRCH';
  }
}

/** Atomic read/derive/publish also serializes two processes sharing a home. */
export class TelemetryLocalState {
  private readonly homeDir: string;
  private readonly dailyPath: string;
  private readonly outboxPath: string;
  private readonly consentJournalPath: string;
  private readonly consentLockPath: string;
  private heldLocks = 0;
  constructor(homeDir: string) {
    this.homeDir = homeDir;
    this.consentJournalPath = join(
      homeDir,
      'config',
      'telemetry-consent-pending.json',
    );
    this.consentLockPath = join(homeDir, 'config', 'telemetry-consent.lock');
    this.dailyPath = join(homeDir, 'config', 'telemetry-daily.json');
    this.outboxPath = join(homeDir, 'config', 'telemetry-outbox.json');
  }
  /**
   * Whether a usage-sharing choice is unfinished: nothing may be admitted.
   * Only a missing file clears it; a file that cannot be examined at all is
   * treated as standing.
   */
  pendingConsent(): boolean {
    try {
      statSync(this.consentJournalPath);
      return true;
    } catch (error: any) {
      return error?.code !== 'ENOENT';
    }
  }
  /** This object holds the per-home lock now (a choice is being applied). */
  holdsConsentLock(): boolean {
    return this.heldLocks > 0;
  }
  /**
   * The one owner of every consent mutation under this home: a choice and its
   * preference, recovery of an unfinished one, and each separate receipt
   * writer. The lock is a file created exclusively and holding its owner and
   * process; it is never broken by age. A lock whose process is gone is
   * broken, by renaming it away, so the break itself is atomic. A lock file
   * that cannot be read is not broken either: it is a standing refusal until
   * a person removes it (docs/reference/usage-telemetry.md).
   */
  async acquireConsentLock(): Promise<ConsentLock> {
    await mkdir(join(this.homeDir, 'config'), { recursive: true, mode: 0o700 });
    const owner = randomUUID();
    const body = `${JSON.stringify({ owner, pid: process.pid })}\n`;
    const give = performance.now() + consentLockTiming.waitMs;
    for (;;) {
      // Named as ours before the file exists, so another lock in this process
      // never reads a lock we have just created as a leftover.
      heldLockOwners.add(owner);
      try {
        const file = await open(this.consentLockPath, 'wx', 0o600);
        try {
          await file.writeFile(body);
          await file.sync();
        } finally {
          await file.close();
        }
        break;
      } catch (error: any) {
        heldLockOwners.delete(owner);
        if (error?.code !== 'EEXIST') throw error;
      }
      const holder = await this.readLockHolder();
      if (holder && lockIsStale(holder)) {
        const graveyard = `${this.consentLockPath}.broken.${randomUUID()}`;
        try {
          await rename(this.consentLockPath, graveyard);
        } catch (error: any) {
          if (error?.code === 'ENOENT') continue;
          // Held open for a moment by something else (Windows): try again.
          if (error?.code !== 'EPERM' && error?.code !== 'EBUSY') throw error;
          if (performance.now() >= give) throw new TelemetryConsentBusyError();
          await new Promise<void>((resolve) =>
            setTimeout(resolve, consentLockTiming.pollMs),
          );
          continue;
        }
        // The file renamed away must be the one judged dead; if another
        // process replaced it first, give that one back.
        const moved = await readFile(graveyard, 'utf8').catch(() => '');
        if (!moved.includes(holder.owner))
          await link(graveyard, this.consentLockPath).catch(() => undefined);
        await rm(graveyard, { force: true });
        continue;
      }
      if (performance.now() >= give) throw new TelemetryConsentBusyError();
      await new Promise<void>((resolve) =>
        setTimeout(resolve, consentLockTiming.pollMs),
      );
    }
    this.heldLocks += 1;
    let released = false;
    return {
      stillHeld: async () =>
        !released && (await this.readLockHolder())?.owner === owner,
      release: async () => {
        if (released) return;
        released = true;
        this.heldLocks -= 1;
        // A file that cannot be removed now (a scanner holding it, on Windows)
        // must not turn a finished choice into a failure: once the owner is no
        // longer held it names this process and a stranger, so the next
        // caller breaks it. The owner stays held until the file is gone, so
        // no waiter reads a lock that is being removed as a leftover.
        try {
          if ((await this.readLockHolder())?.owner === owner)
            await rm(this.consentLockPath, { force: true });
        } catch {
          /* left for the next caller to break */
        } finally {
          heldLockOwners.delete(owner);
        }
      },
    };
  }
  private async readLockHolder(): Promise<
    { owner: string; pid: number } | undefined
  > {
    try {
      const value: unknown = JSON.parse(
        await readFile(this.consentLockPath, 'utf8'),
      );
      if (
        isRecord(value) &&
        typeof value.owner === 'string' &&
        typeof value.pid === 'number'
      )
        return { owner: value.owner, pid: value.pid };
    } catch {
      /* unreadable: not provably dead, so never broken */
    }
    return undefined;
  }
  /** Runs `work` while holding the lock. */
  async withConsentLock<T>(work: () => Promise<T>): Promise<T> {
    const lock = await this.acquireConsentLock();
    try {
      return await work();
    } finally {
      await lock.release();
    }
  }
  /**
   * The standing journal, or undefined only when the file is confirmed absent
   * by an actual read. A file that cannot be read or does not validate throws.
   */
  async readConsentJournal(): Promise<PendingConsentJournal | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.consentJournalPath, 'utf8');
    } catch (error: any) {
      if (error?.code === 'ENOENT') return undefined;
      throw new TelemetryConsentJournalError(String(error?.code ?? 'read'));
    }
    return parseConsentJournal(raw);
  }
  /** Creates the journal; refused if any journal (or file) stands. */
  async createConsentJournal(journal: PendingConsentJournal): Promise<void> {
    const file = await open(this.consentJournalPath, 'wx', 0o600);
    try {
      await file.writeFile(`${JSON.stringify(journal)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
  }
  /** Replaces the journal, only while the one standing is `journal.id`. */
  async replaceConsentJournal(journal: PendingConsentJournal): Promise<void> {
    if ((await this.readConsentJournal())?.id !== journal.id)
      throw new TelemetryConsentJournalError('not this choice');
    await publishJsonFileWithOwnedLock(this.consentJournalPath, journal, {
      indent: null,
      trailingNewline: true,
    });
  }
  /** Removes the journal, only while the one standing is `id`. */
  async removeConsentJournal(id: string): Promise<void> {
    if ((await this.readConsentJournal())?.id !== id)
      throw new TelemetryConsentJournalError('not this choice');
    await rm(this.consentJournalPath, { force: true });
  }
  notices(): TelemetryDailyState['notices'] {
    return this.dailySnapshot()?.notices ?? {};
  }
  confirmations(): NonNullable<TelemetryDailyState['confirmations']> {
    return this.dailySnapshot()?.confirmations ?? {};
  }
  dailySnapshot() {
    return readJsonFile<TelemetryDailyState | null>(this.dailyPath, null, {
      maxBytes: 16 * 1024,
      label: 'Telemetry daily state',
    });
  }
  private disclosurePath(publisher: 'kontour' | 'operator'): string {
    const filename =
      publisher === 'kontour'
        ? 'usage-telemetry-disclosure-kontour.json'
        : 'usage-telemetry-disclosure.json';
    return join(this.homeDir, 'config', filename);
  }
  /**
   * A receipt file's bytes exactly as they stand (base64), or null when there
   * is none. A read that fails for any other reason fails the choice: a file
   * that cannot be read cannot be put back.
   */
  async readReceiptBytes(
    publisher: 'kontour' | 'operator',
  ): Promise<string | null> {
    try {
      return (await readFile(this.disclosurePath(publisher))).toString(
        'base64',
      );
    } catch (error: any) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }
  /** Writes back exactly these bytes (base64), or removes the file for null. */
  async writeReceiptBytes(
    publisher: 'kontour' | 'operator',
    bytes: string | null,
  ): Promise<void> {
    const path = this.disclosurePath(publisher);
    if (bytes === null) {
      await rm(path, { force: true });
      return;
    }
    const configDir = join(this.homeDir, 'config');
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    await chmod(configDir, 0o700);
    const temporary = `${path}.${process.pid}.${randomUUID()}.restore`;
    try {
      await writeFile(temporary, Buffer.from(bytes, 'base64'), { mode: 0o600 });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
    await chmod(path, 0o600);
  }
  async readDisclosure(publisher: 'kontour' | 'operator'): Promise<unknown> {
    return JSON.parse(await readFile(this.disclosurePath(publisher), 'utf8'));
  }
  async writeDisclosure(
    publisher: 'kontour' | 'operator',
    receipt: {
      acknowledgedAt: string;
      inventoryRevision: string;
      publisher?: 'kontour';
      destination?: string;
    },
  ): Promise<void> {
    const configDir = join(this.homeDir, 'config');
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    await chmod(configDir, 0o700);
    const path = this.disclosurePath(publisher);
    await publishJsonFileWithOwnedLock(path, receipt, {
      indent: null,
      trailingNewline: true,
    });
    await chmod(path, 0o600);
  }
  /** The daily state file is confirmed absent (not merely unreadable). */
  dailyStateIsAbsent(): boolean {
    try {
      statSync(this.dailyPath);
      return false;
    } catch (error: any) {
      return error?.code === 'ENOENT';
    }
  }
  daily(update: (state: TelemetryDailyState | null) => TelemetryDailyState) {
    return mutateJsonFile<TelemetryDailyState | null>(
      this.dailyPath,
      null,
      update,
      { maxBytes: 16 * 1024, label: 'Telemetry daily state' },
    );
  }
  publisherDaily<T>(
    publisher: Publisher,
    update: (state: T | null) => T | null,
  ) {
    const key = createHash('sha256').update(publisher).digest('hex');
    return mutateJsonFile<T | null>(
      join(this.homeDir, 'config', 'telemetry-publishers', `${key}.json`),
      null,
      update,
      { maxBytes: 256 * 1024, label: 'Publisher telemetry state' },
    );
  }
  async outbox(publisher?: Publisher): Promise<TelemetryOutboxEntry[]> {
    const entries = await this.updateOutbox();
    return entries.filter(
      (entry) => !publisher || entry.publisher === publisher,
    );
  }
  async record(entry: TelemetryOutboxEntry): Promise<void> {
    await this.updateOutbox(entry);
  }
  private updateOutbox(entry?: TelemetryOutboxEntry) {
    const cutoff =
      Date.now() - TELEMETRY_OUTBOX_LIMITS.retentionDays * 86_400_000;
    return mutateJsonFile<TelemetryOutboxEntry[]>(
      this.outboxPath,
      [],
      (current) => {
        const entries = current.filter(
          (row) => Date.parse(row.recordedAt) >= cutoff,
        );
        if (entry && Date.parse(entry.recordedAt) >= cutoff) {
          const summary = 'count' in entry.payload ? entry.payload : undefined;
          const prior = summary
            ? entries.find(
                (row) =>
                  row.publisher === entry.publisher &&
                  row.tier === entry.tier &&
                  row.reason === entry.reason &&
                  row.recordedAt.slice(0, 10) ===
                    entry.recordedAt.slice(0, 10) &&
                  'count' in row.payload,
              )
            : undefined;
          if (summary && prior && 'count' in prior.payload)
            prior.payload.count += summary.count;
          else entries.push(entry);
        }
        entries.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
        // Each element is serialized once, with the same indentation as the writer.
        const sizes = entries.map((row) =>
          Buffer.byteLength(
            JSON.stringify(row, null, 2)
              .split('\n')
              .map((line) => `  ${line}`)
              .join('\n'),
          ),
        );
        let bytes =
          4 +
          sizes.reduce((sum, size) => sum + size, 0) +
          Math.max(0, sizes.length - 1) * 2;
        let start = 0;
        while (
          bytes > TELEMETRY_OUTBOX_LIMITS.maxBytes &&
          start < entries.length
        ) {
          bytes -= sizes[start++] + 2;
        }
        return entries.slice(start);
      },
      { maxBytes: TELEMETRY_OUTBOX_LIMITS.maxBytes, label: 'Telemetry outbox' },
    );
  }
}
