import {
  connectionFailureKind,
  type ModelRouteFailure,
} from '@kontourai/station-contracts/connection-recovery';
import type { EngineId } from '@kontourai/station-contracts/provider';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { usageCredentialAccountKey } from '../../providers/app-home/app-home-profiles.js';
import { PROVIDER_PROVEN_FINISH_REASONS } from '../../providers/finish-reason-authority.js';
import { createLogger } from '../../utils/logger.js';
import { JsonFileStore } from '../infra/json-store.js';
import type { EventBus, ServerEvent } from '../orchestration/event-bus.js';

const logger = createLogger({ name: 'runtime-auth-health' });

const DEFAULT_AUTH_FAILURE_TTL_MS = 60_000;
const MAX_AUTH_FAILURE_TTL_MS = 15 * 60 * 1000;
/** Provider names are external event data; retain a fixed, bounded key set. */
const MAX_AUTH_FAILURE_PROVIDERS = 64;

export interface RuntimeAuthenticationFailure {
  observedAt: string;
  expiresAt: string;
  /**
   * The person signed in through Station after the refusal. Work is admitted
   * again; the refusal itself stands until a message was answered.
   */
  signedInAgainAt?: string;
}

/** One account of an engine; `null` is the engine's own default account. */
type AccountKey = EngineId;
const accountKey = (
  provider: EngineId,
  accountRef: string | null | undefined,
): AccountKey =>
  accountRef
    ? `${provider}#${usageCredentialAccountKey(provider, accountRef)}`
    : provider;

interface RuntimeAuthenticationFailureEntry {
  failure: RuntimeAuthenticationFailure;
  freshUntilMonotonicMs: number;
}

interface RuntimeAuthHealthDocument {
  /** When a refused sign-in last worked again, by account. */
  workingSince?: Record<string, string>;
  routes?: Array<ModelRouteFailure & { connectionId: string }>;
  providers: Record<string, { observedAt: string; signedInAgainAt?: string }>;
}

interface RuntimeAuthHealthMonitorOptions {
  /** Base failure window. Kept as ttlMs for the existing local test seam. */
  ttlMs?: number;
  maxTtlMs?: number;
  now?: () => Date;
  monotonicNow?: () => number;
  maxProviders?: number;
  /**
   * Last observed auth failure per engine. Survives process restart and the
   * in-memory recheck window; only a proven successful turn clears it.
   */
  persistPath?: string;
  /** Provider-qualified model used by this session on its saved connection. */
  routeOf?: (
    threadId: string,
    eventId: string,
  ) => { connectionId: string; model: string } | undefined;
  /** The account key a chat recorded when it started (`usageAccountKey`). */
  accountKeyOf?: (threadId: string) => string | undefined;
  /**
   * When the engine's own login was last written. A login written after the
   * refusal is a sign-in made outside Station, so nobody has to tell it.
   */
  loginChangedAt?: (engine: EngineId) => Promise<Date | undefined>;
}

/** How often, at most, a refused engine's own login is looked at. */
const OUTSIDE_SIGN_IN_LOOK_MS = 10_000;
/** An engine may rewrite its login as it is refused; a person takes longer. */
const REFUSAL_REWRITE_MS = 5_000;

class RuntimeAuthHealthTimingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeAuthHealthTimingError';
  }
}

class RuntimeAuthHealthCapacityError extends Error {
  constructor() {
    super('Runtime authentication health provider capacity is exhausted.');
    this.name = 'RuntimeAuthHealthCapacityError';
  }
}

class RuntimeAuthHealthEventDiagnostic extends Error {
  constructor() {
    super('Runtime authentication health event is invalid.');
    this.name = 'RuntimeAuthHealthEventDiagnostic';
  }
}

function invalidTimingConfiguration(): RuntimeAuthHealthTimingError {
  return new RuntimeAuthHealthTimingError(
    'Runtime authentication health timing configuration is invalid.',
  );
}

function requirePositiveDuration(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw invalidTimingConfiguration();
  }
  return value;
}

function requireProviderCapacity(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_AUTH_FAILURE_PROVIDERS
  ) {
    throw invalidTimingConfiguration();
  }
  return value;
}

