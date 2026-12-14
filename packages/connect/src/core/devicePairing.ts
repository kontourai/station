import {
  DEVICE_PAIRING_PROTOCOL_VERSION,
  type DeviceAccountBindingCandidate,
  type DevicePairingOffer,
  MATCH_NUMBER_PATTERN,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { encodeBase64Url } from '@kontourai/station-shared/base64url';
import { STATION_NATIVE_SHELL_ORIGINS } from '@kontourai/station-shared/native-shell-origin';
import {
  CLIENT_INSTANCE_ID_PATTERN,
  type PairingStorage,
} from './pairingClient';
import {
  heldPendingPairingExchange,
  settlePendingPairingExchange,
} from './pendingPairingExchangeJournal';

export {
  type NativePairingExchangeTransport,
  pairingClientInstanceIdForOrigin,
  setNativePairingExchangeTransport,
} from './pairingClient';
export {
  exchangeDevicePairing,
  isTransportFailure,
  requestCurrentStationAccess,
  requestDevicePairing,
} from './pairingRequests';

const PAYLOAD_PREFIX = 'station-pairing:v1:';
const CANONICAL_SCANNED_PAIRING_OFFER_FIELDS = new Set([
  'kind',
  'protocolVersion',
  'environmentId',
  'offerId',
  'challenge',
  'endpoint',
  'scope',
  'expiresAt',
]);
const PENDING_EXCHANGE_STORAGE_PREFIX = 'station-pairing-pending-exchange:v1:';

/**
 * station#4512 review (M2) — a same-tab re-arm signal for
 * `usePendingPairingApproval`.
 *
 * The browser's own `storage` event exists for exactly this shape of
 * problem, but it fires ONLY in other tabs/windows, never in the tab that
 * called `setItem`/`removeItem` — and the pairing flow that writes a pending
 * record (`DevicePairingPanel.tsx`) and the header chip that reads it
 * (`HeaderActions.tsx`) are mounted in the SAME tab. Without a same-tab
 * signal, a hook that decides once (on mount / endpoint change) whether
 * anything is pending would never notice a request started later in the
 * same session. `savePendingExchange`/`clearPendingExchange` dispatch this;
 * a listener re-reads the store fresh rather than trusting the event's own
 * payload (there is none) — it is a "something changed, look again" nudge,
 * not a delivery mechanism.
 */
export const PENDING_EXCHANGE_CHANGE_EVENT =
  'station-connect:pending-exchange-change';

// The CLI also imports this module without DOM types. Browser writers signal
// observers in this tab when a pending record changes.
interface DomEventGlobal {
  dispatchEvent?: (event: unknown) => void;
  Event?: new (type: string) => unknown;
}

function notifyPendingExchangeChanged(): void {
  const domGlobal = globalThis as unknown as DomEventGlobal;
  if (typeof domGlobal.dispatchEvent !== 'function' || !domGlobal.Event) {
    return;
  }
  try {
    domGlobal.dispatchEvent(new domGlobal.Event(PENDING_EXCHANGE_CHANGE_EVENT));
  } catch {
    // No DOM `Event` constructor (SSR, a bare Node test) — the caller simply
    // gets no same-tab re-arm signal; nothing here depends on this succeeding.
  }
}

export interface ScannedPairingOffer {
  kind?: 'device' | 'delegation';
  protocolVersion: typeof DEVICE_PAIRING_PROTOCOL_VERSION;
  environmentId: string;
  offerId: string;
  challenge: string;
  endpoint: string;
  /** Space-delimited {@link PairingScope} string (station#1098). */
  scope: string;
  expiresAt: number;
}

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  return new TextDecoder().decode(
    Uint8Array.from(binary, (character) => character.charCodeAt(0)),
  );
}

