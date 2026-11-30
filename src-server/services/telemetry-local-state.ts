import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile } from 'node:fs/promises';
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
}

/** Atomic read/derive/publish also serializes two processes sharing a home. */
export class TelemetryLocalState {
  private readonly homeDir: string;
  private readonly dailyPath: string;
  private readonly outboxPath: string;
  constructor(homeDir: string) {
    this.homeDir = homeDir;
    this.dailyPath = join(homeDir, 'config', 'telemetry-daily.json');
    this.outboxPath = join(homeDir, 'config', 'telemetry-outbox.json');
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