const CANONICAL_UTC_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?Z$/;
const MAX_PROVIDER_ID_LENGTH = 256;
const MAX_RUNTIME_EVENT_ID_LENGTH = 512;
const MAX_RUNTIME_MESSAGE_LENGTH = 4_096;
const MAX_RUNTIME_CODE_LENGTH = 256;
// archive#3587 (renamed from SUCCESSFUL_FINISH_REASONS, which conflated two
// questions under one name): this set answers ONLY "is this `finishReason` a
// recognized, well-formed vocabulary member" — never "does this prove the
// provider authenticated" or "should this clear a recorded failure". Those
// are `PROVIDER_PROVEN_FINISH_REASONS` / `clearsRuntimeAuthHealth`'s
// question, immediately below, and they read this same value through a
// DIFFERENT, narrower set — membership here grants no clear authority.
//
// This is now the FULL canonical vocabulary
// (`packages/contracts/src/runtime-events.ts`'s `finishReason` union: `'stop'
// | 'tool-calls' | 'max-tokens' | 'cancelled' | 'other'`), not a subset of
// it. Before this change, `'other'` was excluded — not because it is
// malformed (it is a first-class vocabulary member: the honest answer
// whenever a provider reports a terminal station has no specific member
// for), but because the set's own name made "well-formed" and "successful"
// look like the same question. Excluding it here meant `monitoredRuntimeEventFrom`
// diagnosed a WELL-FORMED `turn.completed` as malformed and `onServerEvent`
// threw before ever reaching the `clear()` decision — a well-formed event
// used to trip a diagnostic that exists to catch genuinely invalid input.
//
// archive#3545 (found during archive#3509's review, narrowed by archive#3545, closed here)
// traced the dominant population of this gap through
// `AiSdkLLMProvider.createStream` never setting a `finishReason` at all,
// which `normalizeFinishReason` collapsed to `'other'` — so EVERY successful
// Bedrock turn hit this exclusion. archive#3545 fixed the producer; the residual
// this set used to still reject is every terminal that legitimately reports
// `'other'`: content-filtered generations, ai-sdk `'unknown'` reasons, a
// mid-stream ai-sdk failure translated through `mapAiSdkFinishReason`'s
// default arm (archive#3586), and ACP `refusal`/`max_turn_requests`. Adding
// `'other'` here stops the false "malformed" diagnostic for all of them —
// it does NOT grant any of them clear authority; see
// `PROVIDER_PROVEN_FINISH_REASONS` for that question, still answered "no".
const WELL_FORMED_FINISH_REASONS = new Set([
  'stop',
  'tool-calls',
  'max-tokens',
  'cancelled',
  'other',
]);

// archive#3509 fix round MEDIUM 2: the clear-authority question above is
// deliberately an ALLOWLIST, not `WELL_FORMED_FINISH_REASONS` minus
// `'cancelled'`/`'other'` — the full record of that decision (and of
// archive#3545/#3587's history behind it) now lives with the set itself in
// `providers/finish-reason-authority.ts`, because archive#3485 gave the
// identical clear-authority question a second consumer (session-scoped
// `runtime.error` supersession in the event store). One set, one decision
// point: adding a member there grants both authorities, explicitly.

/**
 * archive#3509 fix round FIX 2: extracted so the fail-closed rejection path
 * is executed by a real unit test today, not just proven by code reading.
 * The five currently-reachable `finishReason` values (`stop`/`tool-calls`/
 * `max-tokens`/`cancelled`/`other`) cannot exercise this predicate's
 * REJECTION of an unrecognized value — `monitoredRuntimeEventFrom`'s
 * malformed check already refuses anything outside
 * `WELL_FORMED_FINISH_REASONS` before a `turn.completed` ever reaches
 * `onServerEvent` — so this is proven directly, mirroring
 * `resolveTurnCompletionOutcome` in `turn-completion-notifications.ts`
 * ("Exported for unit coverage without standing up an EventBus"). archive#3587
 * closed the disclosure this docblock used to carry: `'other'` is now a real,
 * currently-reachable fifth vocabulary member that DOES reach this call
 * inside `onServerEvent` (a well-formed `turn.completed` with
 * `finishReason: 'other'` no longer trips the malformed diagnostic), and
 * `runtime-auth-health-monitor.test.ts` exercises that exact end-to-end
 * coupling: `'other'` reaches `onServerEvent` without throwing and without
 * clearing a recorded failure.
 */
