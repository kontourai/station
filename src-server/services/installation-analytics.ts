import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  INSTALLATION_POPULATIONS,
  INSTALLATION_PROTOCOL,
  type InstallationPopulation,
  type InstallationReport,
  type InstallationStatus,
  validInstallationReport,
} from '@kontourai/station-contracts/product-telemetry';
import {
  mutateJsonFile,
  readJsonFile,
} from '@kontourai/station-shared/json-file-storage';
import { isRecord } from '../utils/is-record.js';
import type { FeaturePreviewSelector } from './feature-previews/feature-preview-registry.js';

const endpoint = 'https://telemetry.kontourai.io/v1/installation/station';
const limits = { maxBytes: 32768, label: 'Installation analytics' };
const date = () => new Date().toISOString().slice(0, 10);
const codeFor = (secret: string) =>
  createHash('sha256').update(secret).digest('hex');
interface Enrollment {
  protocol: typeof INSTALLATION_PROTOCOL;
  secret: string;
  receipt: string;
  population: InstallationPopulation;
  stopped: boolean;
  pending: InstallationReport[];
  history: InstallationStatus['history'];
  expired: number;
  nextAttempt: number;
  attempts: number;
}
interface Options {
  homeDir: string;
  preview: FeaturePreviewSelector;
  receipt: () => string | undefined;
  channel?: string;
  version: string;
  fetch: typeof fetch;
  reserveDay: (day: string) => Promise<void>;
}
export class InstallationAnalytics {
  private readonly path: string;
  private controller?: AbortController;
  private closed = false;
  constructor(private readonly options: Options) {
    this.path = join(options.homeDir, 'config', 'installation-analytics.json');
  }
  private read() {
    return readJsonFile<Enrollment | null>(this.path, null, limits);
  }
  private write(update: (current: Enrollment | null) => Enrollment | null) {
    return mutateJsonFile<Enrollment | null>(this.path, null, update, limits);
  }
  private build() {
    const { channel, version } = this.options;
    const platform = process.platform;
    const base = /^(\d{1,6}\.\d{1,6}\.\d{1,6})(?:[-+]|$)/.exec(version)?.[1];
    if (
      !base ||
      (channel !== 'stable' && channel !== 'nightly') ||
      (platform !== 'linux' && platform !== 'darwin' && platform !== 'win32')
    )
      return;
    return { version: base, channel, platform } as const;
  }
  private receipt(settling = false) {
    if ((this.closed && !settling) || !this.build()) return;
    return this.options.preview.select({
      enabled: this.options.receipt,
      disabled: () => undefined,
    });
  }
  private active(
    state: Enrollment | null,
    settling = false,
  ): state is Enrollment {
    return (
      !!state &&
      !state.stopped &&
      state.protocol === INSTALLATION_PROTOCOL &&
      /^[a-f0-9]{64}$/.test(state.secret) &&
      !!state.receipt &&
      this.receipt(settling) === state.receipt
    );
  }
  status(): InstallationStatus {
    const state = this.read();
    return {
      available: !!this.receipt(),
      enrolled: !!state,
      active: this.active(state),
      population: INSTALLATION_POPULATIONS.find((p) => state?.population === p),
      pending: Array.isArray(state?.pending) ? state.pending.length : 0,
      expired: typeof state?.expired === 'number' ? state.expired : 0,
      history: Array.isArray(state?.history)
        ? state.history.slice(-30).flatMap((row) => {
            if (
              !row ||
              typeof row.day !== 'string' ||
              !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
              typeof row.version !== 'string' ||
              !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(row.version) ||
              ![row.completed, row.failed, row.aborted].every(
                (n) => Number.isInteger(n) && n >= 0 && n <= 65535,
              )
            )
              return [];
            const { day, version, completed, failed, aborted } = row;
            return [{ day, version, completed, failed, aborted }];
          })
        : [],
    };
  }
  private report(
    secret: string,
    population: InstallationPopulation,
    enrollment: boolean,
    day = date(),
  ): InstallationReport {
    const build = this.build();
    if (!build) throw new Error('Unsupported build');
    return {
      protocol: INSTALLATION_PROTOCOL,
      code: codeFor(secret),
      eventId: randomUUID(),
      day,
      enrollment,
      population,
      ...build,
      completed: 0,
      failed: 0,
      aborted: 0,
    };
  }
  async enroll(population: unknown, revision: unknown) {
    if (revision !== INSTALLATION_PROTOCOL) return false;
    const selected = INSTALLATION_POPULATIONS.find((p) => p === population);
    const receipt = this.receipt();
    if (!receipt || !selected) return false;
    let created = false;
    await this.write((current) => {
      if (current || this.receipt() !== receipt) return current;
      const secret = randomBytes(32).toString('hex');
      created = true;
      return {
        protocol: INSTALLATION_PROTOCOL,
        secret,
        receipt,
        population: selected,
        stopped: false,
        pending: [this.report(secret, selected, true)],
        history: [],
        expired: 0,
        nextAttempt: 0,
        attempts: 0,
      };
    });
    return created;
  }
  hasPendingDay(day: string) {
    return this.read()?.pending?.some((report) => report.day === day) ?? false;
  }
  async stopSharing() {
    const state = this.read();
    if (state && !state.stopped) await this.withdraw(false);
  }
  async withdraw(erase: boolean) {
    this.controller?.abort();
    const state = await this.write((current) =>
      current ? { ...current, stopped: true, pending: [] } : null,
    );
    if (!state || !erase) return true;
    if (!/^[a-f0-9]{64}$/.test(state.secret)) return false;
    try {
      const response = await this.options.fetch(endpoint, {
        method: 'DELETE',
        redirect: 'error',
        credentials: 'omit',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(state.secret),
        signal: AbortSignal.timeout(5000),
      });
      if (response.status !== 200) return false;
      const receipt = await response.json();
      if (!isRecord(receipt) || receipt.erased !== true) return false;
    } catch {
      return false;
    }
    await this.write((current) =>
      current?.secret === state.secret ? null : current,
    );
    return true;
  }
  captureTurn() {
    const initial = this.read();
    if (!this.active(initial)) return;
    const day = date();
    return async (outcome: 'completed' | 'failed' | 'aborted') => {
      await this.write((state) => {
        // Shutdown drains events already admitted, but withdrawal always wins.
        if (!this.active(state, true) || state.secret !== initial.secret)
          return state;
        let report = state.pending.find((row) => row.day === day);
        if (!report) {
          report = this.report(state.secret, state.population, false, day);
          state.pending.push(report);
          if (state.pending.length > 8) {
            state.pending.shift();
            state.expired++;
          }
        }
        report[outcome] = Math.min(65535, report[outcome] + 1);
        return state;
      });
    };
  }
  cancelDelivery() {
    this.controller?.abort();
  }
  stop() {
    this.closed = true;
    this.controller?.abort();
  }
  async flush() {
    const initial = this.read();
    if (!this.active(initial)) return false;
    const now = Date.now();
    if (
      !initial.pending.some((r) => r.day < date()) ||
      initial.nextAttempt > now
    )
      return true;
    let claimed = false;
    const reserved = await this.write((state) => {
      if (
        !this.active(state) ||
        state.secret !== initial.secret ||
        state.nextAttempt > now
      )
        return state;
      state.pending = state.pending.filter((r) => {
        const keep =
          Date.parse(r.day) >=
          Math.floor(now / 86400000) * 86400000 - 7 * 86400000;
        if (!keep) state.expired++;
        return keep;
      });
      if (state.pending[0]?.day && state.pending[0].day < date()) {
        claimed = true;
        state.nextAttempt =
          now + Math.min(3600000, 60000 * 2 ** state.attempts++);
      } else state.attempts = state.nextAttempt = 0;
      return state;
    });
    const report = reserved?.pending[0];
    if (
      !claimed ||
      !this.active(reserved) ||
      !report ||
      report.day >= date() ||
      !validInstallationReport(report, now) ||
      report.code !== codeFor(reserved.secret) ||
      report.population !== reserved.population
    )
      return true;
    // A lost receipt or later consent change must not send this same day via Lite.
    await this.options.reserveDay(report.day);
    const current = this.read();
    if (!this.active(current) || current.pending[0]?.eventId !== report.eventId)
      return true;
    this.controller = new AbortController();
    let accepted = false;
    try {
      const response = await this.options.fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(report),
        signal: AbortSignal.any([
          this.controller.signal,
          AbortSignal.timeout(5000),
        ]),
      });
      if (response.status === 202) {
        const receipt = await response.json();
        accepted = isRecord(receipt) && receipt.accepted === report.eventId;
      }
    } catch {
      // A missing receipt keeps the exact event for the next bounded retry.
    } finally {
      this.controller = undefined;
    }
    if (accepted)
      await this.write((state) => {
        if (state?.pending[0]?.eventId !== report.eventId) return state;
        state.pending.shift();
        const { day, version, completed, failed, aborted } = report;
        state.history = [
          ...state.history,
          { day, version, completed, failed, aborted },
        ].slice(-30);
        state.attempts = state.nextAttempt = 0;
        return state;
      });
    return true;
  }
}