export function encodeDevicePairingPayload(
  offer: DevicePairingOffer | ScannedPairingOffer,
): string {
  const payload: ScannedPairingOffer = {
    ...(offer.kind === 'delegation' ? { kind: offer.kind } : {}),
    protocolVersion: offer.protocolVersion,
    environmentId: offer.environmentId,
    offerId: offer.offerId,
    challenge: offer.challenge,
    endpoint: offer.endpoint,
    scope: offer.scope,
    expiresAt: offer.expiresAt,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return `${PAYLOAD_PREFIX}${encodeBase64Url(bytes)}`;
}

export function decodeDevicePairingPayload(
  value: string,
  options: {
    requireCanonicalOfferFields?: boolean;
    /** The time to judge expiry against; defaults to now. */
    now?: number;
  } = {},
): ScannedPairingOffer | null {
  if (!value.startsWith(PAYLOAD_PREFIX)) return null;
  try {
    const payload = JSON.parse(
      decodeBase64Url(value.slice(PAYLOAD_PREFIX.length)),
    ) as Partial<ScannedPairingOffer>;
    if (
      options.requireCanonicalOfferFields &&
      Object.keys(payload).some(
        (key) => !CANONICAL_SCANNED_PAIRING_OFFER_FIELDS.has(key),
      )
    ) {
      return null;
    }
    if (
      (payload.kind !== undefined &&
        payload.kind !== 'device' &&
        payload.kind !== 'delegation') ||
      payload.protocolVersion !== DEVICE_PAIRING_PROTOCOL_VERSION ||
      typeof payload.scope !== 'string' ||
      parsePairingScope(payload.scope) === null ||
      typeof payload.environmentId !== 'string' ||
      typeof payload.offerId !== 'string' ||
      typeof payload.challenge !== 'string' ||
      typeof payload.endpoint !== 'string' ||
      typeof payload.expiresAt !== 'number' ||
      payload.expiresAt <= (options.now ?? Date.now())
    ) {
      return null;
    }
    const endpoint = new URL(payload.endpoint);
    const loopback =
      endpoint.hostname === 'localhost' ||
      endpoint.hostname === '127.0.0.1' ||
      endpoint.hostname === '[::1]';
    if (
      endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && loopback)
    ) {
      return null;
    }
    return payload as ScannedPairingOffer;
  } catch {
    return null;
  }
}

/**
 * The origin of the page this code runs in, or undefined outside a browser
 * page. Read through `globalThis` because this module also type-checks under
 * a Node `lib`, where `window` is not a name.
 */
export function pageOrigin(): string | undefined {
  const origin = (globalThis as { location?: { origin?: unknown } }).location
    ?.origin;
  return typeof origin === 'string' ? origin : undefined;
}

export {
  describeAccessRequestFailure,
  describePairingRequestFailure,
  stationAddressForDisplay,
} from './pairingFailureCopy';

/**
 * A Station takes an access request only from a page on its own address, or
 * from the packaged app. A browser page anywhere else is refused, and the
 * device says so before it sends anything rather than after.
 */
export function accessRequestNeedsOwnAddress(
  endpoint: string,
  packagedApp = false,
): boolean {
  const page = pageOrigin();
  if (packagedApp || page === undefined) return false;
  try {
    const target = new URL(endpoint).origin;
    return (
      target !== page &&
      !(STATION_NATIVE_SHELL_ORIGINS as readonly string[]).includes(page)
    );
  } catch {
    return false;
  }
}

/**
 * A Station's operator CLI command, as its access request reported it, when
 * it is one Station publishes: `station`, or the published package through
 * `npx`. Anything else is dropped, so a Station cannot put arbitrary text in
 * a command this device asks a person to run.
 */
export function knownOperatorCli(value: unknown): string | undefined {
  return typeof value === 'string' &&
    /^(?:station|npx @kontourai\/station-cli@(?:latest|nightly))$/.test(value)
    ? value
    : undefined;
}