export function clearsRuntimeAuthHealth(
  finishReason: string | undefined,
): boolean {
  return (
    finishReason !== undefined &&
    PROVIDER_PROVEN_FINISH_REASONS.has(finishReason)
  );
}

interface CanonicalRuntimeEventBase {
  eventId: string;
  provider: EngineId;
  threadId: string;
  createdAt: string;
}

interface AuthenticationRuntimeError extends CanonicalRuntimeEventBase {
  method: 'runtime.error';
  severity: 'error';
  kind?: string;
  details?: Record<string, unknown>;
  message: string;
  code?: string;
}

// archive#3587: renamed from `SuccessfulTerminalRuntimeEvent` — `'cancelled'`
// and now `'other'` are well-formed members whose completion is not
// evidence of success (see `PROVIDER_PROVEN_FINISH_REASONS`), so "Successful"
// was never an accurate name for the whole union this type carries.
interface TerminalRuntimeEvent extends CanonicalRuntimeEventBase {
  method: 'turn.completed';
  turnId: string;
  finishReason: 'stop' | 'tool-calls' | 'max-tokens' | 'cancelled' | 'other';
}

type MonitoredRuntimeEvent = AuthenticationRuntimeError | TerminalRuntimeEvent;

export function isRuntimeAuthenticationFailure(error: {
  message: string;
  code?: string;
  kind?: string;
  details?: Record<string, unknown>;
}): boolean {
  return connectionFailureKind(error) === 'authentication';
}

function monitoredRuntimeEventFrom(serverEvent: ServerEvent): {
  event: MonitoredRuntimeEvent | null;
  malformedRelevant: boolean;
} {
  if (serverEvent.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) {
    return { event: null, malformedRelevant: false };
  }
  const candidate = serverEvent.data?.event;
  if (!isPlainRecord(candidate)) {
    return { event: null, malformedRelevant: false };
  }
  if (
    candidate.method !== 'runtime.error' &&
    candidate.method !== 'turn.completed'
  ) {
    return { event: null, malformedRelevant: false };
  }
  const base = canonicalRuntimeEventBaseFrom(candidate);
  if (!base) return { event: null, malformedRelevant: true };

  if (candidate.method === 'runtime.error') {
    if (
      candidate.severity !== 'error' ||
      !isCanonicalBoundedText(candidate.message, MAX_RUNTIME_MESSAGE_LENGTH) ||
      (candidate.code !== undefined &&
        !isCanonicalBoundedText(candidate.code, MAX_RUNTIME_CODE_LENGTH))
    ) {
      return { event: null, malformedRelevant: true };
    }
    return {
      event: {
        ...base,
        method: 'runtime.error',
        severity: 'error',
        message: candidate.message,
        ...(candidate.kind === 'auth' || candidate.kind === 'rate_limited'
          ? { kind: candidate.kind }
          : {}),
        ...(isPlainRecord(candidate.details) &&
        candidate.details.usageLimit === true
          ? { details: { usageLimit: true } }
          : {}),
        ...(candidate.code === undefined ? {} : { code: candidate.code }),
      },
      malformedRelevant: false,
    };
  }

  if (
    candidate.method !== 'turn.completed' ||
    !isCanonicalBoundedText(candidate.turnId, MAX_RUNTIME_EVENT_ID_LENGTH) ||
    typeof candidate.finishReason !== 'string' ||
    !WELL_FORMED_FINISH_REASONS.has(candidate.finishReason)
  ) {
    return { event: null, malformedRelevant: true };
  }
  return {
    event: {
      ...base,
      method: 'turn.completed',
      turnId: candidate.turnId,
      finishReason:
        candidate.finishReason as TerminalRuntimeEvent['finishReason'],
    },
    malformedRelevant: false,
  };
}

