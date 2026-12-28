import { randomUUID } from 'node:crypto';
import type {
  ProductTelemetryBuild,
  StationDailyPing,
  TelemetryConfirmationReceipt,
  TelemetryFeedback,
  TelemetryOutboxEntry,
  UsageTelemetryEvent,
  UsageTelemetryProperties,
} from '@kontourai/station-contracts/product-telemetry';
import { TELEMETRY_ENGINES } from '@kontourai/station-contracts/product-telemetry';
import { isAcpFamilyEngine } from '@kontourai/station-contracts/provider';
import { telemetrySendingForbidden } from '@kontourai/station-contracts/telemetry-sending';
import {
  agreedToEarlierLiteWording,
  LITE_TELEMETRY_INVENTORY_REVISION,
  liteTelemetryNoticeText,
  liteTelemetryTerminalLines,
  mapRuntimeChannelToTelemetryChannel,
  mapRuntimeVersionToTelemetryVersion,
  parseStationDailyPing,
  parseTelemetryFeedback,
} from '@kontourai/station-shared/product-telemetry';
import {
  cacheInclusivePromptTokens,
  type UsageObservation,
} from '@kontourai/station-shared/usage-fold';
import type { ResolvedTelemetryConfiguration } from '../domain/telemetry-configuration.js';
import { writeUserNotice } from '../utils/logger.js';
import { InstallationAnalytics } from './installation-analytics.js';
import {
  type TelemetryDailyState,
  TelemetryLocalState,
} from './telemetry-local-state.js';
import { abortableTelemetryOperation } from './telemetry-response.js';

type Publisher = 'kontour' | 'operator';
interface ConfirmationWrite {
  via: 'onboarding' | 'settings' | 'cli';
  publishers: readonly string[];
}
interface PublisherOptions {
  installationPreview?: import('./feature-previews/feature-preview-registry.js').FeaturePreviewSelector;
  homeDir: string;
  build: ProductTelemetryBuild;
  channel?: string;
  configuration: () => ResolvedTelemetryConfiguration;
  operatorEndpoint: () => string | undefined;
  facts?: () => Promise<
    Pick<
      StationDailyPing,
      | 'paired_devices_bucket'
      | 'private_plugins_bucket'
      | 'layouts_customized'
      | 'home_replaced'
      | 'branding_overridden'
    >
  >;
  usage?: (day: string) => readonly UsageObservation[];
  fetch: typeof globalThis.fetch;
}
const PUBLISHERS = ['kontour', 'operator'] as const;
/**
 * A version that kept no receipts took a saved yes as the answer. Kept in the
 * receipts' own form, so the day that file is next written does not make it
 * look like a new choice.
 */
function keptConfirmations(
  prior: TelemetryDailyState | undefined,
): NonNullable<TelemetryDailyState['confirmations']> {
  if (!prior) return {};
  if (prior.confirmations) return prior.confirmations;
  const earlier = (publisher: Publisher): TelemetryConfirmationReceipt => ({
    publisher,
    tier: 'lite',
    inventoryRevision: '',
    confirmedAt: new Date(0).toISOString(),
    via: 'settings',
  });
  return { kontour: earlier('kontour'), operator: earlier('operator') };
}
function utcWeek(date: Date): string {
  const monday = new Date(date);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}
function age(
  first: string,
  day: string,
): StationDailyPing['install_age_bucket'] {
  const days = Math.max(0, (Date.parse(day) - Date.parse(first)) / 86_400_000);
  return days === 0
    ? '0d'
    : days <= 7
      ? '1-7d'
      : days <= 30
        ? '8-30d'
        : days <= 90
          ? '31-90d'
          : '91d+';
}
function bucket(count: number): '0' | '1' | '2-3' | '4+' {
  return count === 0 ? '0' : count === 1 ? '1' : count <= 3 ? '2-3' : '4+';
}