/**
 * station#1711 — the pending exchange used to be component-local `useState`,
 * discarded on every unmount (closing the panel, navigating away, the app
 * being killed, or an OS-terminated webview). Approval is asynchronous and
 * human-paced, so any of those left `offerId`/`proof`/`requestId`
 * unrecoverable while the host request sat `confirmed` with nothing left to
 * exchange it. Persisting it here — origin-and-kind-scoped, see
 * {@link pendingExchangeStorageKey} — and restoring it on mount lets the poll
 * resume instead of stranding an already-approved request.
 *
 * This is a bearer-equivalent secret at rest (the `proof`), so it is bounded
 * deliberately narrowly:
 * - keyed by endpoint origin plus `requestKind`, never a broader scope — see
 *   {@link pendingExchangeStorageKey} for why the kind is part of the key,
 *   not just a field on the stored record;
 * - never stored longer than the offer's own `expiresAt` — an expired record
 *   reads back as absent and is deleted on read, so a lapsed proof cannot
 *   silently resume;
 * - the caller (`DevicePairingPanel`) deletes it on every terminal outcome —
 *   success, denial, expiry, and the fatal branch — so a spent proof never
 *   lingers either;
 * - restoring it does not, and cannot, bypass `expectedEnvironmentId`
 *   verification: that check lives entirely in the exchange loop that already
 *   runs the same way whether `pending` came from a fresh request or from
 *   this restore.
 */
export interface PendingPairingExchange {
  endpoint: string;
  /** The number issued for this request, absent on an older saved record. */
  matchNumber?: string;
  offerId: string;
  proof: string;
  requestId: string;
  expiresAt: number;
  expectedEnvironmentId?: string;
  browserSession: boolean;
  requestKind: 'code' | 'direct';
  /**
   * The name the Station accepted the request under, which the approver sees.
   * It differs from the name this device asked for when that was taken.
   * Absent from a record an earlier build saved or a Station that predates it.
   */
  deviceName?: string;
  /** Write-ahead hold for a one-shot exchange. Only a proven unconsumed response clears it. */
  exchangeAttempt?: true;
  /** Exact correlation sent in the request; never identity or authority. */
  clientInstanceId?: string;
  /** Server-derived account identity required by immutable guest intent. */
  requiredAccountBinding?: DeviceAccountBindingCandidate;
  /** Server acknowledgment that exchange cannot mint a personal Device. */
  requireAccountBinding?: true;
  /** Exact saved Station row that owns this request once it leaves the chooser. */
  targetConnectionId?: string;
  /** Snapshot of that row's user-facing label, retained across active-host changes. */
  targetConnectionLabel?: string;
  /** The host's operator CLI, from the access request, for the approve command. */
  operatorCli?: string;
  /** Project setup saves access without switching its controlling Station. */
  activateConnection?: boolean;
  /** False only when setup began without a selected Station. */
  preserveSelectedStation?: boolean;
  /**
   * When the request was created (station#1876). Optional because records
   * written by an earlier build do not carry it, and rejecting those would
   * strand a live, already-approvable request purely to gain a progress bar.
   * Its ONLY consumer is
   * {@link observePendingPairingApproval}'s `elapsedFraction`, which is
   * `undefined` without it — so an old record shows an indeterminate wait
   * rather than a fabricated percentage.
   */
  requestedAt?: number;
}

/**
 * A live pairing request that is waiting for someone to approve it on the
 * host (station#1876).
 *
 * This exists because "waiting for approval" and "the host is unreachable"
 * were rendering as the same screen. During the approval window the device
 * has no credential yet, so every health probe fails exactly as it would
 * against a dead host — and the gate showed "Can't reach server" while the
 * request sat there, perfectly healthy, waiting on a human.
 */
export interface PendingPairingApproval {
  requestKind: PendingPairingExchange['requestKind'];
  requestId: string;
  matchNumber?: string;
  expiresAt: number;
  /** Milliseconds until the request expires; never negative. */
  remainingMs: number;
  /**
   * How far through its lifetime the request is, 0..1 — `undefined` when the
   * record predates `requestedAt` and the true span is unknown. Callers must
   * render an indeterminate wait in that case rather than inventing a value.
   */
  elapsedFraction?: number;
}