function authenticationRuntimeErrorFrom(
  event: MonitoredRuntimeEvent,
): AuthenticationRuntimeError | null {
  if (event.method !== 'runtime.error') return null;
  if (!isRuntimeAuthenticationFailure(event)) return null;
  return event;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  try {
    const prototype = Object.getPrototypeOf(value);
    return (
      (prototype === Object.prototype || prototype === null) &&
      Object.values(Object.getOwnPropertyDescriptors(value)).every(
        (descriptor) =>
          descriptor.get === undefined && descriptor.set === undefined,
      )
    );
  } catch {
    return false;
  }
}

function isCanonicalBoundedText(
  value: unknown,
  maxLength: number,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value === value.trim()
  );
}

function isCanonicalUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = CANONICAL_UTC_TIMESTAMP.exec(value);
  if (!match) return false;
  const parsed = new Date(value);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().startsWith(`${match[1]}.`)
  );
}

function isCanonicalProviderId(value: unknown): value is EngineId {
  return (
    isCanonicalBoundedText(value, MAX_PROVIDER_ID_LENGTH) &&
    !hasControlCharacter(value)
  );
}

// Accept only a provider/model selector recorded by the session, never
// provider names or key-shaped fragments extracted from error prose.
function validModelSelector(value: unknown): value is string {
  return isCanonicalProviderId(value) && /^[\w.-]+\/[\w.:/+@-]+$/.test(value);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function canonicalRuntimeEventBaseFrom(
  value: unknown,
): CanonicalRuntimeEventBase | null {
  if (!isPlainRecord(value)) return null;
  if (
    !isCanonicalBoundedText(value.eventId, MAX_RUNTIME_EVENT_ID_LENGTH) ||
    !isCanonicalBoundedText(value.threadId, MAX_RUNTIME_EVENT_ID_LENGTH) ||
    !isCanonicalUtcTimestamp(value.createdAt) ||
    !isCanonicalProviderId(value.provider)
  ) {
    return null;
  }
  return {
    eventId: value.eventId,
    provider: value.provider,
    threadId: value.threadId,
    createdAt: value.createdAt,
  };
}

/**
 * Short-lived negative health cache fed only by real runtime outcomes.
 * Raw provider errors are deliberately never retained.
 */
export class RuntimeAuthHealthMonitor {
  private readonly failures = new Map<
    EngineId,
    RuntimeAuthenticationFailureEntry
  >();
  /**
   * Last observed auth failure per engine. Independent of the in-memory
   * recheck TTL: Ready stays false until a proven successful turn.
   */
  private readonly durableFailures = new Map<
    EngineId,
    RuntimeAuthenticationFailure
  >();
  private readonly routes = new Map<
    string,
    ModelRouteFailure & { connectionId: string }
  >();
  private readonly workingSince = new Map<AccountKey, string>();
  private readonly nextOutsideLook = new Map<AccountKey, number>();
  /** Persisted across an expired window; only proven recovery resets it. */
  private readonly failureStreaks = new Map<EngineId, number>();
  private readonly expiryTimers = new Map<
    EngineId,
    ReturnType<typeof setTimeout>
  >();
  private readonly unsubscribe: () => void;
  private readonly ttlMs: number;
  private readonly maxTtlMs: number;
  private readonly maxProviders: number;
  private readonly now: () => Date;
  private readonly monotonicNow: () => number;
  private readonly persistStore: JsonFileStore<RuntimeAuthHealthDocument> | null;
  private lastMonotonicNow: number | undefined;
  private disposed = false;

  constructor(
    private readonly eventBus: EventBus,
    private readonly options: RuntimeAuthHealthMonitorOptions = {},
  ) {
    this.ttlMs = requirePositiveDuration(
      options.ttlMs ?? DEFAULT_AUTH_FAILURE_TTL_MS,
    );
    this.maxTtlMs = requirePositiveDuration(
      options.maxTtlMs ?? MAX_AUTH_FAILURE_TTL_MS,
    );
    if (this.maxTtlMs < this.ttlMs) throw invalidTimingConfiguration();
    this.maxProviders = requireProviderCapacity(
      options.maxProviders ?? MAX_AUTH_FAILURE_PROVIDERS,
    );
    this.now = options.now ?? (() => new Date());
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.persistStore = options.persistPath
      ? new JsonFileStore<RuntimeAuthHealthDocument>(
          options.persistPath,
          { providers: {} },
          {
            onCorruption: 'default-value',
            durableAtomicWrite: true,
            atomicWriteDurability: 'tear-safe',
            maxReadBytes: 128 * 1024,
          },
        )
      : null;
    this.loadDurableFailures();
    this.unsubscribe = eventBus.subscribe((event) => this.onServerEvent(event));
  }

  getFailure(
    engine: EngineId,
    accountRef?: string | null,
  ): RuntimeAuthenticationFailure | null {
    const provider = accountKey(engine, accountRef);
    const entry = this.failures.get(provider);
    if (entry) {
      if (this.readMonotonicNow() >= entry.freshUntilMonotonicMs) {
        this.expire(provider, entry, false);
      } else {
        return { ...entry.failure };
      }
    }
    const durable = this.durableFailures.get(provider);
    return durable ? { ...durable } : null;
  }

  /** Whether anything is known about the sign-in of any account of this engine. */
  knows(engine: EngineId): boolean {
    return [
      ...this.failures.keys(),
      ...this.durableFailures.keys(),
      ...this.workingSince.keys(),
    ].some((key) => key === engine || key.startsWith(`${engine}#`));
  }

  /**
   * When the sign-in was last made good after a refusal: signed in through
   * Station, or a message answered. A refusal before that is over.
   */
  signInWorkingSince(
    engine: EngineId,
    accountRef?: string | null,
  ): string | undefined {
    const account = accountKey(engine, accountRef);
    const since = this.workingSince.get(account);
    if (!since) this.lookForOutsideSignIn(account);
    return since;
  }

  /**
   * Whoever shows a refusal asks here, so the look happens only while somebody
   * sees it. The answer arrives with the health event.
   */
  private lookForOutsideSignIn(engine: AccountKey): void {
    const { loginChangedAt } = this.options;
    // A saved account is signed in through Station only.
    if (!loginChangedAt || engine.includes('#')) return;
    const refused = this.getFailure(engine);
    if (!refused || refused.signedInAgainAt) return;
    const now = this.readMonotonicNow();
    if (now < (this.nextOutsideLook.get(engine) ?? 0)) return;
    this.nextOutsideLook.set(engine, now + OUTSIDE_SIGN_IN_LOOK_MS);
    void loginChangedAt(engine).then(
      (at) => {
        const open = this.disposed ? null : this.getFailure(engine);
        if (
          at &&
          open &&
          !open.signedInAgainAt &&
          at.getTime() > Date.parse(open.observedAt) + REFUSAL_REWRITE_MS
        )
          this.noteSignedInAgain(engine);
      },
      (error) =>
        logger.warn('Could not look for a new sign-in', { engine, error }),
    );
  }

  /**
   * A sign-in Station ran ended well. The engine's status can't prove it (it
   * said "signed in" through the refusal too), so only an answered message
   * clears the refusal; until then a new one starts it over.
   */
  noteSignedInAgain(engine: EngineId, accountRef?: string | null): void {
    const provider = accountKey(engine, accountRef);
    const known = this.getFailure(engine, accountRef);
    if (!known) return;
    const failure = {
      ...known,
      signedInAgainAt: this.readWallClockNow().toISOString(),
    };
    this.failureStreaks.delete(provider);
    this.workingSince.set(provider, failure.signedInAgainAt);
    const entry = this.failures.get(provider);
    if (entry) this.failures.set(provider, { ...entry, failure });
    if (this.persistStore) {
      this.durableFailures.set(provider, failure);
      this.persistDurableFailures();
    }
    this.eventBus.emit(SERVER_EVENTS.RUNTIME_HEALTH_CHANGED, {
      provider: engine,
      status: 'recheck_due',
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    for (const timer of this.expiryTimers.values()) clearTimeout(timer);
    this.expiryTimers.clear();
    this.failures.clear();
    this.durableFailures.clear();
    this.routes.clear();
    this.failureStreaks.clear();
  }

  routeFailures(connectionId: string): ModelRouteFailure[] {
    return [...this.routes.values()]
      .filter((route) => route.connectionId === connectionId)
      .map(({ model, reason }) => ({ model, reason }));
  }

  private observeRoute(event: MonitoredRuntimeEvent): void {
    const kind =
      event.method === 'runtime.error'
        ? connectionFailureKind(event)
        : undefined;
    if (
      event.method === 'turn.completed' &&
      !clearsRuntimeAuthHealth(event.finishReason)
    )
      return;
    if (kind === 'unknown' || kind === 'capacity' || kind === 'transport')
      return;
    if (!kind && this.routes.size === 0) return;
    const route = this.options.routeOf?.(event.threadId, event.eventId);
    if (
      !route ||
      !isCanonicalProviderId(route.connectionId) ||
      !validModelSelector(route.model)
    )
      return;
    const { connectionId, model } = route;
    const key = JSON.stringify([connectionId, model]);
    if (kind) {
      this.routes.delete(key);
      if (this.routes.size >= this.maxProviders)
        this.routes.delete(this.routes.keys().next().value!);
      this.routes.set(key, {
        connectionId,
        model,
        reason: kind === 'authentication' ? 'authentication' : 'limit',
      });
    } else if (!this.routes.delete(key)) return;
    this.persistDurableFailures();
    this.eventBus.emit(SERVER_EVENTS.RUNTIME_HEALTH_CHANGED, {
      provider: event.provider,
      status: 'recheck_due',
    });
  }

  private onServerEvent(serverEvent: ServerEvent): void {
    const { event, malformedRelevant } = monitoredRuntimeEventFrom(serverEvent);
    if (malformedRelevant) throw new RuntimeAuthHealthEventDiagnostic();
    if (!event) return;
    // Neither ACP nor OpenCode has a single Station-managed account. Even
    // an explicit provider 401 only describes the model used on this connection.
    if (event.provider === 'opencode' || event.provider === 'acp') {
      this.observeRoute(event);
      return;
    }

    if (event.method === 'turn.completed') {
      // archive#3509 fix round FIX 3 (archive#3587: now also covers
      // `'other'`): `WELL_FORMED_FINISH_REASONS` answers "is this malformed"
      // and `clearsRuntimeAuthHealth`/`PROVIDER_PROVEN_FINISH_REASONS`
      // answers a DIFFERENT question, "does it prove the provider
      // authenticated" — 'cancelled' and 'other' are both well-formed
      // without answering the second question the same way. A user
      // cancelling a turn is not evidence the provider authenticated; it
      // says nothing about credential state at all. An `'other'` terminal —
      // content-filtered, an ai-sdk `'unknown'` reason, a mid-stream failure
      // translated through `mapAiSdkFinishReason` (archive#3586) — is
      // exactly as uninformative: "the provider reported something we do not
      // specifically recognize" is not evidence of a successful
      // authenticated exchange either. Clearing on either anyway would let a
      // cancellation or an unclassified terminal on ANY thread erase a
      // DIFFERENT thread's recorded auth failure (this record is
      // provider-scoped, not thread-scoped), reset the backoff streak, and
      // flip the Connections UI health badge to healthy while credentials
      // are still broken. Only a genuine content-producing completion clears
      // the record — `clearsRuntimeAuthHealth`, an allowlist (fix round
      // MEDIUM 2) so a future member of `WELL_FORMED_FINISH_REASONS` does not
      // silently inherit clear authority. A cancelled or `'other'` turn is
      // accepted as well-formed but is otherwise a no-op here: no throw, no
      // clear, no streak reset — archive#3587's fix is precisely that this
      // branch is now REACHED for `'other'` instead of `onServerEvent`
      // throwing before it ever got here.
      if (clearsRuntimeAuthHealth(event.finishReason)) {
        this.clear(this.accountOf(event), { notify: true, resetStreak: true });
      }
      return;
    }
    const refused = authenticationRuntimeErrorFrom(event);
    if (!refused) return;
    const failure = { provider: this.accountOf(event) };

    if (
      !this.failureStreaks.has(failure.provider) &&
      this.failureStreaks.size >= this.maxProviders
    ) {
      // EventBus contains listener failures: this is observable server-side but
      // a malformed/excess external event cannot terminate the runtime.
      throw new RuntimeAuthHealthCapacityError();
    }

    const streak = (this.failureStreaks.get(failure.provider) ?? 0) + 1;
    const ttlMs = this.failureTtlFor(streak);
    const observedAt = this.readWallClockNow();
    const observedMonotonicMs = this.readMonotonicNow();
    const freshUntilMonotonicMs = observedMonotonicMs + ttlMs;
    if (!Number.isFinite(freshUntilMonotonicMs)) {
      throw invalidTimingConfiguration();
    }
    const entry: RuntimeAuthenticationFailureEntry = {
      failure: {
        observedAt: observedAt.toISOString(),
        expiresAt: new Date(observedAt.getTime() + ttlMs).toISOString(),
      },
      freshUntilMonotonicMs,
    };
    this.workingSince.delete(failure.provider);
    this.failureStreaks.set(failure.provider, streak);
    this.failures.set(failure.provider, entry);
    if (this.persistStore) {
      this.durableFailures.set(failure.provider, { ...entry.failure });
      this.persistDurableFailures();
    }
    this.scheduleExpiry(failure.provider, entry, observedMonotonicMs);
    this.eventBus.emit(SERVER_EVENTS.RUNTIME_HEALTH_CHANGED, {
      provider: event.provider,
      status: 'authentication_failed',
    });
  }

  /** The same as {@link signInWorkingSince} for the account a chat runs on. */
  chatSignInWorkingSince(chat: {
    provider: EngineId;
    threadId: string;
  }): string | undefined {
    const account = this.accountOf(chat);
    const since = this.workingSince.get(account);
    if (!since) this.lookForOutsideSignIn(account);
    return since;
  }

  private accountOf({
    provider,
    threadId,
  }: {
    provider: EngineId;
    threadId: string;
  }): AccountKey {
    const key = this.options.accountKeyOf?.(threadId);
    return !key || key === usageCredentialAccountKey(provider, null)
      ? provider
      : `${provider}#${key}`;
  }

  private failureTtlFor(streak: number): number {
    const exponent = Math.min(streak - 1, 52);
    return Math.min(this.maxTtlMs, this.ttlMs * 2 ** exponent);
  }

  private readWallClockNow(): Date {
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw invalidTimingConfiguration();
    }
    return now;
  }

  private readMonotonicNow(): number {
    const now = this.monotonicNow();
    if (!Number.isFinite(now) || now < 0) throw invalidTimingConfiguration();
    if (this.lastMonotonicNow !== undefined && now < this.lastMonotonicNow) {
      throw new RuntimeAuthHealthTimingError(
        'Runtime authentication health monotonic clock moved backwards.',
      );
    }
    this.lastMonotonicNow = now;
    return now;
  }

  private scheduleExpiry(
    provider: EngineId,
    entry: RuntimeAuthenticationFailureEntry,
    observedMonotonicMs = this.readMonotonicNow(),
  ): void {
    const existing = this.expiryTimers.get(provider);
    if (existing) clearTimeout(existing);
    const remainingMs = entry.freshUntilMonotonicMs - observedMonotonicMs;
    if (remainingMs <= 0) {
      this.expire(provider, entry, true);
      return;
    }
    const timer = setTimeout(() => {
      if (this.expiryTimers.get(provider) === timer) {
        this.expiryTimers.delete(provider);
      }
      if (this.failures.get(provider) !== entry) return;
      const now = this.readMonotonicNow();
      if (now < entry.freshUntilMonotonicMs) {
        this.scheduleExpiry(provider, entry, now);
        return;
      }
      this.expire(provider, entry, true);
    }, remainingMs);
    timer.unref?.();
    this.expiryTimers.set(provider, timer);
  }

  private expire(
    provider: EngineId,
    entry: RuntimeAuthenticationFailureEntry,
    notify: boolean,
  ): void {
    if (this.failures.get(provider) !== entry) return;
    this.failures.delete(provider);
    const timer = this.expiryTimers.get(provider);
    if (timer) clearTimeout(timer);
    this.expiryTimers.delete(provider);
    if (!notify) return;
    this.eventBus.emit(SERVER_EVENTS.RUNTIME_HEALTH_CHANGED, {
      provider: provider.split('#')[0]!,
      status: 'recheck_due',
    });
  }

  private clear(
    provider: EngineId,
    options: { notify: boolean; resetStreak: boolean },
  ): void {
    const timer = this.expiryTimers.get(provider);
    if (timer) clearTimeout(timer);
    this.expiryTimers.delete(provider);
    const didClearLive = this.failures.delete(provider);
    const didClearDurable = this.persistStore
      ? this.durableFailures.delete(provider)
      : false;
    if (didClearLive || didClearDurable)
      this.workingSince.set(provider, this.readWallClockNow().toISOString());
    if (didClearDurable) this.persistDurableFailures();
    if (options.resetStreak) this.failureStreaks.delete(provider);
    if ((!didClearLive && !didClearDurable) || !options.notify) return;
    this.eventBus.emit(SERVER_EVENTS.RUNTIME_HEALTH_CHANGED, {
      provider: provider.split('#')[0]!,
      status: 'healthy',
    });
  }

  private loadDurableFailures(): void {
    if (!this.persistStore) return;
    let document: RuntimeAuthHealthDocument;
    try {
      document = this.persistStore.read();
    } catch (error) {
      logger.warn('Failed to read persisted runtime auth health', { error });
      return;
    }
    if (Array.isArray(document.routes)) {
      for (const route of document.routes) {
        if (this.routes.size >= this.maxProviders) break;
        if (
          !isPlainRecord(route) ||
          !isCanonicalProviderId(route.connectionId) ||
          !validModelSelector(route.model) ||
          (route.reason !== 'authentication' && route.reason !== 'limit')
        )
          continue;
        const { connectionId, model, reason } = route;
        this.routes.set(JSON.stringify([connectionId, model]), {
          connectionId,
          model,
          reason,
        });
      }
    }
    // Old OpenCode records contain no evidence of which connection or
    // provider failed. Don't revive them as engine-wide sign-in failures.
    if (isPlainRecord(document.workingSince))
      for (const [account, since] of Object.entries(document.workingSince))
        if (
          this.workingSince.size < this.maxProviders &&
          account.split('#')[0] !== 'opencode' &&
          isCanonicalProviderId(account) &&
          isCanonicalUtcTimestamp(since)
        )
          this.workingSince.set(account, since);
    const providers = document.providers;
    if (!providers || typeof providers !== 'object' || Array.isArray(providers))
      return;
    for (const [provider, value] of Object.entries(providers)) {
      if (
        this.durableFailures.size >= this.maxProviders ||
        provider.split('#')[0] === 'opencode' ||
        !isCanonicalProviderId(provider) ||
        !isPlainRecord(value) ||
        !isCanonicalUtcTimestamp(value.observedAt)
      ) {
        continue;
      }
      this.durableFailures.set(provider, {
        observedAt: value.observedAt,
        expiresAt: value.observedAt,
        ...(isCanonicalUtcTimestamp(value.signedInAgainAt)
          ? { signedInAgainAt: value.signedInAgainAt }
          : {}),
      });
    }
  }

  private persistDurableFailures(): void {
    if (!this.persistStore) return;
    const providers: RuntimeAuthHealthDocument['providers'] = {};
    for (const [provider, failure] of this.durableFailures) {
      providers[provider] = {
        observedAt: failure.observedAt,
        ...(failure.signedInAgainAt
          ? { signedInAgainAt: failure.signedInAgainAt }
          : {}),
      };
    }
    try {
      this.persistStore.write({
        providers,
        ...(this.routes.size ? { routes: [...this.routes.values()] } : {}),
        ...(this.workingSince.size > 0
          ? { workingSince: Object.fromEntries(this.workingSince) }
          : {}),
      });
    } catch (error) {
      logger.warn('Failed to persist runtime auth health', { error });
    }
  }
}
