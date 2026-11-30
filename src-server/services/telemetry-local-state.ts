import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type StationDailyPing,
  TELEMETRY_OUTBOX_LIMITS,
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
}

/**
 * One record a usage-sharing choice stages, with what it replaces. A receipt
 * file's bytes are kept raw (base64), so a malformed or oddly formatted old
 * file is put back exactly; a notice is the entry that stood for that
 * destination, or null. `staged` is what the choice wrote, filled in once it
 * has: a record is put back only while it still holds that, so a write another
 * part of Station made in between survives. Unknown means unconditional.
 */
export type PendingConsentRecord =
  | {
      kind: 'receipt';
      publisher: 'kontour' | 'operator';
      before: string | null;
      staged?: string | null;
    }
  | {
      kind: 'notice';
      publisher: 'kontour' | 'operator';
      before: TelemetryLiteNoticeReceipt | null;
      staged?: TelemetryLiteNoticeReceipt | null;
    };

/**
 * The durable record of a choice whose receipts are staged but whose
 * preference has not committed. While it exists nothing is admitted for
 * delivery, and a service that finds it undoes it from its own contents.
 */
export interface PendingConsentJournal {
  version: 1;
  id: string;
  startedAt: string;
  records: PendingConsentRecord[];
}

/** Atomic read/derive/publish also serializes two processes sharing a home. */
export class TelemetryLocalState {
  private readonly homeDir: string;
  private readonly dailyPath: string;
  private readonly outboxPath: string;
  private readonly consentJournalPath: string;
  constructor(homeDir: string) {
    this.homeDir = homeDir;
    this.consentJournalPath = join(
      homeDir,
      'config',
      'telemetry-consent-pending.json',
    );
    this.dailyPath = join(homeDir, 'config', 'telemetry-daily.json');
    this.outboxPath = join(homeDir, 'config', 'telemetry-outbox.json');
  }
  /** Whether a usage-sharing choice is unfinished: nothing may be admitted. */
  pendingConsent(): boolean {
    return existsSync(this.consentJournalPath);
  }
  async readConsentJournal(): Promise<PendingConsentJournal | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.consentJournalPath, 'utf8');
    } catch (error: any) {
      if (error?.code === 'ENOENT') return undefined;
      throw error;
    }
    const parsed = JSON.parse(raw) as PendingConsentJournal;
    if (
      parsed?.version !== 1 ||
      typeof parsed.id !== 'string' ||
      !Array.isArray(parsed.records)
    )
      throw new Error('The pending usage-sharing record is not readable.');
    return parsed;
  }
  writeConsentJournal(journal: PendingConsentJournal): Promise<void> {
    return publishJsonFileWithOwnedLock(this.consentJournalPath, journal, {
      indent: null,
      trailingNewline: true,
    });
  }
  async clearConsentJournal(): Promise<void> {
    await rm(this.consentJournalPath, { force: true });
  }
  notices(): TelemetryDailyState['notices'] {
    return (
      readJsonFile<TelemetryDailyState | null>(this.dailyPath, null, {
        maxBytes: 16 * 1024,
        label: 'Telemetry daily state',
      })?.notices ?? {}
    );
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