/**
 * station#1711 review (HIGH), second round — the key used to be origin-only,
 * so a direct request-access flow and a QR/manual-code flow at the same
 * origin wrote to the same slot: starting the second flow (e.g. "let me try
 * the QR code instead") clobbered a still-open, possibly already-approved
 * record from the first, and that approval became permanently uncollectible.
 * `requestKind` is now part of the key itself, so a `'direct'` flow and a
 * `'code'` flow at one origin occupy separate slots and cannot destroy each
 * other — this is a structural fix, not a read-side filter.
 *
 * A record written under the old origin-only key by a previous build is
 * unreadable through this key shape. That is accepted deliberately: these
 * records live only for the length of one pairing offer (minutes), this is
 * pre-release, and an unreadable old record cannot wedge anything — it is
 * simply inert leftover `localStorage` state that a fresh offer never reads
 * or writes back to.
 */
function pendingExchangeStorageKey(
  endpoint: string,
  requestKind: PendingPairingExchange['requestKind'],
): string {
  return `${PENDING_EXCHANGE_STORAGE_PREFIX}${new URL(endpoint).origin}:${requestKind}`;
}

export function savePendingExchange(
  exchange: PendingPairingExchange,
  storage?: PairingStorage,
): void {
  try {
    const selectedStorage = storage ?? globalThis.localStorage;
    const key = pendingExchangeStorageKey(
      exchange.endpoint,
      exchange.requestKind,
    );
    const current = selectedStorage?.getItem(key);
    if (current) {
      const retained = JSON.parse(current) as PendingPairingExchange;
      if (retained.exchangeAttempt) {
        if (
          retained.requestId !== exchange.requestId ||
          retained.offerId !== exchange.offerId ||
          retained.proof !== exchange.proof
        )
          return;
        exchange = { ...exchange, exchangeAttempt: true };
      }
    }
    selectedStorage?.setItem(key, JSON.stringify(exchange));
    notifyPendingExchangeChanged();
  } catch {
    // Storage can be unavailable in private/restricted browser contexts. The
    // exchange still proceeds for this session; it just cannot survive an
    // unmount the way it would with storage available — the pre-fix
    // behavior for this one session, not a crash.
  }
}

// The polling owner and the read-only toolbar must agree on the target.
function validPendingTarget(parsed: Partial<PendingPairingExchange>): boolean {
  return (
    (parsed.targetConnectionId === undefined ||
      typeof parsed.targetConnectionId === 'string') &&
    (parsed.preserveSelectedStation === undefined ||
      typeof parsed.preserveSelectedStation === 'boolean') &&
    (parsed.activateConnection === undefined ||
      typeof parsed.activateConnection === 'boolean') &&
    (parsed.targetConnectionLabel === undefined ||
      typeof parsed.targetConnectionLabel === 'string')
  );
}

/**
 * Reads back a pending exchange for this endpoint origin and `requestKind`,
 * or `null` when there is none, it fails to parse, it is missing a required
 * field, or it has expired (deleted on read either way — an expired record
 * is treated as absent, never resumed).
 *
 * `requestKind` is a required parameter, not a post-read filter: the storage
 * key is origin-and-kind-scoped (see {@link pendingExchangeStorageKey}), so
 * a `'code'` flow and a `'direct'` flow at the same origin already live in
 * separate slots and cannot read each other's record through this function —
 * there is no mismatch case left to guard against here. The one shape check
 * this function still performs on `parsed.requestKind` is ordinary payload
 * validation (the same treatment every other field gets), not a security
 * boundary; the key is the boundary.
 */
