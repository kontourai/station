import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { TelemetryPublisherId } from '@kontourai/station-contracts/product-telemetry';
import {
  DETAILED_EVENT_WORDS,
  PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
  PRODUCT_TELEMETRY_ENVELOPE,
  type ProductTelemetryBatch,
  type ProductTelemetryBuild,
  type ProductTelemetryCommitReceipt,
  type ProductTelemetryObservation,
  STATION_DAILY_FIELDS,
  type TelemetryConfirmationReceipt,
  type TelemetryFeedback,
  type TelemetryLiteNoticeReceipt,
  type TelemetryOutboxEntry,
  type TelemetryTier,
} from '@kontourai/station-contracts/product-telemetry';
import type {
  ProductTelemetryDeliveryStatus,
  TelemetryConnectionProbeStatus,
} from '@kontourai/station-contracts/telemetry-delivery';
import { isTelemetryPublisherId } from '@kontourai/station-shared/plugin-telemetry';
import {
  LITE_TELEMETRY_INVENTORY_REVISION,
  mapRuntimeChannelToTelemetryChannel,
  PRODUCT_TELEMETRY_DATA_INVENTORY_REVISION,
  parseProductTelemetryCommitReceipt,
  parseProductTelemetryProbeReceipt,
} from '@kontourai/station-shared/product-telemetry';
import { redactDeep } from '@kontourai/station-shared/redaction';
import type { ConfigLoader } from '../domain/config-loader.js';
import {
  type ResolvedTelemetryConfiguration,
  resolveProductTelemetryEnabled,
  resolveProductTelemetryEnvironment,
  resolveTelemetryConfiguration,
  telemetryChoiceDefaults,
} from '../domain/telemetry-configuration.js';
import {
  type BuildProvenanceSnapshot,
  captureBuildProvenance,
} from '../routes/system/build-provenance.js';
import {
  usageTelemetryBatches,
  usageTelemetryOutcomes,
  usageTelemetrySuppressedWarnings,
} from '../telemetry/metrics.js';
import { errorMessage } from '../utils/error-message.js';
import type { Logger } from '../utils/logger.js';
import { persistedRandomIdentifierHash } from './persisted-random-identifier.js';
import { PluginTelemetryService } from './plugin-telemetry-service.js';
import type { PluginTelemetryCatalogOptions } from './plugins/plugin-telemetry-admission.js';
import type { TelemetrySecretResolver } from './secrets/secret-binding-administration.js';
import {
  type ConsentLock,
  type PendingConsentJournal,
  type PendingConsentRecord,
  type PendingConsentTiers,
  TelemetryConsentBusyError,
} from './telemetry-local-state.js';
import { TelemetryPublisherService } from './telemetry-publisher-service.js';
import {
  abortableTelemetryOperation,
  isPermanentTelemetryFailure,
  parseRetryAfterMs,
  readTelemetryErrorDetail,
  readTelemetryJson,
  TelemetryRequestError,
  telemetryRequestFailure,
} from './telemetry-response.js';
import {
  assertUsageTelemetryInventoryContract,
  FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION,
  USAGE_TELEMETRY_EVENTS,
  type UsageTelemetryEvent,
  type UsageTelemetryProperties,
} from './usage-telemetry-inventory.js';

const MAX_BUFFER = 100;
const BATCH_SIZE = 20;
const FLUSH_INTERVAL_MS = 10_000;
const MAX_SHUTDOWN_FLUSH_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 1_000;
// #4994: a retryable failure defers the next attempt exponentially from one
// flush interval, with equal jitter, up to 15 minutes. A server's Retry-After
// (429/503) is a floor, itself bounded so a hostile value cannot park delivery.
const RETRY_BASE_MS = FLUSH_INTERVAL_MS;
const RETRY_MAX_MS = 15 * 60_000;
const RETRY_AFTER_MAX_MS = 60 * 60_000;
// Optional telemetry must not consume Station's service-stop time when an
// ingestion host accepts a connection but never responds.
type BufferedEvent = ProductTelemetryObservation;

interface UsageTelemetryServiceOptions {
  /** Offer installation analytics (its own consent); hosted Stations do not. */
  installationAnalytics?: boolean;
  pluginTelemetry?: PluginTelemetryCatalogOptions;
  homeDir: string;
  appConfig: AppConfig;
  version: string;
  /** null preserves explicitly unknown bootstrap provenance. */
  buildProvenance?: BuildProvenanceSnapshot | null;
  logger: Pick<Logger, 'warn'> & Partial<Pick<Logger, 'debug'>>;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof globalThis.fetch;
  setInterval?: typeof globalThis.setInterval;
  clearInterval?: typeof globalThis.clearInterval;
  telemetrySecretResolver?: TelemetrySecretResolver;
  dailyUsage?: ConstructorParameters<
    typeof TelemetryPublisherService
  >[0]['usage'];
  dailyFacts?: ConstructorParameters<
    typeof TelemetryPublisherService
  >[0]['facts'];
  /**
   * Where the usage-sharing preference lives. A choice that carries a tier
   * records it in its journal, and undoes it from there.
   */
  configStore?: Pick<ConfigLoader, 'loadAppConfig' | 'mutateAppConfig'>;
}
/**
 * Where the effective `telemetryEnabled` came from. The precedence is
 * saved config over canonical/legacy product environment values over the default, and a client
 * cannot see the last two — so a first-run screen offering to keep telemetry
 * as it is cannot tell "recorded" from "the environment is deciding, for now"
 * without being told. #1582 A3/L1: the distinction is what decides whether
 * keeping the current state has to WRITE it down.
 */
type UsageTelemetryEnabledSource = 'config' | 'env' | 'default';

/** Server-only product observations and delivery state, independent of OTel SDK availability. */
/** What a usage-sharing choice asks the host to record along with the preference. */
export interface TelemetryConsentRequest {
  /** Detailed-usage disclosure receipts, one per destination being confirmed. */
  acknowledgements: Array<{
    publisher: 'kontour' | 'operator';
    destination?: string;
    inventoryRevision: string;
  }>;
  /** Anonymous-counts notice receipts, one per destination. */
  notices: Array<{
    publisher: 'kontour' | 'operator';
    inventoryRevision: string;
  }>;
}

/** A receipt in the request cannot be recorded; `code` names why. */
export class TelemetryConsentRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TelemetryConsentRefusedError';
  }
}

/**
 * A choice's receipts, applied and waiting for its preference. Delivery stays
 * held until `commit` or `rollback`, and `rollback` puts every receipt back as
 * it was, so a choice that does not land leaves nothing that could authorize a
 * send.
 */
export interface TelemetryConsentOperation {
  /**
   * Notes the tier the preference write actually replaced and wrote, taken
   * from that write's own input, before it lands. Fails if the choice no longer
   * holds the per-home lock.
   */
  recordTier(
    prior: PendingConsentTiers,
    intended: PendingConsentTiers,
  ): Promise<void>;
  /** Completes the choice. Fails if it can no longer stand (it was undone). */
  commit(): Promise<void>;
  /**
   * Undoes the choice: its records and, while it still stands, its preference.
   * Fails with `TelemetryConsentRecoveryPendingError` if either could not be
   * put back; the journal then stays.
   */
  rollback(): Promise<void>;
}

/**
 * An unfinished choice could not be undone, or its journal cannot be read.
 * Nothing is admitted for delivery while its journal stands, no new choice is
 * taken, and the next start (or choice) tries the undo again.
 */
export class TelemetryConsentRecoveryPendingError extends Error {
  /**
   * `this`: the undo of the choice this request began failed. `earlier`: a
   * choice that stood before this request could not be undone (or read).
   */
  constructor(readonly scope: 'this' | 'earlier' = 'earlier') {
    super(
      'Station could not undo a usage-sharing choice. Nothing is sent until it is undone.',
    );
    this.name = 'TelemetryConsentRecoveryPendingError';
  }
}

