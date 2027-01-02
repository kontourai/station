import { ACCOUNT_AUTHENTICATION_FAILURE_HEADER } from '@kontourai/station-contracts/application-session';
import {
  PROVIDER_FAILURE_KINDS,
  PROVIDER_FAILURE_RETRYABLE,
  type ProviderFailureKind,
} from '@kontourai/station-contracts/provider-failure';

/**
 * What a refused request actually said.
 *
 * Lives in `client/` deliberately (station#3749): the React-free client entry
 * may only import its own siblings, and every fetcher under `client/` routes
 * its refusals through this module. `api-core` re-exports `apiErrorMessage`,
 * so the rest of the SDK has one import site and the whole package has one
 * rule.
 *
 * The shared zod middleware answers a rejected body with
 * `{ error: 'Validation failed', details: { fieldErrors } }` — the sentence
 * naming the broken rule is in `details`, and a caller reading `result.error`
 * alone can only ever show "Validation failed". A skill save refused for an
 * untypable command word therefore reached the editor with nothing to say
 * (station#3737).
 *
 * The runtime's own auth refusal is a second shape:
 * `{"error":{"code":"authentication_required"}}` — an OBJECT `error`, and no
 * `success` key at all. A fetcher that assumes the string shape renders
 * `[object Object]` (station#4-HOME-006).
 *
 * There used to be one rule per shape (`apiErrorMessage` read details,
 * `envelopeErrorMessage` read the object). Both are now thin wrappers over
 * `envelopeMessage` below, so every client derives the same sentence from the
 * same body (#2708). `StationHttpError` is defined here too (re-exported by
 * `http.ts`), so the rule and the error it builds need no import cycle.
 * `scripts/sdk-error-message-ratchet.mjs` holds the
 * hand-rolled reads at or below a per-file baseline, because an unadopted
 * helper regrows silently.
 */

/** A Station HTTP response failure whose status is safe for callers to branch on. */
export class StationHttpError extends Error {
  readonly status: number;
  readonly kind?: ProviderFailureKind;
  readonly retryable?: boolean;
  readonly failurePhase?: 'refused' | 'failed' | 'indeterminate';

  /**
   * The response's `Retry-After` in milliseconds, when it sent one. Station's
   * runtime sends it with every 429 (`runtime-http.ts`'s auth-failure
   * limiter), which is the server stating exactly when a client may return —
   * an instruction a reconnecting stream should follow rather than guess past.
   */
  readonly retryAfterMs?: number;

  /**
   * The envelope's machine `code`, when it sent one (`{success:false,
   * error, code}`). Status says WHAT happened (404); the code says WHICH
   * one (a verified not-prepared Project vs. a removed one) — branch on
   * this, never on the message text. Absent on old servers, proxies and
   * non-JSON bodies, which is itself the signal that nothing is verified.
   */
  readonly code?: string;

  /**
   * The envelope's `details`, exactly as sent (#2708) — for a validation
   * refusal, `{ formErrors, fieldErrors }`. The message already carries the
   * sentences; this keeps the structure for a caller that renders per field.
   */
  readonly details?: unknown;

  /**
   * The envelope's `data`, exactly as sent, when a refusal carries structured
   * facts beside its sentence (a taken name's `{ takenSlug, suggestedSlug }`).
   * Branch on this, never on the words of `message`.
   */
  readonly data?: unknown;
  readonly previewId?: string;
  readonly settingsPath?: string;

  /**
   * `false` only when a write route said, in its own answer, that it refused
   * the request before it stored anything (`persisted: false`). Absent
   * everywhere else, and absence proves nothing: a status alone never says the
   * write did not happen, so a caller that must tell the person "nothing was
   * saved" requires this marker and otherwise reconciles against the record.
   */
  readonly persisted?: false;

  /**
   * Whether the server marked this a refusal of the account session alone
   * (`X-Station-Authentication-Failure: account`). The browser's own approval
   * still holds, so a caller keeps saved data and leads to sign-in.
   */
  readonly accountFailure?: boolean;