export function loadPendingExchange(
  endpoint: string,
  requestKind: PendingPairingExchange['requestKind'],
  storage?: PairingStorage,
): PendingPairingExchange | null {
  try {
    const held = heldPendingPairingExchange(endpoint, requestKind, storage);
    if (held) return held;
    const selectedStorage = storage ?? globalThis.localStorage;
    const key = pendingExchangeStorageKey(endpoint, requestKind);
    const raw = selectedStorage?.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPairingExchange>;
    if (
      typeof parsed.endpoint !== 'string' ||
      typeof parsed.offerId !== 'string' ||
      typeof parsed.proof !== 'string' ||
      typeof parsed.requestId !== 'string' ||
      typeof parsed.expiresAt !== 'number' ||
      typeof parsed.browserSession !== 'boolean' ||
      (parsed.clientInstanceId !== undefined &&
        !CLIENT_INSTANCE_ID_PATTERN.test(parsed.clientInstanceId)) ||
      (parsed.requiredAccountBinding !== undefined &&
        (!parsed.requiredAccountBinding ||
          typeof parsed.requiredAccountBinding !== 'object' ||
          typeof parsed.requiredAccountBinding.issuer !== 'string' ||
          typeof parsed.requiredAccountBinding.subject !== 'string' ||
          typeof parsed.requiredAccountBinding.displayName !== 'string')) ||
      (parsed.requireAccountBinding !== undefined &&
        parsed.requireAccountBinding !== true) ||
      (parsed.requireAccountBinding === true) !==
        (parsed.requiredAccountBinding !== undefined) ||
      (parsed.requireAccountBinding === true) !==
        (parsed.clientInstanceId !== undefined) ||
      (parsed.requestKind !== 'code' && parsed.requestKind !== 'direct') ||
      (parsed.expectedEnvironmentId !== undefined &&
        typeof parsed.expectedEnvironmentId !== 'string') ||
      !validPendingTarget(parsed) ||
      (parsed.deviceName !== undefined &&
        typeof parsed.deviceName !== 'string') ||
      (parsed.operatorCli !== undefined &&
        knownOperatorCli(parsed.operatorCli) === undefined)
    ) {
      selectedStorage?.removeItem?.(key);
      return null;
    }
    if (parsed.expiresAt <= Date.now() && parsed.exchangeAttempt !== true) {
      selectedStorage?.removeItem?.(key);
      return null;
    }
    return parsed as PendingPairingExchange;
  } catch {
    return null;
  }
}

/**
 * Observes whether a pairing request for `endpoint` is currently awaiting
 * approval, without mutating anything (station#1876).
 *
 * Deliberately NOT built on {@link loadPendingExchange}: that function deletes
 * an expired record as a side effect of reading it, which is correct for the
 * poll loop that owns the record's lifecycle and wrong for a render path that
 * merely wants to describe the current state. A screen asking "what is
 * happening right now?" must not be able to destroy the thing it is asking
 * about.
 *
 * Returns `null` when no request is pending, when the stored record is
 * unparseable, or when it has already expired — so a caller can only show a
 * waiting state while one genuinely exists. That direction matters as much as
 * the other: relabelling a real outage as "preparing the connection" would be
 * the same lie as calling an approval wait "can't reach server".
 *
 * Both request kinds are checked because the caller (an app-level gate) does
 * not know which flow the user started. When both slots hold a live record —
 * the user began a direct request and then also scanned a code — the one
 * expiring LAST is reported, since that is the one still worth waiting on.
 */