/** Identifier-free daily sender. Full operator batching retains its existing receipt protocol. */
export class TelemetryPublisherService {
  readonly local: TelemetryLocalState;
  readonly installations?: InstallationAnalytics;
  private readonly epochs: Record<Publisher, number> = {
    kontour: 0,
    operator: 0,
  };
  private readonly requests = new Map<AbortController, Publisher>();
  private stopped = false;
  private readonly announced = new Set<Publisher>();
  constructor(private readonly options: PublisherOptions) {
    this.local = new TelemetryLocalState(options.homeDir);
    if (options.installationPreview) {
      this.installations = new InstallationAnalytics({
        homeDir: options.homeDir,
        preview: options.installationPreview,
        reserveDay: async (day) => {
          await this.local.daily((state) => {
            if (!state) throw new Error('Telemetry daily state is unavailable');
            if ((state.reported.kontour ?? '') < day)
              state.reported.kontour = day;
            return state;
          });
        },
        version: options.build.version,
        channel: options.channel,
        fetch: options.fetch,
        receipt: () => {
          const config = options.configuration();
          if (
            this.local.pendingConsent() ||
            config.authorEndpoint !==
              'https://telemetry.kontourai.io/v1/lite/station' ||
            config.publishers.kontour.tier !== 'lite' ||
            config.publishers.kontour.confirmationTier !== 'lite'
          )
            return;
          const receipt = this.local.confirmations().kontour;
          return this.confirmed('kontour', receipt)
            ? receipt?.confirmedAt
            : undefined;
        },
      });
    }
  }
  private endpoint(publisher: Publisher) {
    return publisher === 'kontour'
      ? this.options.configuration().authorEndpoint
      : this.options.operatorEndpoint();
  }
  reconfigure(publisher?: Publisher): void {
    if (!publisher || publisher === 'kontour')
      this.installations?.cancelDelivery();
    for (const name of PUBLISHERS)
      if (!publisher || publisher === name) this.epochs[name]++;
    // Already dispatched bodies cannot be withdrawn; retain their bounded delivery result.
  }
  stop(): void {
    this.stopped = true;
    this.installations?.stop();
    this.reconfigure();
    for (const request of this.requests.keys()) request.abort();
  }
  private confirmed(
    publisher: Publisher,
    receipt: TelemetryConfirmationReceipt | undefined,
  ): boolean {
    const choice = this.options.configuration().publishers[publisher];
    return (
      receipt?.publisher === publisher &&
      Number.isFinite(Date.parse(receipt.confirmedAt)) &&
      receipt.inventoryRevision === LITE_TELEMETRY_INVENTORY_REVISION &&
      receipt.tier === choice.confirmationTier &&
      choice.tier !== 'off'
    );
  }
  /** Destinations whose saved yes was given under earlier words. */
  answersToAskAgain(): Publisher[] {
    const daily = this.local.dailySnapshot();
    const choices = this.options.configuration().publishers;
    return PUBLISHERS.filter(
      (publisher) =>
        choices[publisher].source === 'config' &&
        choices[publisher].confirmationTier !== 'off' &&
        agreedToEarlierLiteWording(daily, publisher),
    );
  }
  /** After the earlier yes was taken out of the settings. */
  async rememberAskedAgain(): Promise<void> {
    await this.local.daily((state) => {
      if (!state) throw new Error('Telemetry daily state is unavailable');
      state.askedAgain = true;
      return state;
    });
    await this.refreshConfirmations();
  }
  canSendDaily(): boolean {
    const receipts = this.local.confirmations();
    return PUBLISHERS.some(
      (publisher) =>
        !!this.endpoint(publisher) &&
        this.confirmed(publisher, receipts[publisher]),
    );
  }
  async refreshConfirmations(
    confirmation?: Parameters<
      TelemetryPublisherService['applyConfirmations']
    >[1],
  ): Promise<void> {
    if (this.options.configuration().publishers.kontour.tier !== 'lite')
      await this.installations?.stopSharing();
    await this.local.daily((prior) => {
      const state = prior ?? this.seed(new Date());
      this.applyConfirmations(state, confirmation);
      return state;
    });
  }
  private applyConfirmations(
    state: TelemetryDailyState,
    confirmation?: ConfirmationWrite,
  ): void {
    const choices = this.options.configuration().publishers;
    state.confirmations = keptConfirmations(state);
    for (const publisher of PUBLISHERS) {
      const choice = choices[publisher];
      const managedDefault =
        choice.reason === 'managed' && !choice.confirmationTier;
      const tier = managedDefault ? 'off' : choice.confirmationTier;
      if (!tier) {
        delete state.confirmations[publisher];
        continue;
      }
      const via = confirmation?.publishers.includes(publisher)
        ? confirmation.via
        : undefined;
      const origin = managedDefault
        ? 'managed'
        : choice.source === 'env'
          ? 'env'
          : (via ?? 'settings');
      if (via) delete state.askedAgain;
      const receipt = state.confirmations[publisher];
      if (
        receipt?.publisher === publisher &&
        receipt.tier === tier &&
        Number.isFinite(Date.parse(receipt.confirmedAt)) &&
        receipt.inventoryRevision === LITE_TELEMETRY_INVENTORY_REVISION &&
        (origin === 'env' || origin === 'managed'
          ? receipt.via === origin
          : receipt.via !== 'env' && receipt.via !== 'managed') &&
        (!via || receipt.via === origin)
      )
        continue;
      // A yes given under earlier words is not renewed: it waits for a new
      // answer, and nothing is sent on it. A no needs no second asking.
      if (
        !via &&
        origin === 'settings' &&
        tier !== 'off' &&
        agreedToEarlierLiteWording(state, publisher)
      )
        continue;
      state.confirmations[publisher] = {
        publisher,
        tier,
        inventoryRevision: LITE_TELEMETRY_INVENTORY_REVISION,
        confirmedAt: new Date().toISOString(),
        via: origin,
      };
    }
    this.settleSharingSince(state);
  }
  /**
   * The day `publisher` has shared since without a break, or undefined while it
   * does not share. Not the receipt's own time: that is renewed when the same
   * choice is confirmed again, and it survives Do Not Track and a managed off.
   */
  private sharingSince(
    state: TelemetryDailyState,
    publisher: Publisher,
  ): string | undefined {
    const receipt = state.confirmations?.[publisher];
    if (
      !receipt ||
      receipt.tier === 'off' ||
      receipt.inventoryRevision !== LITE_TELEMETRY_INVENTORY_REVISION ||
      this.options.configuration().publishers[publisher].tier === 'off'
    )
      return;
    const today = new Date().toISOString().slice(0, 10);
    const since = state.sharingSince
      ? state.sharingSince[publisher]
      : receipt.confirmedAt.slice(0, 10);
    // A backward clock correction must not hold reports until a future day.
    return since && since < today ? since : today;
  }
  private settleSharingSince(state: TelemetryDailyState): void {
    const settled: NonNullable<TelemetryDailyState['sharingSince']> = {};
    for (const publisher of PUBLISHERS) {
      const since = this.sharingSince(state, publisher);
      if (since) settled[publisher] = since;
    }
    state.sharingSince = settled;
  }
  /** Whether a report for `day` holds nothing from before sharing was on. */
  private mayReport(
    state: TelemetryDailyState,
    publisher: Publisher,
    day: string,
  ): boolean {
    const since = this.sharingSince(state, publisher);
    return since !== undefined && since < day;
  }
  /**
   * The first report after a yes must not say, with a "no", that Station was
   * already used earlier in that week or month.
   */
  private firstActive(
    state: TelemetryDailyState,
    publisher: Publisher,
    { day, ping }: NonNullable<TelemetryDailyState['previous']>,
  ): Pick<
    StationDailyPing,
    'first_active_this_week' | 'first_active_this_month'
  > {
    const since = this.sharingSince(state, publisher);
    const reported = state.reported[publisher];
    const firstIn = (period: (day: string) => string) =>
      !!since &&
      period(since) === period(day) &&
      (!reported || period(reported) !== period(day));
    return {
      first_active_this_week:
        ping.first_active_this_week || firstIn((d) => utcWeek(new Date(d))),
      first_active_this_month:
        ping.first_active_this_month || firstIn((d) => d.slice(0, 7)),
    };
  }
  private seed(now: Date, prior?: TelemetryDailyState): TelemetryDailyState {
    const channel =
      mapRuntimeChannelToTelemetryChannel(this.options.channel) ?? 'unknown';
    const day = now.toISOString().slice(0, 10);
    const week = utcWeek(now);
    const month = day.slice(0, 7);
    return {
      firstRun: prior?.firstRun ?? day,
      lastActiveDay: prior?.lastActiveDay ?? '',
      lastActiveWeek: prior?.lastActiveWeek ?? '',
      lastActiveMonth: prior?.lastActiveMonth ?? '',
      day,
      attempted: prior?.attempted ?? {},
      reported: prior?.reported ?? {},
      ...(prior && prior.day < day
        ? { previous: { day: prior.day, ping: prior.ping } }
        : {}),
      lowerings: prior?.lowerings ?? {},
      feedbackDays: prior?.feedbackDays ?? {},
      engineFailures: {},
      notices: prior?.notices ?? {},
      confirmations: keptConfirmations(prior),
      ...(prior?.sharingSince ? { sharingSince: prior.sharingSince } : {}),
      ...(prior?.askedAgain ? { askedAgain: prior.askedAgain } : {}),
      ping: {
        event: 'station_daily',
        event_id: randomUUID(),
        version: this.options.build.version,
        channel,
        platform: process.platform,
        arch: process.arch,
        surfaces_today: [],
        engines_used_today: [],
        first_active_this_week: prior?.lastActiveWeek !== week,
        first_active_this_month: prior?.lastActiveMonth !== month,
        install_age_bucket: age(prior?.firstRun ?? day, day),
        paired_devices_bucket: '0',
        distribution: 'unknown',
        public_plugins_enabled: [],
        private_plugins_bucket: '0',
        branding_overridden: false,
        home_replaced: false,
        layouts_customized: 'unknown',
        setup_abandoned_step: 'none',
        engine_connect_failures: [],
        safe_mode_entered: 0,
        plugin_disabled_after_crash: 0,
      },
    };
  }
  private async update(
    update?: (ping: TelemetryDailyState['ping']) => void,
    active = false,
  ): Promise<void> {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    await this.local.daily((prior) => {
      const state =
        !prior || prior.day !== today
          ? this.seed(now, prior ?? undefined)
          : prior;
      // Use counted while sharing is off ends an earlier yes, however short.
      this.settleSharingSince(state);
      update?.(state.ping);
      if (active) {
        state.lastActiveDay = today;
        state.lastActiveWeek = utcWeek(now);
        state.lastActiveMonth = today.slice(0, 7);
      }
      return state;
    });
  }
  async notice(headless: boolean): Promise<void> {
    const resolved = this.options.configuration().publishers;
    if (
      PUBLISHERS.every((publisher) => resolved[publisher].reason === 'managed')
    ) {
      await this.refreshConfirmations();
      return;
    }
    const facts = await this.options.facts?.();
    await this.update((ping) => {
      if (facts) Object.assign(ping, facts);
    });
    // A headless start records its own printed notice. That is a consent
    // write like any other: it runs under the per-home lock, never inside a
    // choice that is being applied.
    await this.local.withConsentLock(() => this.writeStartupNotice(headless));
  }
  private async writeStartupNotice(headless: boolean): Promise<void> {
    const resolved = this.options.configuration().publishers;
    await this.refreshConfirmations();
    if (!headless) return;
    const outstanding = PUBLISHERS.filter(
      (publisher) =>
        !this.announced.has(publisher) &&
        resolved[publisher].tier !== 'off' &&
        !resolved[publisher].confirmationTier,
    );
    if (outstanding.length) {
      writeUserNotice(
        [liteTelemetryNoticeText(), ...liteTelemetryTerminalLines()].join('\n'),
      );
      for (const publisher of outstanding) this.announced.add(publisher);
    }
  }
  async recordNotice(
    publisher: Publisher,
    inventoryRevision: string,
    shownAt = new Date().toISOString(),
  ): Promise<void> {
    if (inventoryRevision !== LITE_TELEMETRY_INVENTORY_REVISION)
      throw new Error('Telemetry notice changed');
    await this.update();
    await this.local.daily((state) => {
      if (!state) throw new Error('Telemetry daily state is unavailable');
      state.notices[publisher] = {
        publisher,
        inventoryRevision,
        shownAt,
      };
      return state;
    });
  }
  async observe<E extends UsageTelemetryEvent>(
    event: E,
    properties: UsageTelemetryProperties<E>,
  ): Promise<void> {
    // Unrelated Full observations do not mutate the daily accumulator.
    if (
      ![
        'engine_turn',
        'client_connected',
        'setup_abandoned',
        'safe_mode_entered',
        'plugin_disabled_after_crash',
        'engine_connect_failed',
      ].includes(event)
    )
      return;
    // Only fields already validated against the Full inventory reach this projection.
    await this.update((ping) => {
      if (
        event === 'engine_turn' &&
        'engine' in properties &&
        !ping.engines_used_today.includes(
          properties.engine as StationDailyPing['engines_used_today'][number],
        )
      )
        ping.engines_used_today.push(
          properties.engine as StationDailyPing['engines_used_today'][number],
        );
      if (
        event === 'client_connected' &&
        'surface' in properties &&
        !ping.surfaces_today.includes(
          properties.surface as StationDailyPing['surfaces_today'][number],
        )
      )
        ping.surfaces_today.push(
          properties.surface as StationDailyPing['surfaces_today'][number],
        );
      if (event === 'setup_abandoned' && 'step' in properties)
        ping.setup_abandoned_step =
          properties.step as StationDailyPing['setup_abandoned_step'];
      if (event === 'safe_mode_entered')
        ping.safe_mode_entered = Math.min(65535, ping.safe_mode_entered + 1);
      if (event === 'plugin_disabled_after_crash')
        ping.plugin_disabled_after_crash = Math.min(
          65535,
          ping.plugin_disabled_after_crash + 1,
        );
    }, true);
    if (event === 'engine_connect_failed' && 'engine' in properties) {
      await this.local.daily((state) => {
        if (!state) throw new Error('Telemetry daily state is unavailable');
        const ping = state.ping;
        const engine =
          properties.engine as StationDailyPing['engines_used_today'][number];
        const entry = ping.engine_connect_failures.find(
          (row) => row.engine === engine,
        );
        const count = Math.min(65535, (state.engineFailures[engine] ?? 0) + 1);
        state.engineFailures[engine] = count;
        if (entry) entry.bucket = bucket(count);
        else
          ping.engine_connect_failures.push({ engine, bucket: bucket(count) });
        return state;
      });
    }
  }
  /**
   * Re-derives the confirmation receipts from the saved choice, after a
   * choice's records were put back, so what this service believes is what is
   * on disk. A send needs a confirmation for the choice in force, never a
   * recorded notice.
   */
  async resyncNotices(): Promise<void> {
    await this.refreshConfirmations();
  }
  async flushDaily(): Promise<void> {
    // A usage-sharing choice that has not finished is not consent: nothing is
    // admitted while its journal stands. Re-checked below, at the moment a day
    // is reserved and again at transport, because a choice can begin while
    // this run is already in flight.
    if (this.stopped || this.local.pendingConsent()) return;
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const facts = await this.options.facts?.();
    const yesterday = new Date(now.getTime() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const installationMode = await this.installations?.flush();
    const stateBeforeFlush = this.local.dailySnapshot();
    const snapshotDay =
      stateBeforeFlush?.day === today
        ? stateBeforeFlush.previous?.day
        : stateBeforeFlush?.day;
    const choices = this.options.configuration().publishers;
    const tokens =
      stateBeforeFlush &&
      snapshotDay === yesterday &&
      PUBLISHERS.some(
        (publisher) =>
          choices[publisher].tier !== 'off' &&
          choices[publisher].confirmationTier &&
          this.endpoint(publisher) &&
          this.mayReport(stateBeforeFlush, publisher, yesterday) &&
          stateBeforeFlush.attempted[publisher] !== today,
      )
        ? this.readTokenBuckets(yesterday)
        : undefined;
    const jobs: Array<{
      publisher: Publisher;
      payload: StationDailyPing;
      confirmation: TelemetryConfirmationReceipt;
    }> = [];
    await this.local.daily((prior) => {
      const state =
        !prior || prior.day !== today
          ? this.seed(now, prior ?? undefined)
          : prior;
      this.applyConfirmations(state);
      if (facts) Object.assign(state.ping, facts);
      const snapshot = state.previous;
      if (!snapshot || snapshot.day !== yesterday) return state;
      const ping = snapshot.ping;
      if (
        !tokens?.length &&
        !ping.surfaces_today.length &&
        !ping.engines_used_today.length &&
        ping.setup_abandoned_step === 'none' &&
        !ping.engine_connect_failures.length &&
        !ping.safe_mode_entered &&
        !ping.plugin_disabled_after_crash
      )
        return state;
      for (const publisher of PUBLISHERS) {
        if (
          publisher === 'kontour' &&
          (installationMode || this.installations?.hasPendingDay(yesterday))
        )
          continue;
        const confirmation = state.confirmations?.[publisher];
        if (
          !confirmation ||
          !this.confirmed(publisher, confirmation) ||
          !this.endpoint(publisher) ||
          !this.mayReport(state, publisher, snapshot.day)
        )
          continue;
        // A backward clock correction must not retain a reservation in the future.
        if ((state.attempted[publisher] ?? '') > today) {
          delete state.attempted[publisher];
          delete state.reported[publisher];
        }
        if (
          state.attempted[publisher] === today ||
          state.reported[publisher] === snapshot.day
        )
          continue;
        // A choice that began after this run did leaves its receipts staged:
        // reserve nothing on them.
        if (this.local.pendingConsent()) continue;
        // Reserve before I/O: concurrent processes cannot duplicate an attempt.
        const firstActive = this.firstActive(state, publisher, snapshot);
        state.attempted[publisher] = today;
        state.reported[publisher] = snapshot.day;
        const { engine_tokens_today: _previousTokens, ...daily } = ping;
        jobs.push({
          publisher,
          payload: parseStationDailyPing(
            {
              ...daily,
              ...firstActive,
              ...(tokens?.length ? { engine_tokens_today: tokens } : {}),
              version: mapRuntimeVersionToTelemetryVersion(
                snapshot.ping.version,
              ),
              event_id: randomUUID(),
            },
            [],
            'semver',
          ),
          confirmation,
        });
      }
      return state;
    });
    await Promise.all(
      jobs.map(({ publisher, payload, confirmation }) =>
        this.send(publisher, payload, this.confirmed(publisher, confirmation)),
      ),
    );
  }
  private readTokenBuckets(
    day: string,
  ): StationDailyPing['engine_tokens_today'] {
    try {
      // The canonical allocation emits separate component rows for one event.
      const observations = new Map<string, UsageObservation>();
      for (const observation of this.options.usage?.(day) ?? []) {
        const key = JSON.stringify([
          observation.sourceEventId,
          observation.provider,
        ]);
        observations.set(key, { ...observations.get(key), ...observation });
      }
      const totals = new Map<(typeof TELEMETRY_ENGINES)[number], number>();
      for (const usage of observations.values()) {
        const engine =
          TELEMETRY_ENGINES.find(
            (engine) =>
              engine ===
              (usage.provider === 'station-agent'
                ? 'station'
                : // OpenCode chats count as ACP, as before the engine existed.
                  isAcpFamilyEngine(usage.provider)
                  ? 'acp'
                  : usage.provider),
          ) ?? 'other';
        const tokens =
          (cacheInclusivePromptTokens(usage.provider, usage) ??
            usage.inputTokens ??
            0) + (usage.outputTokens ?? 0);
        totals.set(engine, (totals.get(engine) ?? 0) + tokens);
      }
      return [...totals]
        .filter(([, tokens]) => tokens > 0)
        .map(([engine, tokens]) => ({
          engine,
          bucket:
            tokens <= 10_000
              ? '1-10k'
              : tokens <= 100_000
                ? '10k-100k'
                : tokens <= 1_000_000
                  ? '100k-1M'
                  : tokens <= 10_000_000
                    ? '1M-10M'
                    : '10M+',
        }));
    } catch {
      // Accounting is optional; its failure must not suppress the rest of Lite.
      return undefined;
    }
  }
  async tierLowered(
    publisher: Publisher,
    reason?: TelemetryFeedback['reason'],
  ): Promise<void> {
    const choice = this.options.configuration().publishers[publisher];
    if (telemetrySendingForbidden(choice) || !choice.confirmationTier) return;
    let sendReason = false;
    await this.update();
    await this.local.daily((state) => {
      if (!state) throw new Error('Telemetry daily state is unavailable');
      const today = new Date().toISOString().slice(0, 10);
      state.feedbackDays ??= {};
      sendReason =
        !!reason &&
        reason !== 'skip' &&
        state.feedbackDays[publisher] !== today;
      if (sendReason) state.feedbackDays[publisher] = today;
      state.lowerings ??= {};
      state.lowerings[publisher] = {
        at: new Date().toISOString(),
        feedbackSent: sendReason,
      };
      return state;
    });
    if (sendReason && reason)
      await this.send(
        publisher,
        { publisher, action: 'tier-lowered', reason },
        true,
      );
  }
  async feedback(payload: TelemetryFeedback): Promise<boolean> {
    try {
      payload = parseTelemetryFeedback(payload);
    } catch {
      if (payload.publisher === 'kontour' || payload.publisher === 'operator')
        await this.local.record({
          publisher: payload.publisher,
          tier: 'lite',
          recordedAt: new Date().toISOString(),
          outcome: 'dropped',
          reason: 'invalid',
          payload: { event: 'telemetry_dropped', count: 1 },
        });
      return false;
    }
    if (payload.publisher !== 'kontour' && payload.publisher !== 'operator')
      return false;
    const publisher = payload.publisher;
    if (
      payload.action !== 'tier-lowered' ||
      telemetrySendingForbidden(
        this.options.configuration().publishers[publisher],
      )
    )
      return false;
    let allowed = false;
    await this.update();
    await this.local.daily((state) => {
      if (!state) throw new Error('Telemetry daily state is unavailable');
      const lowering = state.lowerings?.[publisher];
      const elapsed = lowering ? Date.now() - Date.parse(lowering.at) : -1;
      const today = new Date().toISOString().slice(0, 10);
      state.feedbackDays ??= {};
      if (
        lowering &&
        !lowering.feedbackSent &&
        elapsed >= 0 &&
        elapsed <= 10 * 60_000 &&
        state.feedbackDays[publisher] !== today
      ) {
        lowering.feedbackSent = true;
        state.feedbackDays[publisher] = today;
        allowed = true;
      }
      return state;
    });
    if (allowed) await this.send(publisher, payload, true);
    return allowed;
  }
  private async send(
    publisher: Publisher,
    payload: StationDailyPing | TelemetryFeedback,
    notice: boolean,
  ): Promise<void> {
    const config = this.options.configuration();
    const resolution = config.publishers[publisher];
    const endpoint = this.endpoint(publisher);
    const epoch = this.epochs[publisher];
    // A tier-lowered reason may follow a user's own "off"; Do Not Track
    // and a managed policy's `limits.telemetry: false` (#4521) forbid it too.
    // The last look before transport, for a daily count: a choice that began
    // since the day was reserved has not committed, so its receipts are not
    // consent yet. This holds the sends that rest on the receipts and tier a
    // Home choice changes (the daily count, and Full product usage in the
    // service). Feedback and plugin telemetry do not rest on those receipts;
    // each is governed by its own consent, so the journal does not gate them.
    const unfinishedChoice =
      !('action' in payload) && this.local.pendingConsent();
    let reason: TelemetryOutboxEntry['reason'] =
      resolution.tier === 'off' &&
      (!('action' in payload) || telemetrySendingForbidden(resolution))
        ? resolution.reason === 'DNT'
          ? 'DNT'
          : 'off'
        : !endpoint
          ? 'unconfigured'
          : !notice || unfinishedChoice
            ? 'notice'
            : 'transport';
    let outcome: TelemetryOutboxEntry['outcome'] = 'dropped';
    if (reason === 'transport' && !this.stopped) {
      const controller = new AbortController();
      this.requests.set(controller, publisher);
      const timeout = setTimeout(() => controller.abort(), 1000);
      try {
        if (epoch !== this.epochs[publisher] || controller.signal.aborted)
          throw new Error('Telemetry configuration changed');
        // A Full source credential could identify an installation across Lite days.
        const response = await abortableTelemetryOperation(
          this.options.fetch(endpoint!, {
            method: 'POST',
            redirect: 'error',
            signal: controller.signal,
            headers: {
              'content-type': 'application/json',
            },
            body: JSON.stringify(
              'action' in payload ? parseTelemetryFeedback(payload) : payload,
            ),
          }),
          controller.signal,
        );
        if (response.ok) {
          outcome = 'sent';
          reason = 'acknowledged';
        }
        await abortableTelemetryOperation(
          Promise.resolve(response.body?.cancel()),
          controller.signal,
        );
      } catch {
        /* Transport failures are recorded without endpoint or error text. */
      } finally {
        clearTimeout(timeout);
        this.requests.delete(controller);
      }
    }
    await this.local.record({
      publisher,
      tier: 'lite',
      recordedAt: new Date().toISOString(),
      outcome,
      reason,
      payload,
    });
  }
}
