import { isObjectRecord } from './record-guard.js';

/**
 * Bounded provenance for one user-issued Station request.
 *
 * `reported` is supplied by the client and is display-only. `actor` is
 * resolved after authentication by Station. Neither field grants authority.
 */
export const CLIENT_ORIGIN_VERSION = 1 as const;
export const CLIENT_ORIGIN_HEADER = 'X-Station-Client-Origin';

export const CLIENT_ORIGIN_SURFACES = [
  'web',
  'desktop',
  'mobile',
  'cli',
  'mcp',
  'unknown',
] as const;
export type ClientOriginSurface = (typeof CLIENT_ORIGIN_SURFACES)[number];

export type ClientOriginActor =
  | {
      kind: 'operator';
      /**
       * The operator in person through a passkey session in a browser,
       * recorded with the device that browser signed in on. Absent for the
       * operator credential.
       */
      via?: 'passkey';
      deviceId?: string;
    }
  | {
      kind: 'device';
      deviceId: string;
      /**
       * Owner decision RD-1: present when the device has no owner standing
       * (orchestration plus the host shell). Its principal is narrowed by
       * its scope, so the turn it sends never runs with the operator's
       * elevated agent powers. Server-stamped from the authenticated
       * credential; absent on records written before it existed.
       */
      standing?: 'narrowed';
    }
  | {
      kind: 'internal';
      /**
       * RD-1: Station's own send of work a paired device without owner
       * standing queued or scheduled. Server-stamped from that work's
       * persisted record.
       */
      standing?: 'narrowed';
    }
  | { kind: 'unknown' };

export interface ClientReportedOrigin {
  version: typeof CLIENT_ORIGIN_VERSION;
  surface: ClientOriginSurface;
  /** Bounded release/build identifier, never a user-agent. */
  build: string | null;
}

/**
 * #3419: who a non-person message is FROM, beside the `actor` that says it
 * was not a person. Stamped by the server from the verified caller, never
 * read from a request header or body, so it is provenance and never
 * authority: `actor` alone decides whether a turn was a person's.
 *
 * `agent-session` identifies an agent in another Session
 * messaging this one (`send_to_session`). `provider` identifies an engine-opened
 * turn; `delegation-result` identifies a result from a child Session. The
 * coordinator identifies a Station-generated coordinator wake;
 * `pull-request-feedback` identifies Station's pull request agent feedback
 * (a forge's checks and reviews, quoted). A scheduled job may join as a
 * further kind. A
 * reader that does not know a kind drops the sender
 * ({@link clientOriginSender}) and keeps the `actor`, so a newer writer's
 * record still reads as the non-person it is.
 */
export const CLIENT_ORIGIN_SENDER_KINDS = [
  'agent-session',
  'delegation-result',
  'coordinator',
  'pull-request-feedback',
  'provider',
  'unattributed',
] as const;
export type ClientOriginSenderKind =
  (typeof CLIENT_ORIGIN_SENDER_KINDS)[number];

export interface ClientOriginSender {
  kind: ClientOriginSenderKind;
  /**
   * Sending Session for agent-session/delegation-result; the engine's Session
   * for provider. Coordinator, pull request feedback and unattributed input
   * carry the receiving Session (or conversation) as context,
   * never as a claim identifying the missing sender.
   */
  sessionId: string;
  /** The sender's Session title when it had one, as of the send. */
  title?: string;
  /** The sender's Agent (display name or slug), as of the send. */
  agent?: string;
  /** The sender's engine (`claude`, `codex`, ...). */
  engine?: string;
  /**
   * The sending tool call's idempotency key (`send_to_session`'s
   * `requestKey`). The engine's own tool-call id is not visible to Station's
   * tool server, but this key is in the call's arguments, so it identifies
   * the exact call in the sender's transcript.
   */
  requestKey?: string;
}

export interface ClientOrigin {
  version: typeof CLIENT_ORIGIN_VERSION;
  actor: ClientOriginActor;
  reported: ClientReportedOrigin;
  /** Present only on a message another agent delivered; see {@link ClientOriginSender}. */
  sender?: ClientOriginSender;
}