export class UsageTelemetryService {
  private readonly build: ProductTelemetryBuild;
  private endpoint: string | undefined;
  private keyRef: string | undefined;
  private savedDestination = false;
  private readonly apiKey: string | undefined;
  private appConfig: AppConfig;
  private get enabled(): boolean {
    return (
      this.resolvedConfiguration().publishers[this.publisher].tier === 'full'
    );
  }
  private readonly fetchImpl: typeof fetch;
  private readonly setIntervalImpl: typeof setInterval;
  private readonly clearIntervalImpl: typeof clearInterval;
  private readonly buffer: BufferedEvent[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private flushing: Promise<void> | undefined;
  private dailyFlushing: Promise<void> | undefined;
  /** Fire-and-forget flush() runs; shutdown joins their local ledger tails. */
  private readonly flushRuns = new Set<Promise<void>>();
  private readonly dropped = new Map<string, TelemetryOutboxEntry>();
  private requestAbort: AbortController | undefined;
  private acceptingTracks = true;
  private started = false;
  private readonly tracking = new Set<Promise<void>>();
  private deliveryEpoch = 0;
  private readonly counts: ProductTelemetryDeliveryStatus['counts'] = {
    buffered: 0,
    acknowledged: 0,
    overflowDropped: 0,
    withdrawn: 0,
    shutdownDropped: 0,
    rejected: 0,
    attempts: 0,
    failedAttempts: 0,
  };
  private lastAttemptAt: string | null = null;
  private lastAcknowledged: ProductTelemetryDeliveryStatus['lastAcknowledged'] =
    null;
  private lastFailure: ProductTelemetryDeliveryStatus['lastFailure'] = null;
  private latestDelivery: 'never' | 'acknowledged' | 'failed' = 'never';
  private failingSince: string | null = null;
  /** Interval and batch-full flushes wait until then after a retryable failure. */
  private retryNotBefore = 0;
  private consecutiveRetryableFailures = 0;
  /** The failure last logged at warn; identical repeats log at debug. */
  private warnedFailure: string | undefined;
  private probeStatus: TelemetryConnectionProbeStatus = {
    phase: 'never',
    checkedAt: null,
    scope: null,
    failure: null,
  };
  private probing: Promise<TelemetryConnectionProbeStatus> | undefined;
  private probeAbort: AbortController | undefined;
  private readonly publishers: TelemetryPublisherService;
  private readonly pluginPublishers?: PluginTelemetryService;
  private readonly author?: UsageTelemetryService;
  constructor(
    private readonly options: UsageTelemetryServiceOptions,
    private readonly publisher: 'kontour' | 'operator' = 'operator',
    publishers?: TelemetryPublisherService,
  ) {
    const env = options.env ?? process.env;
    const provenance =
      options.buildProvenance === undefined
        ? captureBuildProvenance(env)
        : options.buildProvenance;
    const channel = mapRuntimeChannelToTelemetryChannel(provenance?.channel);
    this.build = {
      version: options.version,
      platform: process.platform,
      arch: process.arch,
      ...(provenance?.fullSha &&
      /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(provenance.fullSha) &&
      provenance.shaSource
        ? { sha: provenance.fullSha, sha_source: provenance.shaSource }
        : {}),
      ...(channel ? { channel } : {}),
      ...(provenance?.dirty !== undefined ? { dirty: provenance.dirty } : {}),
    };
    const resolved = resolveProductTelemetryEnabled(options.appConfig, env);
    const destinations = resolveProductTelemetryEnvironment(env);
    this.appConfig = options.appConfig;
    this.endpoint =
      options.appConfig.productTelemetryEndpoint?.trim() ||
      destinations.endpoint.value;
    this.keyRef = options.appConfig.productTelemetryKeyRef?.trim() || undefined;
    this.savedDestination =
      !!options.appConfig.productTelemetryEndpoint?.trim();
    this.apiKey = destinations.key.value;
    for (const notice of [
      ...resolved.notices,
      ...destinations.endpoint.notices,
      ...destinations.key.notices,
    ])
      this.warn(
        `Product telemetry environment: ${notice.code} (${notice.envVar}).`,
      );
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.setIntervalImpl = options.setInterval ?? globalThis.setInterval;
    this.clearIntervalImpl = options.clearInterval ?? globalThis.clearInterval;
    if (publisher === 'kontour') {
      this.endpoint = resolveTelemetryConfiguration(
        options.appConfig,
        env,
      ).authorEndpoint;
      this.keyRef = undefined;
      this.savedDestination = true;
    }
    this.publishers =
      publishers ??
      new TelemetryPublisherService({
        homeDir: options.homeDir,
        build: this.build,
        channel: provenance?.channel,
        configuration: () => this.resolvedConfiguration(),
        operatorEndpoint: () => this.endpoint,
        installationAnalytics:
          !(env.CI || env.NODE_ENV === 'test') &&
          options.installationAnalytics === true,
        facts: options.dailyFacts,
        usage: options.dailyUsage,
        fetch: this.fetchImpl,
      });
    if (publisher === 'operator' && options.pluginTelemetry)
      this.pluginPublishers = new PluginTelemetryService({
        homeDir: options.homeDir,
        catalog: options.pluginTelemetry,
        config: () => this.appConfig,
        env,
      });
    if (
      publisher === 'operator' &&
      resolveTelemetryConfiguration(options.appConfig, env).authorEndpoint
    )
      this.author = new UsageTelemetryService(
        options,
        'kontour',
        this.publishers,
      );
    // A choice an earlier run left unfinished is undone before anything is
    // admitted: its journal keeps every send closed until then.
    void this.recoverPendingConsent();
  }
  /**
   * A choice this object is applying holds the per-home lock right now.
   * Recovery (which needs that lock) leaves it to that choice.
   */
  private applyingChoice = false;
  /** An unfinished choice stands: nothing is admitted for delivery. */
  private consentPending(): boolean {
    return this.publishers.local.pendingConsent();
  }
  get active(): boolean {
    return (
      !this.consentPending() &&
      this.enabled &&
      this.endpoint !== undefined &&
      this.hasCurrentDisclosureReceipt
    );
  }
  private hasCurrentDisclosureReceipt = false;
  /**
   * The baseline `PUT /config/app` compares a usage-sharing write against for
   * destinations with no saved choice, from the config this service was last
   * reconfigured with (the runtime reconfigures it on every config write).
   */
  telemetryChoiceDefaults(): Partial<
    Record<TelemetryPublisherId, TelemetryTier>
  > {
    const ids = [
      ...new Set<TelemetryPublisherId>([
        'kontour',
        'operator',
        ...(Object.keys(this.appConfig.telemetryTier ?? {}).filter(
          isTelemetryPublisherId,
        ) as TelemetryPublisherId[]),
      ]),
    ];
    return telemetryChoiceDefaults(
      this.appConfig,
      this.options.env ?? process.env,
      ids,
    );
  }
  private resolvedConfiguration(): ResolvedTelemetryConfiguration {
    return resolveTelemetryConfiguration(
      this.appConfig,
      this.options.env ?? process.env,
      {
        operator:
          this.publisher === 'operator' && this.hasCurrentDisclosureReceipt,
        kontour:
          this.publisher === 'kontour'
            ? this.hasCurrentDisclosureReceipt
            : this.author?.hasCurrentDisclosureReceipt,
      },
    );
  }
  get installationAnalytics() {
    return this.publishers.installations;
  }
  async outbox(publisher?: TelemetryPublisherId) {
    await this.flushDropped();
    await this.author?.flushDropped();
    return this.publishers.local.outbox(publisher);
  }
  async submitFeedback(payload: TelemetryFeedback): Promise<boolean> {
    return payload.publisher.startsWith('publisher:')
      ? (this.pluginPublishers?.feedback(payload) ?? false)
      : this.publishers.feedback(payload);
  }
  async recordTierLowering(
    publisher: TelemetryPublisherId,
    reason?: TelemetryFeedback['reason'],
  ): Promise<void> {
    if (publisher !== 'kontour' && publisher !== 'operator')
      await this.pluginPublishers?.tierLowered(publisher, reason);
    else await this.publishers.tierLowered(publisher, reason);
  }
  /**
   * Runs one receipt write under the per-home consent lock, so a write made by
   * Privacy & sharing or Advanced can never fall inside a choice's records (or
   * be undone with them), in this process or another.
   */
  private afterConsent<T>(write: () => Promise<T>): Promise<T> {
    return this.publishers.local.withConsentLock(write);
  }
  async recordLiteNotice(
    publisher: TelemetryPublisherId,
    revision: string,
  ): Promise<void> {
    return this.afterConsent(() => this.writeLiteNotice(publisher, revision));
  }
  private async writeLiteNotice(
    publisher: TelemetryPublisherId,
    revision: string,
    shownAt?: string,
  ): Promise<void> {
    if (publisher !== 'kontour' && publisher !== 'operator') {
      if (!this.pluginPublishers) throw new Error('Publisher unavailable');
      await this.pluginPublishers.recordNotice(publisher, revision);
    } else await this.publishers.recordNotice(publisher, revision, shownAt);
    this.ensureTimer();
  }
  async refreshLiteConfirmations(
    via?: Parameters<TelemetryPublisherService['refreshConfirmations']>[0],
  ) {
    await this.publishers.refreshConfirmations(via);
    this.ensureTimer();
  }
  async loadDisclosureReceipt(): Promise<boolean> {
    await this.author?.loadDisclosureReceipt();
    try {
      const receipt = await this.publishers.local.readDisclosure(
        this.publisher,
      );
      const isCurrentReceipt = Boolean(
        receipt &&
          typeof receipt === 'object' &&
          typeof (receipt as { acknowledgedAt?: unknown }).acknowledgedAt ===
            'string' &&
          (receipt as { inventoryRevision?: unknown }).inventoryRevision ===
            FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION &&
          (this.publisher === 'operator' ||
            (!!this.endpoint &&
              'publisher' in receipt &&
              receipt.publisher === 'kontour' &&
              'destination' in receipt &&
              receipt.destination === this.endpoint)),
      );
      if (!isCurrentReceipt)
        this.warn('Usage telemetry disclosure receipt is invalid.');
      this.hasCurrentDisclosureReceipt = isCurrentReceipt;
    } catch (error: any) {
      if (error?.code !== 'ENOENT')
        this.warn('Usage telemetry disclosure receipt is invalid.', error);
      this.hasCurrentDisclosureReceipt = false;
    }
    return this.hasCurrentDisclosureReceipt;
  }
  /**
   * Puts back what a journal's choice wrote, in both stores: every record that
   * still holds what the choice wrote, and the tier in the config where it
   * still holds what the choice wrote. Anything another part of Station
   * recorded since is its own and stays. Throws if anything could not be put
   * back; the caller then leaves the journal in place.
   */
  private async undoJournal(journal: PendingConsentJournal): Promise<void> {
    for (const record of journal.records) {
      if (record.kind !== 'receipt') continue;
      const current = await this.publishers.local.readReceiptBytes(
        record.publisher,
      );
      if (current !== record.intended) continue;
      await this.publishers.local.writeReceiptBytes(
        record.publisher,
        record.before,
      );
    }
    const notices = journal.records.filter(
      (record): record is Extract<PendingConsentRecord, { kind: 'notice' }> =>
        record.kind === 'notice',
    );
    // With no daily state file at all the choice never got as far as writing a
    // notice, so there is nothing of it to put back.
    if (notices.length > 0 && !this.publishers.local.dailyStateIsAbsent())
      await this.publishers.local.daily((state) => {
        if (!state) throw new Error('Telemetry daily state is unavailable');
        for (const record of notices) {
          if (
            !isDeepStrictEqual(
              state.notices[record.publisher] ?? null,
              record.intended,
            )
          )
            continue;
          if (record.before === null) delete state.notices[record.publisher];
          else state.notices[record.publisher] = record.before;
        }
        return state;
      });
    if (journal.tier) await this.restoreTier(journal.tier);
    await this.publishers.resyncNotices();
    await this.loadDisclosureReceipt();
    // Observations counted while a staged receipt stood are not sent.
    this.dropBuffered();
    this.author?.dropBuffered();
  }
  /**
   * Puts the preference back where the choice changed it and it still holds
   * the choice's value: a destination someone changed since keeps its value.
   */
  private async restoreTier(
    tier: NonNullable<PendingConsentJournal['tier']>,
  ): Promise<void> {
    const prior: Record<string, string | undefined> = tier.prior ?? {};
    const intended: Record<string, string | undefined> = tier.intended ?? {};
    const changed = [
      ...new Set([...Object.keys(prior), ...Object.keys(intended)]),
    ].filter((key) => prior[key] !== intended[key]);
    if (changed.length === 0) return;
    const store = this.options.configStore;
    if (!store) throw new Error('The preference cannot be put back here.');
    const standing = (current: Readonly<AppConfig>) =>
      changed.filter(
        (key) =>
          (current.telemetryTier as Record<string, string | undefined>)?.[
            key
          ] === intended[key],
      );
    if (standing(await store.loadAppConfig()).length === 0) return;
    const updated = await store.mutateAppConfig((current) => {
      const back = standing(current);
      return back.length === 0
        ? {}
        : {
            telemetryTier: Object.fromEntries(
              back.map((key) => [key, prior[key]]),
            ) as AppConfig['telemetryTier'],
          };
    });
    this.reconfigure(updated);
  }
  /**
   * Runs a preference write that is not a Home choice (Settings, Advanced, an
   * older client) under the per-home consent lock, after any unfinished choice
   * has been undone under that same lock. If that cannot be done, `work` is
   * handed the `TelemetryConsentRecoveryPendingError` and must refuse a write
   * that changes a usage-sharing tier with it (a write that leaves every tier
   * as it is may go on): a tier saved while a journal stands could otherwise
   * be put back by the journal's undo later.
   */
  async withChoiceWriteLock<T>(
    work: (
      recoveryPending?: TelemetryConsentRecoveryPendingError,
    ) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.publishers.local.withConsentLock(async () => {
        let pending: TelemetryConsentRecoveryPendingError | undefined;
        try {
          await this.recoverHeld();
        } catch (error) {
          if (!(error instanceof TelemetryConsentRecoveryPendingError))
            throw error;
          pending = error;
        }
        return work(pending);
      });
    } catch (error) {
      if (error instanceof TelemetryConsentBusyError)
        throw new TelemetryConsentRefusedError(
          'telemetry_consent_busy',
          error.message,
        );
      throw error;
    }
  }
  /**
   * Undoes an unfinished choice that stands, from its own journal, while the
   * per-home lock is held. Only a confirmed absence of the journal means there
   * is nothing to undo: a journal that cannot be read, or fails to validate,
   * or whose undo fails, leaves it in place, so nothing is admitted.
   */
  private async recoverHeld(): Promise<void> {
    try {
      const journal = await this.publishers.local.readConsentJournal();
      if (!journal) return;
      await this.undoJournal(journal);
      await this.publishers.local.removeConsentJournal(journal.id);
    } catch (error) {
      this.warn(
        'An unfinished usage-sharing choice could not be undone.',
        error,
      );
      throw new TelemetryConsentRecoveryPendingError();
    }
  }
  /**
   * Undoes an unfinished choice left by an earlier run (a restart in the
   * middle of a save), from its own journal, before anything is admitted. It
   * takes the per-home lock, so a choice another process is applying is waited
   * for, never undone from under it; one this object is applying is left to it.
   */
  recoverPendingConsent(): Promise<void> {
    if (
      this.publisher !== 'operator' ||
      this.applyingChoice ||
      this.publishers.local.holdsConsentLock() ||
      !this.consentPending()
    )
      return Promise.resolve();
    this.recovering ??= this.publishers.local
      .withConsentLock(() => this.recoverHeld())
      .catch((error: unknown) => {
        // The journal stays, so nothing is admitted until a later try.
        if (!(error instanceof TelemetryConsentRecoveryPendingError))
          this.warn(
            'An unfinished usage-sharing choice is still waiting.',
            error,
          );
      })
      .finally(() => {
        this.recovering = undefined;
      });
    return this.recovering;
  }
  private recovering: Promise<void> | undefined;
  /**
   * The bytes a Detailed receipt file will hold: the same compact JSON line
   * the shared publisher writes, with a time chosen up front so the journal
   * can name them before they exist.
   */
  private receiptDocument(
    publisher: 'kontour' | 'operator',
    at: string,
    destination: string | undefined,
  ): string {
    const document = {
      acknowledgedAt: at,
      inventoryRevision: FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION,
      ...(publisher === 'kontour' ? { publisher: 'kontour', destination } : {}),
    };
    return Buffer.from(`${JSON.stringify(document)}\n`).toString('base64');
  }
  /**
   * Applies a choice's receipts and its preference together, or not at all.
   * Under the per-home lock (so no other choice, recovery or receipt writer,
   * in this process or another, runs meanwhile), an unfinished earlier choice
   * is undone first or this one is refused. One journal is then created
   * (exclusively) holding the prior and intended tier and, for every record,
   * the raw bytes it replaces and the bytes it will write, before anything is
   * written. While it stands nothing is admitted for delivery, in this run or
   * any later one. `commit` completes the choice once the preference is
   * durable; `rollback`, or the next start, puts both stores back from the
   * journal. A failed undo leaves the journal, and so admission, closed.
   */
  async beginConsent(
    request: TelemetryConsentRequest,
  ): Promise<TelemetryConsentOperation> {
    const local = this.publishers.local;
    let lock: ConsentLock;
    try {
      lock = await local.acquireConsentLock();
    } catch (error) {
      if (error instanceof TelemetryConsentBusyError)
        throw new TelemetryConsentRefusedError(
          'telemetry_consent_busy',
          error.message,
        );
      throw error;
    }
    this.applyingChoice = true;
    const id = randomUUID();
    let journal: PendingConsentJournal | undefined;
    let finished = false;
    const done = async () => {
      finished = true;
      this.applyingChoice = false;
      await lock.release();
    };
    const interrupted = () =>
      new TelemetryConsentRefusedError(
        'telemetry_consent_interrupted',
        'This choice was interrupted before it was saved. Try again.',
      );
    const finish = async (restore: boolean) => {
      if (finished) return;
      if (restore) {
        try {
          // A lock another process broke as stale means that process owns the
          // recovery: this choice puts nothing back.
          if (journal && (await lock.stillHeld())) {
            const standing = await local.readConsentJournal();
            if (standing?.id === id) {
              await this.undoJournal(standing);
              await local.removeConsentJournal(id);
            }
          }
        } catch (error) {
          this.warn('A usage-sharing choice could not be undone.', error);
          await done();
          throw new TelemetryConsentRecoveryPendingError('this');
        }
        await done();
        return;
      }
      const standing = await local.readConsentJournal().catch(() => undefined);
      if (!(await lock.stillHeld()) || standing?.id !== id) throw interrupted();
      // A commit that could not complete leaves the choice open, so the
      // caller can still undo it.
      await local.removeConsentJournal(id);
      await done();
    };
    try {
      // An earlier choice that cannot be undone refuses this one.
      await this.recoverHeld();
      const status = await this.telemetryStatus();
      // Everything is checked against what this host would show now before
      // anything is written.
      for (const receipt of request.acknowledgements) {
        const state = status.publishers[receipt.publisher];
        if (!state)
          throw new TelemetryConsentRefusedError(
            'telemetry_publisher_invalid',
            'That destination is not known.',
          );
        if (receipt.publisher === 'kontour') {
          if (!status.authorEndpoint)
            throw new TelemetryConsentRefusedError(
              'telemetry_unconfigured',
              'This Station has no Kontour destination.',
            );
          if (!state.fullAvailable)
            throw new TelemetryConsentRefusedError(
              'telemetry_detailed_unavailable',
              'Detailed sharing is not available for Kontour.',
            );
        }
        const disclosure = await this.disclosure(receipt.publisher);
        if (
          receipt.publisher !== 'operator' &&
          receipt.destination !== disclosure.destination
        )
          throw new TelemetryConsentRefusedError(
            'telemetry_destination_changed',
            'The destination changed. Review what is included and try again.',
          );
        if (
          receipt.inventoryRevision !== disclosure.inventoryRevision ||
          receipt.inventoryRevision !== FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION
        )
          throw new TelemetryConsentRefusedError(
            'telemetry_disclosure_changed',
            'What is included changed. Review it and try again.',
          );
        if (disclosure.publishers[receipt.publisher].reason === 'DNT')
          throw new TelemetryConsentRefusedError(
            'telemetry_dnt',
            'Detailed sharing is confirmed after Do Not Track is off.',
          );
      }
      for (const notice of request.notices) {
        const state = status.publishers[notice.publisher];
        if (!state)
          throw new TelemetryConsentRefusedError(
            'telemetry_publisher_invalid',
            'That destination is not known.',
          );
        if (notice.inventoryRevision !== status.liteInventoryRevision)
          throw new TelemetryConsentRefusedError(
            'telemetry_notice_changed',
            'What is included changed. Review it and try again.',
          );
        if (state.reason === 'DNT')
          throw new TelemetryConsentRefusedError(
            'telemetry_notice_DNT',
            'Do Not Track is on, so no notice is recorded.',
          );
      }
      // What each record replaces, read raw, and exactly what it will write.
      // A read that fails fails the choice here, before anything is written.
      const at = new Date().toISOString();
      const standing = local.notices();
      const records: PendingConsentRecord[] = [];
      for (const receipt of request.acknowledgements)
        records.push({
          kind: 'receipt',
          publisher: receipt.publisher,
          before: await this.publishers.local.readReceiptBytes(
            receipt.publisher,
          ),
          intended: this.receiptDocument(
            receipt.publisher,
            at,
            receipt.destination,
          ),
        });
      for (const notice of request.notices)
        records.push({
          kind: 'notice',
          publisher: notice.publisher,
          before: standing[notice.publisher] ?? null,
          intended: {
            publisher: notice.publisher,
            inventoryRevision: notice.inventoryRevision,
            shownAt: at,
          },
        });
      journal = { version: 1, id, startedAt: at, tier: null, records };
      // From here nothing is admitted until the choice finishes.
      try {
        await local.createConsentJournal(journal);
      } catch (error: any) {
        // A journal that appeared under the lock is not ours to replace.
        if (error?.code === 'EEXIST')
          throw new TelemetryConsentRecoveryPendingError();
        throw error;
      }
      for (const record of records) {
        if (record.kind !== 'receipt') continue;
        await this.publishers.local.writeReceiptBytes(
          record.publisher,
          record.intended,
        );
        // A changed inventory stops emission: otherwise new fields could leave
        // before disclosure.
        await this.loadDisclosureReceipt();
      }
      for (const record of records)
        if (record.kind === 'notice')
          await this.writeLiteNotice(
            record.publisher,
            record.intended.inventoryRevision,
            record.intended.shownAt,
          );
    } catch (error) {
      // Before the journal existed there is nothing to put back. After, an
      // undo that fails is what the caller learns (recovery pending), not the
      // error that led to it.
      if (journal) await finish(true);
      else await done();
      throw error;
    }
    return {
      recordTier: async (prior, intended) => {
        if (!journal || !(await lock.stillHeld())) throw interrupted();
        journal = { ...journal, tier: { prior, intended } };
        await local.replaceConsentJournal(journal);
      },
      commit: () => finish(false),
      rollback: () => finish(true),
    };
  }
  /** Drops observations counted but not yet sent. */
  dropBuffered(): void {
    if (this.buffer.length === 0) return;
    this.counts.withdrawn += this.buffer.length;
    this.recordDropped(this.buffer, 'off');
    this.buffer.length = 0;
  }
  async acknowledgeDisclosure(
    inventoryRevision: string,
    publisher: TelemetryPublisherId = 'operator',
    destination?: string,
  ): Promise<void> {
    return this.afterConsent(() =>
      this.writeDisclosureReceipt(inventoryRevision, publisher, destination),
    );
  }
  private async writeDisclosureReceipt(
    inventoryRevision: string,
    publisher: TelemetryPublisherId,
    destination?: string,
  ): Promise<void> {
    if (publisher !== 'kontour' && publisher !== 'operator') {
      if (!this.pluginPublishers) throw new Error('Publisher unavailable');
      return this.pluginPublishers.acknowledge(
        publisher,
        inventoryRevision,
        destination,
      );
    }
    const status = this.resolvedConfiguration().publishers[publisher];
    if (publisher === 'kontour' && !status.fullAvailable)
      throw new Error('Detailed sharing is unavailable for Kontour.');
    if (status.reason === 'DNT')
      throw new Error(
        'Full telemetry must be confirmed after DO_NOT_TRACK is removed.',
      );
    if (this.publisher === 'operator' && publisher === 'kontour') {
      if (!this.author)
        throw new Error('Author telemetry destination is unconfigured.');
      // The caller already holds the per-home lock for both destinations.
      return this.author.writeDisclosureReceipt(
        inventoryRevision,
        publisher,
        destination,
      );
    }
    if (
      this.publisher === 'kontour' &&
      (!this.endpoint || destination !== this.endpoint)
    )
      throw new Error(
        'Author telemetry destination changed; review the current disclosure.',
      );
    if (inventoryRevision !== FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION)
      throw new Error(
        'Usage telemetry disclosure changed; review the current inventory.',
      );
    await this.publishers.local.writeDisclosure(this.publisher, {
      acknowledgedAt: new Date().toISOString(),
      inventoryRevision: FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION,
      ...(this.publisher === 'kontour'
        ? { publisher: 'kontour', destination: this.endpoint }
        : {}),
    });
    // A changed inventory stops emission: otherwise new fields could leave before disclosure.
    await this.loadDisclosureReceipt();
  }
  /**
   * Whether THIS Station has somewhere to send events.
   *
   * Reported to the client because the first-run disclosure says "none is
   * configured here, so nothing is sent" — a claim about this host, not a
   * general reassurance. Without this field the UI would be asserting a fact
   * it cannot see: the endpoint is read from the environment at construction
   * and appears nowhere else in the API.
   */
  get endpointConfigured(): boolean {
    return this.endpoint !== undefined;
  }
  async canSaveAuthorFull(): Promise<boolean> {
    if (!this.author) return true;
    const status = this.resolvedConfiguration().publishers.kontour;
    return (
      status.fullAvailable === true &&
      (status.reason === 'DNT' || (await this.author.loadDisclosureReceipt()))
    );
  }
  async telemetryStatus(): Promise<
    ResolvedTelemetryConfiguration & {
      liteConfirmations: Partial<
        Record<'kontour' | 'operator', TelemetryConfirmationReceipt>
      >;
      liteNotices: Partial<
        Record<'kontour' | 'operator', TelemetryLiteNoticeReceipt>
      >;
      liteInventoryRevision: string;
      liteInventory: typeof STATION_DAILY_FIELDS;
      fullInventoryRevision: string;
      /** This host takes a choice and its receipts in one request. */
      bundledConsent: true;
      /** An earlier yes was taken back because its words changed. */
      askedAgain?: true;
    }
  > {
    await this.recoverPendingConsent();
    await this.loadDisclosureReceipt();
    const resolved = this.resolvedConfiguration();
    const pluginStatuses = await this.pluginPublishers?.status();
    const daily = this.publishers.local.dailySnapshot();
    const installation = this.installationAnalytics?.status();
    return {
      ...resolved,
      /** This host takes a choice and its receipts in one request (`telemetryConsent`). */
      bundledConsent: true as const,
      publishers: {
        ...resolved.publishers,
        ...(installation?.available || installation?.enrolled
          ? {
              kontour: {
                ...resolved.publishers.kontour,
                installationManagement: installation.active
                  ? ('active' as const)
                  : installation.enrolled
                    ? ('paused' as const)
                    : ('available' as const),
              },
            }
          : {}),
        ...Object.fromEntries(
          Object.entries(pluginStatuses ?? {}).map(([id, state]) => [
            id,
            { ...state, fullAvailable: state.endpointConfigured === true },
          ]),
        ),
        operator: {
          ...resolved.publishers.operator,
          fullAvailable: true,
          // The effective destination now: a receipt held for an address that
          // has since been removed delivers nothing.
          endpointConfigured: this.endpointConfigured,
        },
      },
      liteConfirmations: daily?.confirmations ?? {},
      liteNotices: daily?.notices ?? {},
      ...(daily?.askedAgain ? { askedAgain: true as const } : {}),
      liteInventoryRevision: LITE_TELEMETRY_INVENTORY_REVISION,
      liteInventory: STATION_DAILY_FIELDS,
      fullInventoryRevision: FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION,
    };
  }
  async disclosure(publisher?: TelemetryPublisherId): Promise<{
    publisher?: TelemetryPublisherId;
    destination?: string;
    acknowledged: boolean;
    inventoryRevision: string;
    events: Record<
      string,
      {
        description: string;
        properties: Record<
          string,
          { domain: readonly string[] | string; maxLength?: number }
        >;
      }
    >;
    envelope: string;
    acknowledgementProtocol: number;
    endpointConfigured: boolean;
    additionalHost?: string;
    telemetryEnabled: boolean;
    enabledSource: UsageTelemetryEnabledSource;
    publishers: ResolvedTelemetryConfiguration['publishers'];
  }> {
    if (publisher && publisher !== 'operator' && publisher !== 'kontour') {
      if (!this.pluginPublishers) throw new Error('Publisher unavailable');
      return this.pluginPublishers.disclosure(publisher);
    }
    await this.loadDisclosureReceipt();
    const resolved = this.resolvedConfiguration();
    const additionalHost =
      this.publisher === 'operator' &&
      this.endpoint &&
      URL.canParse(this.endpoint)
        ? new URL(this.endpoint).host
        : undefined;
    if (publisher === 'kontour' && this.publisher === 'operator') {
      if (!this.author)
        throw new Error('Author telemetry destination is unconfigured.');
      return {
        ...(await this.author.disclosure()),
        publishers: resolved.publishers,
      };
    }
    return {
      ...(this.publisher === 'kontour'
        ? { publisher: 'kontour' as const, destination: this.endpoint }
        : {}),
      ...(additionalHost ? { additionalHost } : {}),
      acknowledged: this.hasCurrentDisclosureReceipt,
      inventoryRevision: FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION,
      // The person reads the words; the wire keeps its own descriptions.
      events: Object.fromEntries(
        Object.entries(DETAILED_EVENT_WORDS).map(([event, description]) => [
          event,
          {
            ...USAGE_TELEMETRY_EVENTS[event as UsageTelemetryEvent],
            description,
          },
        ]),
      ),
      acknowledgementProtocol: PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
      envelope: Object.entries(PRODUCT_TELEMETRY_ENVELOPE)
        .map(
          ([scope, fields]) =>
            `${scope}: ` +
            Object.entries(fields)
              .map(([field, meaning]) => `${field}: ${meaning}`)
              .join(' '),
        )
        .join('\n\n'),
      endpointConfigured: this.endpointConfigured,
      telemetryEnabled: resolved.publishers[this.publisher].tier === 'full',
      publishers: resolved.publishers,
      enabledSource: resolved.publishers[this.publisher].source,
    };
  }
  get bufferedCount(): number {
    return this.buffer.length;
  }
  async deliveryStatus(): Promise<ProductTelemetryDeliveryStatus> {
    await this.loadDisclosureReceipt();
    const operator = resolveTelemetryConfiguration(
      this.appConfig,
      this.options.env ?? process.env,
      { operator: this.hasCurrentDisclosureReceipt },
    ).publishers.operator;
    const phase = !this.endpoint
      ? 'unconfigured'
      : operator.reason === 'disclosure'
        ? 'awaiting-disclosure'
        : operator.tier !== 'full'
          ? 'disabled'
          : this.latestDelivery === 'acknowledged'
            ? 'acknowledged'
            : this.latestDelivery === 'failed'
              ? 'failed'
              : 'ready';
    return {
      scope: 'current-process',
      observedAt: new Date().toISOString(),
      phase,
      endpointConfigured: this.endpointConfigured,
      keyConfigured: !!this.keyRef || (!this.savedDestination && !!this.apiKey),
      enabled: this.enabled,
      disclosureAcknowledged: this.hasCurrentDisclosureReceipt,
      sending: !!this.flushing,
      queued: this.buffer.length,
      counts: { ...this.counts },
      lastAttemptAt: this.lastAttemptAt,
      lastAcknowledged: this.lastAcknowledged
        ? { ...this.lastAcknowledged }
        : null,
      lastFailure: this.lastFailure ? { ...this.lastFailure } : null,
      failingSince: this.failingSince,
      probe: this.probeSnapshot(),
      ...(operator.managedDenial !== undefined
        ? { managedDenial: operator.managedDenial }
        : {}),
    };
  }
  private probeSnapshot(): TelemetryConnectionProbeStatus {
    return {
      ...this.probeStatus,
      failure: this.probeStatus.failure
        ? { ...this.probeStatus.failure }
        : null,
    };
  }
  async checkConnection(): Promise<TelemetryConnectionProbeStatus> {
    if (this.probing) return this.probing;
    let probeUrl: URL;
    try {
      if (!this.acceptingTracks)
        throw new TelemetryRequestError('service_stopped');
      if (!this.endpoint)
        throw new TelemetryRequestError('endpoint_unconfigured');
      probeUrl = new URL(this.endpoint);
      if (
        !['http:', 'https:'].includes(probeUrl.protocol) ||
        probeUrl.username ||
        probeUrl.password ||
        probeUrl.hash ||
        probeUrl.search ||
        !probeUrl.pathname.endsWith('/v1/product/events')
      )
        throw new TelemetryRequestError('probe_unsupported');
      probeUrl.pathname = probeUrl.pathname.replace(/events$/, 'probes');
    } catch (error) {
      const failure = telemetryRequestFailure(
        error instanceof TelemetryRequestError
          ? error
          : new TelemetryRequestError('probe_unsupported'),
      );
      this.probeStatus = {
        phase: failure.code === 'service_stopped' ? 'failed' : 'unsupported',
        checkedAt: failure.at,
        scope: null,
        failure,
      };
      return this.probeSnapshot();
    }
    this.probeStatus = {
      phase: 'checking',
      checkedAt: null,
      scope: null,
      failure: null,
    };
    const controller = new AbortController();
    const epoch = this.deliveryEpoch;
    this.probeAbort = controller;
    const timeout = setTimeout(() => controller.abort('timeout'), 3_000);
    this.probing = (async () => {
      try {
        const credential = await this.requestCredential(controller.signal);
        if (epoch !== this.deliveryEpoch) return this.probeSnapshot();
        credential.assertCurrent();
        const response = await abortableTelemetryOperation(
          this.fetchImpl(probeUrl, {
            method: 'POST',
            redirect: 'error',
            headers: {
              'content-type': 'application/json',
              ...(credential.key ? { 'x-api-key': credential.key } : {}),
            },
            body: JSON.stringify({
              protocol: 'station-product-probe/v1',
              inventoryRevision: PRODUCT_TELEMETRY_DATA_INVENTORY_REVISION,
            }),
            signal: controller.signal,
          }),
          controller.signal,
        );
        if ([404, 405, 426].includes(response.status))
          throw new TelemetryRequestError('probe_unsupported', response.status);
        if (!response.ok)
          throw new TelemetryRequestError('http_refused', response.status);
        const body = await readTelemetryJson(response, controller.signal);
        credential.assertCurrent();
        try {
          parseProductTelemetryProbeReceipt(
            body && typeof body === 'object' && 'probe' in body
              ? body.probe
              : null,
          );
        } catch {
          throw new TelemetryRequestError('receipt_invalid');
        }
        if (epoch !== this.deliveryEpoch) return this.probeSnapshot();
        if (!this.acceptingTracks || controller.signal.aborted)
          throw new TelemetryRequestError('service_stopped');
        this.probeStatus = {
          phase: 'ready',
          checkedAt: new Date().toISOString(),
          scope: 'postgres-schema-v1',
          failure: null,
        };
      } catch (error) {
        if (epoch !== this.deliveryEpoch) return this.probeSnapshot();
        const failure = telemetryRequestFailure(error, controller.signal);
        this.probeStatus = {
          phase:
            failure.code === 'probe_unsupported' ? 'unsupported' : 'failed',
          checkedAt: failure.at,
          scope: null,
          failure,
        };
      } finally {
        clearTimeout(timeout);
        if (this.probeAbort === controller) this.probeAbort = undefined;
        this.probing = undefined;
      }
      return this.probeSnapshot();
    })();
    return this.probing;
  }
  reconfigure(appConfig: AppConfig, recordSettingChange = false): void {
    const env = this.options.env ?? process.env;
    const destinations = resolveProductTelemetryEnvironment(env);
    const endpoint =
      this.publisher === 'kontour'
        ? resolveTelemetryConfiguration(appConfig, env).authorEndpoint
        : appConfig.productTelemetryEndpoint?.trim() ||
          destinations.endpoint.value;
    const keyRef =
      this.publisher === 'operator'
        ? appConfig.productTelemetryKeyRef?.trim() || undefined
        : undefined;
    const savedDestination =
      this.publisher === 'kontour' ||
      !!appConfig.productTelemetryEndpoint?.trim();
    const destinationChanged =
      endpoint !== this.endpoint ||
      keyRef !== this.keyRef ||
      savedDestination !== this.savedDestination;
    const nextTier = resolveTelemetryConfiguration(appConfig, env, {
      operator:
        this.publisher === 'operator' && this.hasCurrentDisclosureReceipt,
      kontour:
        this.publisher === 'kontour'
          ? this.hasCurrentDisclosureReceipt
          : this.author?.hasCurrentDisclosureReceipt,
    }).publishers[this.publisher].tier;
    if (this.enabled !== (nextTier === 'full') || destinationChanged) {
      this.deliveryEpoch++;
      this.latestDelivery = 'never';
      this.failingSince = null;
      this.lastFailure = null;
      this.resetRetry();
      this.warnedFailure = undefined;
    }
    if (destinationChanged) {
      this.requestAbort?.abort();
      this.probeAbort?.abort();
      this.counts.withdrawn += this.buffer.length;
      this.recordDropped(this.buffer, 'off');
      this.buffer.length = 0;
      this.lastAcknowledged = null;
      this.lastAttemptAt = null;
      this.probeStatus = {
        phase: 'never',
        checkedAt: null,
        scope: null,
        failure: null,
      };
    }
    this.endpoint = endpoint;
    this.keyRef = keyRef;
    this.savedDestination = savedDestination;
    const choiceChanged =
      JSON.stringify(this.appConfig.telemetryTier) !==
        JSON.stringify(appConfig.telemetryTier) ||
      this.appConfig.telemetryEnabled !== appConfig.telemetryEnabled;
    if (this.publisher === 'operator') {
      const prior = this.resolvedConfiguration().publishers;
      const next = resolveTelemetryConfiguration(appConfig, env, {
        operator: this.hasCurrentDisclosureReceipt,
        kontour: this.author?.hasCurrentDisclosureReceipt,
      }).publishers;
      for (const publisher of ['kontour', 'operator'] as const) {
        if (
          prior[publisher].tier !== next[publisher].tier ||
          (publisher === 'operator' && destinationChanged)
        )
          this.publishers.reconfigure(publisher);
      }
    }
    const changed = [
      ...new Set([...Object.keys(this.appConfig), ...Object.keys(appConfig)]),
    ].some(
      (key) =>
        JSON.stringify(appConfig[key as keyof AppConfig]) !==
        JSON.stringify(this.appConfig[key as keyof AppConfig]),
    );
    this.author?.reconfigure(appConfig);
    const previousConfig = this.appConfig;
    this.appConfig = appConfig;
    this.pluginPublishers?.reconfigure(previousConfig);
    if (recordSettingChange && changed && this.publisher === 'operator')
      void this.track('setting_category_changed', {
        category: choiceChanged || destinationChanged ? 'privacy' : 'other',
      }).catch((error) =>
        this.warn('Settings telemetry observation failed.', error),
      );
    if (!this.active) {
      // Disabling withdraws consent for data still in memory, so discard it rather than flushing it.
      if (this.timer) this.clearIntervalImpl(this.timer);
      this.timer = undefined;
      this.counts.withdrawn += this.buffer.length;
      this.recordDropped(this.buffer, 'off');
      this.buffer.length = 0;
      this.requestAbort?.abort();
    }
    if (this.started && this.publisher === 'operator' && choiceChanged) {
      // The refresh writes the daily state beneath the Station home, so it is
      // registered like every other accepted write: shutdown joins it, and
      // once shutdown has closed admission nothing new is started.
      if (this.acceptingTracks) {
        const refresh = this.refreshLiteConfirmations().catch((error) =>
          this.warn('Usage sharing confirmation unavailable.', error),
        );
        this.tracking.add(refresh);
        void refresh.finally(() => this.tracking.delete(refresh));
      }
    } else if (this.started) this.ensureTimer();
  }
  private async requestCredential(
    signal: AbortSignal,
  ): Promise<{ key?: string; assertCurrent: () => void }> {
    if (!this.keyRef)
      return {
        key: this.savedDestination ? undefined : this.apiKey,
        assertCurrent: () => {},
      };
    try {
      if (!this.endpoint || !this.options.telemetrySecretResolver)
        throw new Error();
      const credential = await abortableTelemetryOperation(
        this.options.telemetrySecretResolver.resolveForTelemetry({
          id: this.keyRef,
          transport: 'product',
          destination: this.endpoint,
          signal,
        }),
        signal,
      );
      return {
        key: credential.key,
        assertCurrent: () => {
          try {
            credential.assertCurrent();
          } catch {
            throw new TelemetryRequestError('credential_unavailable');
          }
        },
      };
    } catch (error) {
      if (signal.aborted) throw error;
      throw new TelemetryRequestError('credential_unavailable');
    }
  }
  track<E extends UsageTelemetryEvent>(
    event: E,
    properties: UsageTelemetryProperties<E>,
  ): Promise<void> {
    if (!this.acceptingTracks) return Promise.resolve();
    const operation = this.trackAccepted(
      event,
      properties,
      randomUUID(),
      new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString(),
      this.deliveryEpoch,
    ).catch((error) => this.warn('Usage telemetry observation failed.', error));
    this.tracking.add(operation);
    void operation.finally(() => this.tracking.delete(operation));
    return operation;
  }
  private rejectInventoryDrift(error: unknown): void {
    this.counts.rejected++;
    this.recordOutcome('drift_rejected');
    this.warn('Usage telemetry event dropped.', error);
  }
  private async trackAccepted<E extends UsageTelemetryEvent>(
    event: E,
    properties: UsageTelemetryProperties<E>,
    eventId: string,
    occurredAt: string,
    epoch: number,
  ): Promise<void> {
    // Freeze eligibility and the day at admission. Only a validated outcome
    // can invoke the writer, which rechecks the same consent under its lock.
    const recordTurn =
      this.publisher === 'operator' && event === 'engine_turn'
        ? this.installationAnalytics?.captureTurn()
        : undefined;
    if (!this.hasCurrentDisclosureReceipt) await this.loadDisclosureReceipt();
    try {
      assertUsageTelemetryInventoryContract(
        event,
        properties,
        [],
        [this.build.version],
      );
    } catch (error) {
      this.rejectInventoryDrift(error);
      return;
    }
    if (
      recordTurn &&
      'outcome' in properties &&
      (properties.outcome === 'completed' ||
        properties.outcome === 'failed' ||
        properties.outcome === 'aborted')
    )
      await recordTurn(properties.outcome);
    // Lite projects validated activity and maps its own build version at send time.
    if (this.publisher === 'operator')
      await this.publishers.observe(event, properties);
    // Detailed holds only what the person read about (DETAILED_EVENT_WORDS).
    if (!Object.hasOwn(DETAILED_EVENT_WORDS, event)) return;
    try {
      assertUsageTelemetryInventoryContract('station_started', {
        version: this.build.version,
        platform: this.build.platform,
        arch: this.build.arch,
      });
    } catch (error) {
      this.rejectInventoryDrift(error);
      return;
    }
    if (
      this.publisher === 'operator' &&
      this.author &&
      this.resolvedConfiguration().publishers.kontour.fullAvailable
    )
      void this.author.track(event, properties);
    const observation: BufferedEvent = {
      event,
      properties: redactDeep(properties) as Record<string, string>,
      event_id: eventId,
      occurred_at: occurredAt,
      observed_at: new Date(
        Math.floor(Date.now() / 60_000) * 60_000,
      ).toISOString(),
      build: { ...this.build },
    };
    if (!this.active || epoch !== this.deliveryEpoch) {
      const tier = this.resolvedConfiguration().publishers[this.publisher];
      await this.recordFull(
        [observation],
        'dropped',
        tier.reason === 'DNT'
          ? 'DNT'
          : !this.endpoint
            ? 'unconfigured'
            : tier.tier === 'off'
              ? 'off'
              : 'disclosure',
      );
      return;
    }
    try {
      const safeProperties = redactDeep(properties) as Record<string, string>;
      if (this.buffer.length === MAX_BUFFER) {
        this.recordDropped(this.buffer.slice(0, 1), 'overflow');
        this.buffer.shift();
        this.counts.overflowDropped++;
        this.recordOutcome('event_dropped');
        this.warn('Usage telemetry buffer overflow; dropped oldest event.');
      }
      this.buffer.push({
        event,
        properties: safeProperties,
        event_id: eventId,
        occurred_at: occurredAt,
        observed_at: new Date(
          Math.floor(Date.now() / 60_000) * 60_000,
        ).toISOString(),
        build: { ...this.build },
      });
      this.counts.buffered++;
      this.ensureTimer();
      if (this.buffer.length >= BATCH_SIZE) void this.flush();
    } catch (error) {
      this.counts.rejected++;
      this.recordOutcome('event_rejected');
      this.warn('Usage telemetry event dropped.', error);
    }
  }
  async mountPluginTelemetryPane(plugin: string) {
    if (!this.pluginPublishers) throw new Error('Plugin telemetry unavailable');
    return this.pluginPublishers.mountPane(plugin);
  }
  async countPluginTelemetry(
    plugin: string,
    events: Array<{
      event: string;
      attributes: Record<string, string | number>;
    }>,
  ) {
    if (!this.pluginPublishers) throw new Error('Plugin telemetry unavailable');
    await this.pluginPublishers.count(plugin, events);
    this.ensureTimer();
  }
  async pluginUninstalled(
    publisher: TelemetryPublisherId,
    reason?: TelemetryFeedback['reason'],
  ) {
    const resume = this.pluginPublishers?.withdraw(publisher);
    try {
      await this.pluginPublishers?.tierLowered(
        publisher,
        reason,
        'plugin-uninstalled',
      );
    } catch (error) {
      this.warn('Plugin uninstall feedback unavailable', error);
    } finally {
      this.pluginPublishers?.withdraw(publisher);
    }
    return resume;
  }
  /**
   * Asks once more after the words of the daily report changed: the saved yes
   * is taken back out of the settings, so the choice stands as open as on a
   * new Station and nothing is sent until somebody answers. A no is kept. If
   * the settings cannot be written, the old yes still sends nothing (its
   * receipt is not renewed), and the next start tries again.
   */
  private async askAgainAfterNewWording(): Promise<void> {
    const store = this.options.configStore;
    if (this.publisher !== 'operator' || !store || this.consentPending())
      return;
    if (this.publishers.answersToAskAgain().length === 0) return;
    try {
      await this.withChoiceWriteLock(async (recoveryPending) => {
        if (recoveryPending) throw recoveryPending;
        // Read again under the lock: an answer given meanwhile stands.
        const open = this.publishers.answersToAskAgain();
        if (open.length === 0) return;
        const updated = await store.mutateAppConfig((current) => ({
          telemetryTier: Object.fromEntries(
            open
              .filter((id) => (current.telemetryTier?.[id] ?? 'off') !== 'off')
              .map((id) => [id, undefined]),
          ) as AppConfig['telemetryTier'],
        }));
        this.reconfigure(updated);
        await this.publishers.rememberAskedAgain();
      });
    } catch (error) {
      this.warn(
        'The usage-sharing question could not be asked again; nothing is sent until it is answered.',
        error,
      );
    }
  }
  stationStarted(): Promise<void> {
    if (!this.acceptingTracks) return Promise.resolve();
    // The notice writes local state before track() registers the event.
    // Give shutdown ownership of that work even on an immediate quit.
    const startup = this.recordStationStarted();
    this.tracking.add(startup);
    void startup.then(
      () => this.tracking.delete(startup),
      (error) => {
        this.tracking.delete(startup);
        this.warn('Usage telemetry startup failed.', error);
      },
    );
    return startup;
  }
  private async recordStationStarted(): Promise<void> {
    await this.recoverPendingConsent();
    await this.askAgainAfterNewWording();
    await this.pluginPublishers?.notice(
      (this.options.env ?? process.env).STATION_STDOUT_HANDSHAKE !== '1',
    );
    if (this.publisher === 'operator' && !this.started) {
      this.started = true;
      try {
        await this.publishers.notice(
          (this.options.env ?? process.env).STATION_STDOUT_HANDSHAKE !== '1',
        );
        this.ensureTimer();
      } catch (error) {
        this.warn(
          'Usage telemetry notice unavailable; Lite remains gated.',
          error,
        );
      }
    }
    await this.track('station_started', {
      version: this.options
        .version as UsageTelemetryProperties<'station_started'>['version'],
      platform: process.platform,
      arch: process.arch,
    });
  }
  trackSessionRecovery(
    properties: UsageTelemetryProperties<'session_recovery'>,
  ): void {
    void this.track('session_recovery', properties).catch(() => undefined);
  }
  trackEngineTurn(properties: UsageTelemetryProperties<'engine_turn'>): void {
    void this.track('engine_turn', properties).catch(() => undefined);
  }
  private ensureTimer(): void {
    if (
      this.timer ||
      !this.acceptingTracks ||
      (!this.active &&
        (this.publisher === 'kontour' ||
          (!this.pluginPublishers?.configured &&
            !this.publishers.canSendDaily())))
    )
      return;
    this.timer = this.setIntervalImpl(() => {
      void Promise.all([this.flush(), this.flushDaily()]).catch((error) =>
        this.warn('Usage telemetry flush failed.', error),
      );
    }, FLUSH_INTERVAL_MS);
    this.timer?.unref?.();
  }
  private warn(message: string, error?: unknown): void {
    try {
      if (error === undefined) this.options.logger.warn(message);
      else
        this.options.logger.warn(message, {
          error: errorMessage(error),
        });
    } catch {
      /* optional diagnostics */
    }
  }
  /**
   * One warning per distinct failure (code and HTTP status), then debug until
   * the failure changes or a batch is acknowledged. Only the code and status
   * are logged: a receiver's detail is remote content, kept to the status.
   */
  private warnDeliveryFailure(
    message: string,
    failure: NonNullable<ProductTelemetryDeliveryStatus['lastFailure']>,
    retryInMs?: number,
  ): void {
    const key = `${failure.code}:${failure.httpStatus ?? ''}`;
    const context = {
      publisher: this.publisher,
      error: errorMessage(
        new TelemetryRequestError(failure.code, failure.httpStatus),
      ),
      ...(retryInMs === undefined ? {} : { retryInMs }),
    };
    try {
      if (key !== this.warnedFailure) {
        this.warnedFailure = key;
        this.options.logger.warn(message, context);
        return;
      }
      usageTelemetrySuppressedWarnings.add(1, {
        publisher: this.publisher,
        code: failure.code,
      });
      this.options.logger.debug?.(message, context);
    } catch {
      /* optional diagnostics */
    }
  }
  private recordBatch(
    outcome: 'acknowledged' | 'rejected' | 'retry_scheduled',
    failure?: NonNullable<ProductTelemetryDeliveryStatus['lastFailure']>,
  ): void {
    const status = failure?.httpStatus;
    try {
      usageTelemetryBatches.add(1, {
        publisher: this.publisher,
        outcome,
        ...(failure ? { code: failure.code } : {}),
        status_class:
          outcome === 'acknowledged'
            ? '2xx'
            : status === undefined
              ? 'none'
              : status >= 400 && status < 500
                ? '4xx'
                : status >= 500 && status < 600
                  ? '5xx'
                  : 'other',
      });
    } catch {
      /* optional observability */
    }
  }
  private resetRetry(): void {
    this.retryNotBefore = 0;
    this.consecutiveRetryableFailures = 0;
  }
  /** Defers the next non-shutdown attempt; returns the delay in milliseconds. */
  private scheduleRetry(retryAfterMs: number | undefined): number {
    this.consecutiveRetryableFailures++;
    const ceiling = Math.min(
      RETRY_MAX_MS,
      RETRY_BASE_MS * 2 ** Math.min(this.consecutiveRetryableFailures - 1, 20),
    );
    const jittered = ceiling / 2 + Math.random() * (ceiling / 2);
    const delay = Math.round(
      Math.min(RETRY_AFTER_MAX_MS, Math.max(jittered, retryAfterMs ?? 0)),
    );
    this.retryNotBefore = Date.now() + delay;
    return delay;
  }
  private recordOutcome(outcome: string, count = 1): void {
    try {
      usageTelemetryOutcomes.add(count, { outcome });
    } catch {
      /* optional observability */
    }
  }
  private async recordFull(
    events: BufferedEvent[],
    outcome: TelemetryOutboxEntry['outcome'],
    reason: TelemetryOutboxEntry['reason'],
    distinctId = '',
  ): Promise<void> {
    if (!events.length) return;
    if (outcome === 'dropped') {
      const recordedAt = new Date().toISOString();
      const key = `${recordedAt.slice(0, 10)}:${reason}`;
      const prior = this.dropped.get(key);
      this.dropped.set(key, {
        publisher: this.publisher,
        tier: 'full',
        recordedAt,
        outcome,
        reason,
        payload: {
          event: 'telemetry_dropped',
          count:
            (prior && 'count' in prior.payload ? prior.payload.count : 0) +
            events.length,
        },
      });
      return;
    }
    await this.publishers.local.record({
      publisher: this.publisher,
      tier: 'full',
      outcome,
      reason,
      recordedAt: new Date().toISOString(),
      payload: {
        schema_version: 1,
        inventory_revision: PRODUCT_TELEMETRY_DATA_INVENTORY_REVISION,
        distinct_id: distinctId,
        events: [...events],
      },
    });
  }
  private async flushDropped(): Promise<void> {
    const pending = [...this.dropped];
    this.dropped.clear();
    for (let index = 0; index < pending.length; index++) {
      try {
        await this.publishers.local.record(pending[index][1]);
      } catch (error) {
        for (const [key, entry] of pending.slice(index)) {
          const newer = this.dropped.get(key);
          if ('count' in entry.payload && newer && 'count' in newer.payload)
            entry.payload.count += newer.payload.count;
          this.dropped.set(key, entry);
        }
        this.warn('Usage telemetry ledger failed.', error);
        return;
      }
    }
  }
  private recordDropped(
    events: BufferedEvent[],
    reason: TelemetryOutboxEntry['reason'],
  ): void {
    if (!events.length) return;
    const operation = this.recordFull([...events], 'dropped', reason).catch(
      (error) => this.warn('Usage telemetry ledger failed.', error),
    );
    this.tracking.add(operation);
    void operation.finally(() => this.tracking.delete(operation));
  }
  private async distinctIdHash(): Promise<string> {
    return persistedRandomIdentifierHash(
      this.options.homeDir,
      'usage-telemetry-id',
      'Usage telemetry identity did not persist as a UUID.',
      { month: new Date(), publisherId: this.publisher },
    );
  }
  private async awaitFlushWithinDeadline(
    flushing: Promise<void>,
    deadline: number,
  ): Promise<void> {
    const remaining = Math.max(0, deadline - Date.now());
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    await Promise.race([
      flushing,
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(() => {
          // Shutdown begins by allowing an acknowledged request to finish.
          // Only expiry of its shared budget is allowed to cancel it.
          expired = true;
          this.requestAbort?.abort();
          resolve();
        }, remaining);
      }),
    ]);
    if (timeoutId) clearTimeout(timeoutId);
    // The abort ends the network wait, but the cancelled flush still records
    // its batch in the local ledger beneath the Station home. Join that local
    // settlement so shutdown never returns with a write still in flight.
    if (expired) await flushing.catch(() => undefined);
  }
  private async flushWithDeadline(deadline?: number): Promise<void> {
    if (!this.active || this.buffer.length === 0 || this.flushing)
      return this.flushing;
    // Shutdown's bounded final attempt (with a deadline) ignores the backoff.
    if (deadline === undefined && Date.now() < this.retryNotBefore) return;
    const batch = this.buffer.slice(0, BATCH_SIZE);
    const epoch = this.deliveryEpoch;
    const endpoint = this.endpoint!;
    this.counts.attempts++;
    this.lastAttemptAt = new Date().toISOString();
    this.flushing = (async () => {
      const controller = new AbortController();
      this.requestAbort = controller;
      const timeout = Math.max(
        0,
        Math.min(
          REQUEST_TIMEOUT_MS,
          deadline === undefined ? REQUEST_TIMEOUT_MS : deadline - Date.now(),
        ),
      );
      const timeoutId = setTimeout(() => controller.abort('timeout'), timeout);
      let wireId = '';
      try {
        const credential = await this.requestCredential(controller.signal);
        if (epoch !== this.deliveryEpoch) return;
        const distinctId = await abortableTelemetryOperation(
          this.distinctIdHash(),
          controller.signal,
        );
        // The last look before transport: a choice that began since is not
        // yet consent, so nothing leaves on it.
        if (
          epoch !== this.deliveryEpoch ||
          controller.signal.aborted ||
          this.consentPending()
        )
          return;
        wireId = distinctId;
        credential.assertCurrent();
        const response = await abortableTelemetryOperation(
          this.fetchImpl(endpoint, {
            method: 'POST',
            redirect: 'error',
            headers: {
              'content-type': 'application/json',
              ...(credential.key ? { 'x-api-key': credential.key } : {}),
            },
            body: JSON.stringify({
              schema_version: 1,
              inventory_revision: PRODUCT_TELEMETRY_DATA_INVENTORY_REVISION,
              distinct_id: distinctId,
              events: batch,
            } satisfies ProductTelemetryBatch),
            signal: controller.signal,
          }),
          controller.signal,
        );
        if (!response.ok)
          throw new TelemetryRequestError('http_refused', response.status, {
            detail: await readTelemetryErrorDetail(response, controller.signal),
            retryAfterMs:
              response.status === 429 || response.status === 503
                ? parseRetryAfterMs(response.headers?.get?.('retry-after'))
                : undefined,
          });
        const body = await readTelemetryJson(response, controller.signal);
        credential.assertCurrent();
        let receipt: ProductTelemetryCommitReceipt;
        try {
          receipt = parseProductTelemetryCommitReceipt(
            body && typeof body === 'object' && 'receipt' in body
              ? body.receipt
              : null,
            batch.map((event) => event.event_id),
          );
        } catch {
          throw new TelemetryRequestError('receipt_invalid');
        }
        // Withdrawal fences late acknowledgements, including a transport that ignored abort.
        if (epoch !== this.deliveryEpoch || controller.signal.aborted) return;
        for (const retained of batch) {
          const index = this.buffer.indexOf(retained);
          if (index !== -1) this.buffer.splice(index, 1);
        }
        await this.recordFull(batch, 'sent', 'acknowledged', distinctId);
        this.counts.acknowledged += receipt.eventIds.length;
        this.lastAcknowledged = {
          at: new Date().toISOString(),
          storedAt: receipt.storedAt,
          eventCount: receipt.eventIds.length,
        };
        this.latestDelivery = 'acknowledged';
        this.failingSince = null;
        this.resetRetry();
        this.warnedFailure = undefined;
        this.recordBatch('acknowledged');
      } catch (error) {
        if (epoch !== this.deliveryEpoch) return;
        const failure = telemetryRequestFailure(error, controller.signal);
        this.counts.failedAttempts++;
        this.lastFailure = failure;
        this.latestDelivery = 'failed';
        this.failingSince ??= new Date().toISOString();
        this.recordOutcome('batch_failed');
        if (isPermanentTelemetryFailure(failure)) {
          // Resending cannot change a 4xx judgement of the request, so the
          // batch leaves the queue before any ledger write can fail (#4994).
          for (const retained of batch) {
            const index = this.buffer.indexOf(retained);
            if (index !== -1) this.buffer.splice(index, 1);
          }
          this.counts.rejected += batch.length;
          // The receiver answered, so the next batch need not wait.
          this.resetRetry();
          this.recordBatch('rejected', failure);
          this.warnDeliveryFailure(
            'Usage telemetry batch rejected; dropped.',
            failure,
          );
          await this.recordFull(batch, 'dropped', 'rejected', wireId);
          return;
        }
        const retryInMs = this.scheduleRetry(
          error instanceof TelemetryRequestError
            ? error.refusal.retryAfterMs
            : undefined,
        );
        this.recordBatch('retry_scheduled', failure);
        this.warnDeliveryFailure(
          'Usage telemetry batch failed; retry scheduled.',
          failure,
          retryInMs,
        );
        // #5053: the batch stays queued, so nothing is dropped yet. The ledger
        // records a batch once, when it leaves the queue (sent, rejected,
        // withdrawn or shutdown); attempt history lives in the delivery counts
        // and the batches metric.
      } finally {
        clearTimeout(timeoutId);
        if (this.requestAbort === controller) this.requestAbort = undefined;
        this.flushing = undefined;
      }
    })();
    return this.flushing;
  }
  async flushDaily(): Promise<void> {
    if (this.publisher !== 'operator' || !this.acceptingTracks) return;
    await this.recoverPendingConsent();
    if (this.consentPending()) return;
    if (this.dailyFlushing) return this.dailyFlushing;
    this.dailyFlushing = Promise.all([
      this.publishers.flushDaily(),
      this.pluginPublishers?.flushDaily(),
    ])
      .then(() => undefined)
      .finally(() => {
        this.dailyFlushing = undefined;
      });
    return this.dailyFlushing;
  }
  async flush(): Promise<void> {
    if (!this.acceptingTracks) return this.flushing;
    await this.recoverPendingConsent();
    if (this.consentPending()) return this.flushing;
    const run = Promise.all([
      this.pluginPublishers?.flushFull(),
      this.flushDropped(),
      this.author?.flushDropped(),
      this.flushWithDeadline(),
      this.author?.flushWithDeadline(),
    ]).then(() => undefined);
    this.flushRuns.add(run);
    try {
      await run;
    } finally {
      this.flushRuns.delete(run);
    }
  }
  async shutdown(signal?: AbortSignal): Promise<void> {
    const abortRequest = () => this.requestAbort?.abort();
    try {
      // Close admission before observing background work. Every accepted
      // track is registered synchronously, so this drain includes fire-and-
      // forget startup and orchestration telemetry that may still be reading
      // disclosure state or starting persistence beneath the Station home.
      this.acceptingTracks = false;
      this.probeAbort?.abort();
      if (this.timer) this.clearIntervalImpl(this.timer);
      this.timer = undefined;
      // Network cancellation is installed before waiting on local daily publication.
      if (signal?.aborted) abortRequest();
      else signal?.addEventListener('abort', abortRequest, { once: true });
      const aborted = new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      // Reserve the rest of the 1.5s optional budget for local ledger settlement.
      const deadline = Date.now() + 1_000;
      const authorShutdown = this.author?.shutdown(signal);
      if (this.publisher === 'operator') {
        this.publishers.stop();
        this.pluginPublishers?.stop();
        await this.dailyFlushing?.catch((error) =>
          this.warn('Usage telemetry daily shutdown failed.', error),
        );
      }
      await Promise.race([Promise.allSettled([...this.tracking]), aborted]);
      if (signal?.aborted) {
        this.recordDropped(this.buffer, 'transport');
        this.counts.shutdownDropped += this.buffer.length;
        if (this.buffer.length > 0)
          this.recordOutcome('shutdown_dropped', this.buffer.length);
        this.buffer.length = 0;
        // The request is already aborted; what remains is local ledger work
        // beneath the home (the cancelled flush and the dropped record).
        await this.flushing?.catch(() => undefined);
        await Promise.allSettled([...this.tracking]);
        await authorShutdown;
        return;
      }
      if (this.flushing)
        await this.awaitFlushWithinDeadline(this.flushing, deadline);
      for (
        let attempt = 0;
        this.buffer.length > 0 &&
        !signal?.aborted &&
        attempt < MAX_SHUTDOWN_FLUSH_ATTEMPTS &&
        Date.now() < deadline;
        attempt++
      )
        await this.awaitFlushWithinDeadline(
          this.flushWithDeadline(deadline),
          deadline,
        );
      if (this.buffer.length > 0) {
        this.counts.shutdownDropped += this.buffer.length;
        this.recordOutcome('shutdown_dropped', this.buffer.length);
        this.warn('Usage telemetry shutdown left events unsent.');
      }
      await this.recordFull(this.buffer, 'dropped', 'transport');
      this.buffer.length = 0;
      await authorShutdown;
    } catch (error) {
      this.warn('Usage telemetry shutdown failed.', error);
    } finally {
      // Track- and timer-started flush() runs write the dropped ledger beneath
      // the home after their request settles. Every request is aborted or
      // joined by now, so what remains is local; join it before returning.
      await Promise.allSettled([...this.flushRuns]);
      await this.flushDropped().catch((error) =>
        this.warn('Usage telemetry ledger failed.', error),
      );
      signal?.removeEventListener('abort', abortRequest);
    }
  }
}