  constructor(
    status: number,
    message?: string,
    options?: {
      retryAfterMs?: number;
      code?: string;
      persisted?: false;
      details?: unknown;
      data?: unknown;
      previewId?: string;
      settingsPath?: string;
      kind?: ProviderFailureKind;
      failurePhase?: 'refused' | 'failed' | 'indeterminate';
      accountFailure?: boolean;
    },
  ) {
    super(message ?? `HTTP ${status}`);
    this.name = 'StationHttpError';
    this.status = status;
    this.kind =
      options?.kind ??
      (options?.code === undefined ||
      // biome-ignore lint/suspicious/noPrototypeBuiltins: SDK targets ES2020; Object.hasOwn requires ES2022.
      !Object.prototype.hasOwnProperty.call(
        PROVIDER_FAILURE_KINDS,
        options.code,
      )
        ? undefined
        : (
            PROVIDER_FAILURE_KINDS as Readonly<
              Record<string, ProviderFailureKind>
            >
          )[options.code]);
    if (this.kind !== undefined)
      this.retryable = PROVIDER_FAILURE_RETRYABLE[this.kind];
    this.failurePhase = options?.failurePhase;
    this.previewId = options?.previewId;
    this.settingsPath = options?.settingsPath;

    if (options?.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
    if (options?.code !== undefined) {
      this.code = options.code;
    }
    if (options?.persisted === false) {
      this.persisted = false;
    }
    if (options?.accountFailure) {
      this.accountFailure = true;
    }
    if (options?.details !== undefined) {
      this.details = options.details;
    }
    if (options?.data !== undefined) {
      this.data = options.data;
    }
  }
}

/**
 * Parses an HTTP `Retry-After` header. Only the delta-seconds form is honored:
 * the HTTP-date form depends on the client's clock agreeing with the server's,
 * and a skewed clock would produce a wait this code cannot bound. An
 * unparseable or negative value yields `undefined`, which leaves the caller on
 * its ordinary backoff.
 */
export function parseRetryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined;
  // Digits only, deliberately. `Number()` would accept far more than the
  // delta-seconds grammar this claims to parse — `'0x10'` as 16 seconds,
  // `'1e3'` as 1000, `' '` and `''` as 0 — turning a malformed header into a
  // confident, wrong wait instead of falling through to the ordinary ladder.
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds)) return undefined;
  return seconds * 1000;
}

/** Just enough of a `Response` to describe its failure. */
export interface EnvelopeFailureResponse {
  status: number;
  headers?: { get(name: string): string | null } | null;
}

/** Everything a failure envelope said, with the status it arrived under. */
export interface EnvelopeFailure {
  kind?: ProviderFailureKind;
  failurePhase?: 'refused' | 'failed' | 'indeterminate';