const MAX_SENDER_ID_LENGTH = 512;
const MAX_SENDER_TITLE_LENGTH = 120;
const MAX_SENDER_LABEL_LENGTH = 80;
const MAX_SENDER_REQUEST_KEY_LENGTH = 128;

function senderText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text) return undefined;
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join('')}…`;
}

/**
 * The sender a server-composed origin records, or undefined when it has none
 * or names a kind this build does not know. Text is bounded and flattened to
 * one line: it is display text from a Session the sender's owner controls.
 */
export function clientOriginSender(
  origin: { sender?: unknown } | undefined,
): ClientOriginSender | undefined {
  const value = origin?.sender;
  if (!isObjectRecord(value)) return undefined;
  if (
    !CLIENT_ORIGIN_SENDER_KINDS.includes(value.kind as ClientOriginSenderKind)
  )
    return undefined;
  if (
    typeof value.sessionId !== 'string' ||
    value.sessionId.length === 0 ||
    value.sessionId.length > MAX_SENDER_ID_LENGTH
  )
    return undefined;
  const title = senderText(value.title, MAX_SENDER_TITLE_LENGTH);
  const agent = senderText(value.agent, MAX_SENDER_LABEL_LENGTH);
  const engine = senderText(value.engine, MAX_SENDER_LABEL_LENGTH);
  const requestKey =
    typeof value.requestKey === 'string' &&
    value.requestKey.length > 0 &&
    value.requestKey.length <= MAX_SENDER_REQUEST_KEY_LENGTH
      ? value.requestKey
      : undefined;
  return {
    kind: value.kind as ClientOriginSenderKind,
    sessionId: value.sessionId,
    ...(title ? { title } : {}),
    ...(agent ? { agent } : {}),
    ...(engine ? { engine } : {}),
    ...(requestKey ? { requestKey } : {}),
  };
}

export const UNKNOWN_CLIENT_REPORTED_ORIGIN: ClientReportedOrigin =
  Object.freeze({
    version: CLIENT_ORIGIN_VERSION,
    surface: 'unknown',
    build: null,
  });

export const UNKNOWN_CLIENT_ORIGIN: ClientOrigin = Object.freeze({
  version: CLIENT_ORIGIN_VERSION,
  actor: { kind: 'unknown' as const },
  reported: UNKNOWN_CLIENT_REPORTED_ORIGIN,
});

const MAX_BUILD_LENGTH = 160;

/** Serialize the closed, versioned request header. */
export function serializeClientReportedOrigin(
  origin: ClientReportedOrigin,
): string | undefined {
  if (
    origin.version !== CLIENT_ORIGIN_VERSION ||
    !CLIENT_ORIGIN_SURFACES.includes(origin.surface) ||
    (origin.build !== null && !isSafeBuild(origin.build))
  ) {
    return undefined;
  }
  return origin.build === null
    ? `${CLIENT_ORIGIN_VERSION};${origin.surface}`
    : `${CLIENT_ORIGIN_VERSION};${origin.surface};${origin.build}`;
}

/** Missing, malformed, and unsupported versions intentionally read unknown. */
export function parseClientReportedOrigin(
  value: string | undefined,
): ClientReportedOrigin {
  if (!value || value.length > MAX_BUILD_LENGTH + 16) {
    return UNKNOWN_CLIENT_REPORTED_ORIGIN;
  }
  const [version, surface, build, extra] = value.split(';');
  if (
    version !== String(CLIENT_ORIGIN_VERSION) ||
    extra !== undefined ||
    !CLIENT_ORIGIN_SURFACES.includes(surface as ClientOriginSurface) ||
    surface === 'unknown' ||
    (build !== undefined && !isSafeBuild(build))
  ) {
    return UNKNOWN_CLIENT_REPORTED_ORIGIN;
  }
  return {
    version: CLIENT_ORIGIN_VERSION,
    surface: surface as ClientOriginSurface,
    build: build || null,
  };
}

/**
 * What an origin's actor carries beyond the shape every Station version
 * reads: the narrowed standing of a device without owner standing (RD-1),
 * and the passkey session and device of the operator in person.
 */
export interface ClientOriginStanding {
  standing?: 'narrowed';
  via?: 'passkey';
  deviceId?: string;
}

/**
 * An origin in the shape every Station version reads, with what was taken
 * off it. A stored record must never carry an actor field an older Station
 * refuses: going back a version would then refuse the whole record. The
 * taken-off part is stored beside it (for an event, in its metadata under
 * `CLIENT_ORIGIN_STANDING_METADATA_KEY`), where an older Station ignores it.
 */
export function storableClientOrigin(origin: ClientOrigin): {
  origin: ClientOrigin;
  standing?: ClientOriginStanding;
} {
  const actor = origin.actor as ClientOriginActor & ClientOriginStanding;
  const standing: ClientOriginStanding = {
    ...(actor.standing === 'narrowed' ? { standing: 'narrowed' } : {}),
    ...(actor.kind === 'operator' && actor.via === 'passkey'
      ? {
          via: 'passkey' as const,
          ...(actor.deviceId ? { deviceId: actor.deviceId } : {}),
        }
      : {}),
  };
  if (Object.keys(standing).length === 0) return { origin };
  const plain: ClientOriginActor =
    actor.kind === 'device'
      ? { kind: 'device', deviceId: actor.deviceId }
      : actor.kind === 'operator'
        ? { kind: 'operator' }
        : actor.kind === 'internal'
          ? { kind: 'internal' }
          : { kind: 'unknown' };
  return { origin: { ...origin, actor: plain }, standing };
}

/**
 * A copy of `value` with every client origin in it in the shape every Station
 * version reads ({@link storableClientOrigin}). For a store that keeps origins
 * in several fields and is written whole; a value with none is returned as is.
 */
export function withStorableClientOrigins<T>(value: T): T {
  const visit = (item: unknown): unknown => {
    if (Array.isArray(item)) {
      let changed = false;
      const next = item.map((entry) => {
        const mapped = visit(entry);
        if (mapped !== entry) changed = true;
        return mapped;
      });
      return changed ? next : item;
    }
    if (!item || typeof item !== 'object') return item;
    if (isClientOrigin(item)) return storableClientOrigin(item).origin;
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(item)) {
      const mapped = visit(entry);
      if (mapped !== entry) changed = true;
      next[key] = mapped;
    }
    return changed ? next : item;
  };
  return visit(value) as T;
}

/** Validate persisted server-composed provenance without normalizing it. */
export function isClientOrigin(value: unknown): value is ClientOrigin {
  if (!isObjectRecord(value) || value.version !== CLIENT_ORIGIN_VERSION)
    return false;
  if (!isObjectRecord(value.actor) || !isObjectRecord(value.reported))
    return false;
  const actor = value.actor;
  const reported = value.reported;
  const actorKeys = Object.keys(actor);
  if (
    (actor.kind === 'device' &&
      (actorKeys.length === 2 ||
        (actorKeys.length === 3 && actor.standing === 'narrowed')) &&
      typeof actor.deviceId === 'string' &&
      actor.deviceId.trim() === actor.deviceId &&
      actor.deviceId.length > 0) ||
    ((actor.kind === 'operator' ||
      actor.kind === 'internal' ||
      actor.kind === 'unknown') &&
      actorKeys.length === 1) ||
    (actor.kind === 'internal' &&
      actorKeys.length === 2 &&
      actor.standing === 'narrowed') ||
    (actor.kind === 'operator' &&
      actor.via === 'passkey' &&
      actorKeys.every((key) => ['kind', 'via', 'deviceId'].includes(key)) &&
      (actor.deviceId === undefined ||
        (typeof actor.deviceId === 'string' && actor.deviceId.length > 0)))
  ) {
    return (
      reported.version === CLIENT_ORIGIN_VERSION &&
      typeof reported.surface === 'string' &&
      CLIENT_ORIGIN_SURFACES.includes(
        reported.surface as ClientOriginSurface,
      ) &&
      (reported.build === null ||
        (typeof reported.build === 'string' && isSafeBuild(reported.build)))
    );
  }
  return false;
}

function isSafeBuild(value: string): boolean {
  return (
    value.length <= MAX_BUILD_LENGTH &&
    /^[A-Za-z0-9][A-Za-z0-9._+-]{0,159}$/.test(value)
  );
}

/** Station-authored transcript entry for a confirmed automatic result delivery. */
export const AUTOMATIC_DELEGATION_TOOL_NAME =
  'mcp__station-control__deliver_delegation_result';
