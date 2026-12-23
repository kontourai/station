import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  StorageReport,
  StorageReportStore,
} from '@kontourai/station-contracts/system-status';
import { orchestrationStorePath } from '@kontourai/station-shared/sqlite-store-integrity';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import { isRecord } from '../../utils/is-record.js';

const DAY_MS = 86_400_000;
const SCAN_TIMEOUT_MS = 8_000;
const SIZE_WARNING_BYTES = 2 * 1024 ** 3;
const GROWTH_WARNING_BYTES = 500 * 1024 ** 2;
type History = Record<string, Record<string, number>>;
type FileSizes = Pick<StorageReportStore, 'path' | 'fileBytes' | 'walBytes'>;
type ScanMessage =
  | { store: FileSizes }
  | { complete: boolean }
  | {
      path: string;
      pages?: StorageReportStore['pages'];
      largestTables?: StorageReportStore['largestTables'];
    }
  | { largestSessions: StorageReport['largestSessions'] };

function scan(home: string, detailed: boolean): Promise<StorageReport> {
  const report: StorageReport = {
    sampledAt: Date.now(),
    inventoryComplete: false,
    stores: [],
    largestSessions: null,
  };
  const child = fork(
    new URL(
      import.meta.url.endsWith('.ts')
        ? './storage-report-worker.ts'
        : './storage-report-worker.js',
      import.meta.url,
    ),
    [
      JSON.stringify({
        home,
        orchestrationPath: orchestrationStorePath(home),
        detailed,
      }),
    ],
    {
      env: childProcessEnvironment(),
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    },
  );
  return new Promise((done) => {
    const byPath = new Map<string, StorageReportStore>();
    const timeout = setTimeout(() => child.kill('SIGKILL'), SCAN_TIMEOUT_MS);
    child.on('message', (message: ScanMessage) => {
      if ('complete' in message) {
        report.inventoryComplete = message.complete;
      } else if ('store' in message) {
        const store: StorageReportStore = {
          ...message.store,
          pages: null,
          largestTables: null,
          growth1DayBytes: null,
          growth7DaysBytes: null,
          warnings: [],
        };
        byPath.set(store.path, store);
        report.stores.push(store);
      } else if ('largestSessions' in message) {
        report.largestSessions = message.largestSessions;
      } else {
        const store = byPath.get(message.path);
        if (store && message.pages) store.pages = message.pages;
        if (store && message.largestTables)
          store.largestTables = message.largestTables;
      }
    });
    child.once('error', () => {
      report.inventoryComplete = false;
    });
    child.once('close', () => {
      clearTimeout(timeout);
      report.stores.sort(
        (a, b) =>
          b.fileBytes + b.walBytes - a.fileBytes - a.walBytes ||
          a.path.localeCompare(b.path),
      );
      done(report);
    });
  });
}

export function createStorageReport(homeDir: string) {
  const home = resolve(homeDir);
  const sampleDir = join(home, 'data', 'storage-report');
  const samplePath = join(sampleDir, 'daily-sizes.json');
  let activeReport: Promise<StorageReport> | undefined;
  let activeSample: Promise<void> | undefined;

  async function readHistory(): Promise<History> {
    try {
      const history: unknown = JSON.parse(await readFile(samplePath, 'utf8'));
      return isRecord(history) ? (history as History) : {};
    } catch {
      return {};
    }
  }

  async function sampleDaily() {
    const day = Math.floor(Date.now() / DAY_MS);
    const history = await readHistory();
    if (history[day]) return;
    const report = await scan(home, false);
    if (!report.inventoryComplete) return;
    const reportDay = Math.floor(report.sampledAt / DAY_MS);
    if (history[reportDay]) return;
    const updated = Object.fromEntries(
      Object.entries(history).filter(
        ([key]) => Number(key) >= reportDay - 7 && Number(key) < reportDay,
      ),
    );
    updated[reportDay] = Object.fromEntries(
      report.stores.map((store) => [
        store.path,
        store.fileBytes + store.walBytes,
      ]),
    );
    await mkdir(sampleDir, { recursive: true, mode: 0o700 });
    const temporary = join(sampleDir, `${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(updated), {
        mode: 0o600,
        flag: 'wx',
      });
      await rename(temporary, samplePath);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function report() {
    const data = await scan(home, true);
    const day = Math.floor(data.sampledAt / DAY_MS);
    const history = await readHistory();
    for (const store of data.stores) {
      const bytes = store.fileBytes + store.walBytes;
      const yesterday = history[day - 1]?.[store.path];
      const lastWeek = history[day - 7]?.[store.path];
      store.growth1DayBytes =
        typeof yesterday === 'number' ? bytes - yesterday : null;
      store.growth7DaysBytes =
        typeof lastWeek === 'number' ? bytes - lastWeek : null;
      if (bytes > SIZE_WARNING_BYTES) store.warnings.push('size');
      if (
        store.growth1DayBytes !== null &&
        store.growth1DayBytes > GROWTH_WARNING_BYTES
      )
        store.warnings.push('daily_growth');
    }
    return data;
  }

  return {
    /** Saves today's size sample unless one exists. */
    sample() {
      activeSample ??= sampleDaily().finally(() => {
        activeSample = undefined;
      });
      return activeSample;
    },
    report() {
      activeReport ??= report().finally(() => {
        activeReport = undefined;
      });
      return activeReport;
    },
  };
}

type StorageReportService = ReturnType<typeof createStorageReport>;

/**
 * The daily sampler, always on since 2026-12-21 (it was the
 * `storageSizeSamples` setting): one minute after start, then hourly. A tick
 * reads only the small sample file unless today's sample is missing; then one
 * worker process lists the home's database files and their sizes (no
 * database is opened). Measured on a home with 10,000 entries: about 0.3 s
 * and 60 ms of CPU, once a day. Samples stay in the home. Returns the tick
 * the timers run.
 */
export function scheduleStorageSamples(
  storage: Pick<StorageReportService, 'sample'>,
  timers: NodeJS.Timeout[],
): () => void {
  const tick = () => {
    void storage.sample().catch(() => undefined);
  };
  timers.push(
    setTimeout(tick, 60_000).unref(),
    setInterval(tick, 60 * 60_000).unref(),
  );
  return tick;
}