  /** The observed HTTP status — a 2xx too, for a `success:false` body. */
  status: number;
  message: string;
  /** Top-level `code`, else the object `error`'s own `code`. */
  code?: string;
  /** The body's `details`, exactly as sent. */
  details?: unknown;
  /** The body's `data`, exactly as sent. */
  data?: unknown;
  previewId?: string;
  settingsPath?: string;
  /** `Retry-After` (delta-seconds only), in milliseconds. */
  retryAfterMs?: number;
  /** The write route's own `persisted: false`: it stored nothing. */
  persisted?: false;
  /** The response marked this 401/429 as the account session's alone. */
  accountFailure?: boolean;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function stringEntries(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(nonBlank) : [];
}

/**
 * The validation sentences in a zod `flatten()` `details`, each qualified by
 * the field it is about: `command Required, name Required`. Field errors come
 * first (several reasons for one field joined with `; `), then form-level
 * errors. `undefined` when there are none. This is the shape the CLI printed
 * first (station#2871, `Validation failed: command Required`); the CLI now
 * reads it from here, so the two agree.
 */
export function envelopeDetailsMessage(details: unknown): string | undefined {
  const flattened = record(details);
  if (!flattened) return undefined;
  const parts: string[] = [];
  const fieldErrors = record(flattened.fieldErrors);
  if (fieldErrors) {
    for (const [field, messages] of Object.entries(fieldErrors)) {
      const reasons = stringEntries(messages);
      if (reasons.length > 0) parts.push(`${field} ${reasons.join('; ')}`);
    }
  }
  parts.push(...stringEntries(flattened.formErrors));
  return parts.length > 0 ? parts.join(', ') : undefined;
}

/**
 * The validation sentences in a zod `flatten()` `details`, for a person to
 * read: the server's own reasons, form-level first, each said once, with no
 * field keys (`command` is a schema key, not copy). Empty when there are none.
 * The UI renders these from `StationHttpError.details`; the thrown message
 * keeps the field-qualified form for CLI and agent readers.
 */
export function envelopeReasons(details: unknown): string[] {
  const flattened = record(details);
  if (!flattened) return [];
  const reasons = stringEntries(flattened.formErrors);
  const fieldErrors = record(flattened.fieldErrors);
  if (fieldErrors) {
    for (const messages of Object.values(fieldErrors)) {
      reasons.push(...stringEntries(messages));
    }
  }
  return [...new Set(reasons)];
}

/**
 * The one message rule. The summary is, in order: a string `error`; an object
 * `error`'s `message`, then its `code` (a machine token, still shown rather
 * than swapped for an invention — it is what the server computed); the
 * top-level `message`; and only then `fallback`. When `details` carries
 * validation sentences they follow it, field-qualified —
 * `Validation failed: command Required, name Required` — so a refusal names
 * the field and the rule instead of "Validation failed" alone (station#3737)
 * or two bare "Required"s that could be about anything.
 */
export function envelopeMessage(body: unknown, fallback: string): string {
  const envelope = record(body);
  if (!envelope) return fallback;
  const summary = envelopeSummary(envelope, fallback);
  const fields = envelopeDetailsMessage(envelope.details);
  return fields ? `${summary}: ${fields}` : summary;
}

/**
 * The same rule for a message that is SHOWN, not thrown with its details: the
 * server's reason sentences when there are any (`envelopeReasons`), else the
 * summary. `apiErrorMessage` and `envelopeErrorMessage` return this because
 * their callers throw a plain `Error` carrying only the text — which the UI
 * renders as-is, and which cannot be curated later because the `details` are
 * gone. Once a fetcher throws `envelopeError` instead, its error carries both
 * the field-qualified message and the `details` the UI curates from.
 */
export function envelopeSentence(body: unknown, fallback: string): string {
  const envelope = record(body);
  if (!envelope) return fallback;
  const reasons = envelopeReasons(envelope.details);
  return reasons.length > 0
    ? reasons.join(' ')
    : envelopeSummary(envelope, fallback);
}

function envelopeSummary(
  envelope: Record<string, unknown>,
  fallback: string,
): string {
  const { error, message } = envelope;
  if (nonBlank(error)) return error;
  const detail = record(error);
  if (nonBlank(detail?.message)) return detail.message;
  if (nonBlank(detail?.code)) return detail.code;
  if (nonBlank(message)) return message;
  return fallback;
}

/**
 * The envelope's machine `code`: the top-level one, else the object `error`'s
 * own. Only a non-blank string counts — absence (an old server, a proxy page,
 * a non-JSON body) is the unverified signal, never a default.
 */
export function envelopeCode(body: unknown): string | undefined {
  const envelope = record(body);
  if (nonBlank(envelope?.code)) return envelope.code;
  const code = record(envelope?.error)?.code;
  return nonBlank(code) ? code : undefined;
}

/**
 * Reads a failure envelope into its parts. `body` is the parsed JSON, or
 * `undefined` when there was none; `status` is always the one observed.
 */
export function readEnvelopeFailure(
  response: EnvelopeFailureResponse,
  body: unknown,
  fallback: string,
): EnvelopeFailure {
  const failure: EnvelopeFailure = {
    status: response.status,
    message: envelopeMessage(body, fallback),
  };
  const raw = record(body);
  if (
    typeof raw?.kind === 'string' &&
    // biome-ignore lint/suspicious/noPrototypeBuiltins: SDK targets ES2020; Object.hasOwn requires ES2022.
    Object.prototype.hasOwnProperty.call(PROVIDER_FAILURE_RETRYABLE, raw.kind)
  ) {
    failure.kind = raw.kind as ProviderFailureKind;
  }
  if (
    raw?.failurePhase === 'refused' ||
    raw?.failurePhase === 'failed' ||
    raw?.failurePhase === 'indeterminate'
  ) {
    failure.failurePhase = raw.failurePhase;
  }
  if (raw?.persisted === false) failure.persisted = false;
  if (raw?.code === 'feature_preview_disabled') {
    if (typeof raw.previewId === 'string') failure.previewId = raw.previewId;
    if (typeof raw.settingsPath === 'string')
      failure.settingsPath = raw.settingsPath;
  }
  const code = envelopeCode(body);
  if (code !== undefined) failure.code = code;
  const details = record(body)?.details;
  if (details !== undefined && details !== null) failure.details = details;
  const data = record(body)?.data;
  if (data !== undefined && data !== null) failure.data = data;
  // Test doubles and some native transports hand back a bare object with no
  // `headers`; that is "no Retry-After", not a reason to lose the failure.
  const retryAfter =
    typeof response.headers?.get === 'function'
      ? response.headers.get('retry-after')
      : null;
  const retryAfterMs = parseRetryAfterMs(retryAfter);
  if (retryAfterMs !== undefined) failure.retryAfterMs = retryAfterMs;
  if (
    typeof response.headers?.get === 'function' &&
    response.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER) === 'account'
  )
    failure.accountFailure = true;
  return failure;
}