export function observePendingPairingApproval(
  endpoint: string,
  now: number,
  storage?: PairingStorage,
): PendingPairingApproval | null {
  let best: PendingPairingApproval | null = null;
  for (const requestKind of ['direct', 'code'] as const) {
    const record = readPendingExchangeWithoutExpiry(
      endpoint,
      requestKind,
      storage,
    );
    if (!record) continue;
    if (record.expiresAt <= now) continue;
    // A held exchange attempt already left the approval stage: its outcome
    // needs review, so no surface may describe it as awaiting approval.
    if (record.exchangeAttempt) continue;
    const span =
      typeof record.requestedAt === 'number'
        ? record.expiresAt - record.requestedAt
        : undefined;
    const candidate: PendingPairingApproval = {
      requestKind,
      requestId: record.requestId,
      ...(typeof record.matchNumber === 'string' &&
      MATCH_NUMBER_PATTERN.test(record.matchNumber)
        ? { matchNumber: record.matchNumber }
        : {}),
      expiresAt: record.expiresAt,
      remainingMs: Math.max(0, record.expiresAt - now),
      ...(span !== undefined && span > 0
        ? {
            elapsedFraction: Math.min(
              1,
              Math.max(0, (now - (record.requestedAt as number)) / span),
            ),
          }
        : {}),
    };
    if (!best || candidate.expiresAt > best.expiresAt) best = candidate;
  }
  return best;
}

/** Parse-only read backing {@link observePendingPairingApproval}: no expiry deletion, no writes. */
function readPendingExchangeWithoutExpiry(
  endpoint: string,
  requestKind: PendingPairingExchange['requestKind'],
  storage?: PairingStorage,
): PendingPairingExchange | null {
  try {
    const selectedStorage = storage ?? globalThis.localStorage;
    const raw = selectedStorage?.getItem(
      pendingExchangeStorageKey(endpoint, requestKind),
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPairingExchange>;
    if (
      typeof parsed.endpoint !== 'string' ||
      new URL(parsed.endpoint).origin !== new URL(endpoint).origin ||
      typeof parsed.requestId !== 'string' ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt) ||
      parsed.requestKind !== requestKind ||
      !validPendingTarget(parsed)
    ) {
      return null;
    }
    return parsed as PendingPairingExchange;
  } catch {
    return null;
  }
}

export function clearPendingExchange(
  endpoint: string,
  requestKind: PendingPairingExchange['requestKind'],
  storage?: PairingStorage,
  expectedRequestId?: string,
): void {
  if (heldPendingPairingExchange(endpoint, requestKind, storage)) return;
  removePendingExchangeRecord(
    endpoint,
    requestKind,
    storage,
    expectedRequestId,
  );
}

/** Stop reporting this request as pending while preserving any exchange journal hold for recovery. */
export function stopWaitingForPendingExchange(
  pending: PendingPairingExchange,
): void {
  removePendingExchangeRecord(
    pending.endpoint,
    pending.requestKind,
    undefined,
    pending.requestId,
  );
}

function removePendingExchangeRecord(
  endpoint: string,
  requestKind: PendingPairingExchange['requestKind'],
  storage: PairingStorage | undefined,
  expectedRequestId: string | undefined,
): void {
  try {
    // Stop waiting may race a poll. Remove only its matching approval
    // notice, leaving the separate journal hold intact for recovery.
    const held = heldPendingPairingExchange(endpoint, requestKind, storage);
    if (held && held.requestId !== expectedRequestId) return;
    const selectedStorage = storage ?? globalThis.localStorage;
    const key = pendingExchangeStorageKey(endpoint, requestKind);
    const current = selectedStorage?.getItem(key);
    if (expectedRequestId && current) {
      const record = JSON.parse(current) as PendingPairingExchange;
      if (record.requestId !== expectedRequestId) return;
      if (held && record.exchangeAttempt) return;
    }
    selectedStorage?.removeItem?.(key);
    notifyPendingExchangeChanged();
  } catch {
    // Best-effort, matching the read/write paths above.
  }
}

export async function retirePendingExchangeAfterReview(
  pending: PendingPairingExchange,
): Promise<boolean> {
  if (!(await settlePendingPairingExchange(pending, 'retired'))) return false;
  clearPendingExchange(
    pending.endpoint,
    pending.requestKind,
    undefined,
    pending.requestId,
  );
  return true;
}