/**
 * `readEnvelopeFailure` as the error a fetcher throws.
 *
 * `options.message` is for a fetcher that withholds the server's words on
 * purpose (a fixed "Input request unavailable" that must not echo whatever a
 * peer sent): the error then carries that fixed message and no `details`
 * (which are server text too), and still keeps the observed status, `code`
 * and `Retry-After` — the fields a caller branches on.
 */
export function envelopeError(
  response: EnvelopeFailureResponse,
  body: unknown,
  fallback: string,
  options?: { message?: string },
): StationHttpError {
  const { status, message, details, data, ...rest } = readEnvelopeFailure(
    response,
    body,
    fallback,
  );
  if (options?.message !== undefined) {
    return new StationHttpError(status, options.message, rest);
  }
  return new StationHttpError(status, message, {
    ...rest,
    ...(details === undefined ? {} : { details }),
    ...(data === undefined ? {} : { data }),
  });
}

/**
 * Whether a 401 is about the account session alone. This client's own approval
 * still stands: nothing saved for it needs to go, and signing in again is
 * enough. Any other 401 rejects the credential itself.
 */
export function isAccountRefusal(error: unknown): boolean {
  return (
    error instanceof StationHttpError &&
    error.status === 401 &&
    (error.accountFailure === true ||
      !!error.code?.startsWith('account_authentication_'))
  );
}

/**
 * The message for a body a caller has already parsed and will throw as a
 * plain `Error`. Kept for its existing callers and the `api-core` export; it
 * is `envelopeSentence` (see there for why not the field-qualified form).
 */
export function apiErrorMessage(
  result:
    | {
        error?: unknown;
        message?: unknown;
        // Read structurally: a validation refusal's `{ formErrors,
        // fieldErrors }`, and any other `details` (#1796) is ignored here.
        details?: unknown;
      }
    | null
    | undefined,
  fallback: string,
): string {
  return envelopeSentence(result, fallback);
}
