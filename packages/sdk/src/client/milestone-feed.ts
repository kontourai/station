/**
 * #5868: the milestone feed for the Station operator's own credential: a read
 * you repeat to learn which of your chats ended a turn or need a person,
 * instead of asking each chat. Ids and times only.
 *
 * `listMilestones` is one read, answered at once. `followMilestones` is a
 * client loop over it: it asks, pauses when it has reached the end of the
 * record, and asks again. Station holds nothing between the reads.
 *
 * The feed sits behind the `milestone-feed` Feature Preview. While it is off,
 * and on a hosted Station, there is no such route: the answer is Station's
 * own unknown-path 404 with no code, reported as
 * `MilestoneFeedUnsupportedError`.
 */

import {
  MILESTONE_FOLLOW_MAX_INTERVAL_MS,
  MILESTONE_FOLLOW_MIN_INTERVAL_MS,
  MILESTONE_READ_DEADLINE_MS,
  type MilestonePage,
  parseMilestonePage,
} from '@kontourai/station-contracts/milestone-feed';
import { envelopeError, StationHttpError } from './api-error-message';
import { type ClientRequestOptions, getJson } from './http';
import {
  rethrowDeadline,
  StationRequestTimeoutError,
} from './request-deadline';

const MILESTONES_API = '/api/orchestration/milestones';

/** This Station has no milestone feed route: the preview is off, it is hosted, or it predates the feed. */
export class MilestoneFeedUnsupportedError extends Error {
  constructor() {
    super(
      'This Station does not serve the milestone feed. Turn on the Milestone feed preview in Settings → Advanced → Feature previews, or update Station.',
    );
    this.name = 'MilestoneFeedUnsupportedError';
  }
}

/** An uncoded 404 is a Station with no such route; every refusal of ours has a code. */
const isUnsupported = (error: unknown): boolean =>
  error instanceof StationHttpError &&
  error.status === 404 &&
  error.code === undefined;

export interface MilestoneQuery {
  /** The Project whose chats are read. A slug that names none is not found. */
  projectSlug: string;
  /** The cursor a previous page returned; omit to start from now. */
  after?: string;
  /** At most this many milestones: 1 to 100, 50 by default. */
  limit?: number;
}

/**
 * `GET /api/orchestration/milestones/:projectSlug` — one page of the
 * milestones after `after`, oldest first, answered at once. Without `after`
 * the page is empty and its `cursor` is where the record stands now. `more`
 * says the read stopped at its limit or at the most events one read examines,
 * so asking again at once may find more. The whole read, credential
 * resolution and the body included, ends at 30 seconds with
 * `StationRequestTimeoutError`, or earlier when `opts.signal` aborts (with the
 * signal's reason). `opts.timeoutMs` may set another deadline; no other
 * option, `progressTimeoutMs` included, lengthens it.
 */
export async function listMilestones(
  apiBase: string,
  request: MilestoneQuery,
  opts?: ClientRequestOptions,
): Promise<MilestonePage> {
  const fallback = 'Failed to read milestones';
  const params = new URLSearchParams();
  if (request.after !== undefined) params.set('after', request.after);
  if (request.limit !== undefined) params.set('limit', String(request.limit));
  const url = `${apiBase}${MILESTONES_API}/${encodeURIComponent(request.projectSlug)}${params.size ? `?${params}` : ''}`;
  const deadlineMs =
    typeof opts?.timeoutMs === 'number' &&
    Number.isFinite(opts.timeoutMs) &&
    opts.timeoutMs > 0
      ? opts.timeoutMs
      : MILESTONE_READ_DEADLINE_MS;
  // The opt-in idle bound outranks the deadline in the transport, so it is
  // not passed on: nothing the caller sets lengthens the read.
  const { progressTimeoutMs: _lengthens, ...transportOptions } = opts ?? {};
  return withinDeadline(url, deadlineMs, opts?.signal, async (signal) => {
    const response = await getJson(url, {
      ...transportOptions,
      signal,
      timeoutMs: deadlineMs,
    });
    let body: { success?: boolean; data?: unknown } | undefined;
    try {
      body = (await response.json()) as typeof body;
    } catch (error) {
      // Only a body that is not JSON is tolerated, and only on a refusal (its
      // status then speaks). A deadline, a scope or authority error, or a
      // dropped connection raised while the body is read is itself the answer.
      rethrowDeadline(error);
      if (response.ok || !(error instanceof SyntaxError)) throw error;
    }
    const page =
      response.ok && body?.success === true
        ? parseMilestonePage(body.data)
        : undefined;
    if (page) return page;
    const failure = envelopeError(response, body, fallback);
    throw isUnsupported(failure)
      ? new MilestoneFeedUnsupportedError()
      : failure;
  });
}

/**
 * Runs `read` so that the whole of it, from the credential resolver to the last
 * byte of the body, ends at the deadline or when the caller's signal aborts:
 * the race is over the complete operation, not only the transport. `read`
 * receives the signal that stops the transport; an operation that never
 * settles (a credential resolver that does not return) is abandoned, not
 * awaited.
 */
function withinDeadline<T>(
  url: string,
  deadlineMs: number,
  caller: AbortSignal | undefined,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onCallerAbort: (() => void) | undefined;
  const ended = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new StationRequestTimeoutError(url, deadlineMs, {
        method: 'GET',
        readOnly: true,
      });
      stop.abort(error);
      reject(error);
    }, deadlineMs);
    onCallerAbort = () => {
      stop.abort(caller?.reason);
      reject(caller?.reason);
    };
    if (caller?.aborted) onCallerAbort();
    else caller?.addEventListener('abort', onCallerAbort, { once: true });
  });
  // Whichever loses the race must not surface as an unhandled rejection.
  ended.catch(() => {});
  const operation = read(stop.signal);
  operation.catch(() => {});
  return Promise.race([operation, ended]).finally(() => {
    clearTimeout(timer);
    if (onCallerAbort) caller?.removeEventListener('abort', onCallerAbort);
  });
}

/**
 * Station's answers about who may read. Any of them ends a follow, whatever
 * status carries it: `authentication_unavailable` is a `503`, and asking
 * again does not make the caller someone else.
 */
const AUTHORITY_CODES = new Set([
  'authentication_required',
  'authentication_unavailable',
  'authority_changed',
  'insufficient_scope',
  'person_credential_required',
]);

/** Why a connection failed, as the platform names it on the error or its causes. */
const TRANSPORT_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  // A connection that closes before the promised body is complete.
  'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
]);

/**
 * A failed connection or a connection reset, as `fetch` reports them. The SDK
 * has no class of its own for either: the platform raises a `TypeError`
 * (Node: `fetch failed`, its `cause` naming `ECONNREFUSED`, `ECONNRESET` or
 * another socket error, and `terminated` when the connection drops while the
 * body is read; a browser: `Failed to fetch`, `Load failed`, `NetworkError…`).
 * A `TypeError` with a cause that names no connection error (a redirect the
 * caller's `redirect: 'error'` refused, a certificate) is not one, and neither
 * is a `TypeError` that names none of these.
 */
function isTransportFailure(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false;
  // Where the platform says why (Node), the reason decides: `fetch failed` is
  // also what a refused redirect, a bad certificate or a malformed response is
  // called, and asking again changes none of them.
  let cause: unknown = (error as { cause?: unknown }).cause;
  if (cause !== undefined && cause !== null) {
    for (let depth = 0; depth < 4 && cause; depth += 1) {
      const code = (cause as { code?: unknown }).code;
      if (typeof code === 'string' && TRANSPORT_CODES.has(code)) return true;
      cause = (cause as { cause?: unknown }).cause;
    }
    return false;
  }
  // Where it does not (a browser), the message is all there is.
  return /fetch failed|failed to fetch|load failed|network|terminated/iu.test(
    error.message,
  );
}

/**
 * What a follower does with each error a read can end in. **The default is to
 * end** (and throw the error): only what is listed as retried pauses and asks
 * again, and nothing is asked again without the pause.
 *
 * | Error | Follower |
 * | --- | --- |
 * | the caller's signal aborted, at any point | returns |
 * | a transport failure (`TypeError` whose cause names a socket code; with no cause, `fetch failed`, `terminated` or a browser's wording) | pauses, asks again |
 * | a `TypeError` whose cause names no socket code (a refused redirect, a certificate) | ends |
 * | `StationHttpError` `408`, `429`, or `5xx`, with no authority code | pauses, asks again |
 * | `StationHttpError` with an authority code, whatever its status (`503 authentication_unavailable` too) | ends |
 * | every other `StationHttpError` status (`4xx`, and a `2xx` that is not a page) | ends |
 * | `StationRequestTimeoutError` (the whole read took past its deadline) | ends |
 * | `StationRequestAuthorityError`, at any point, a `5xx` body read included | ends |
 * | `StationCredentialConflictError` | ends |
 * | `MilestoneFeedUnsupportedError` (a `404` with no code) | ends |
 * | a `2xx` body that is not JSON (`SyntaxError`) | ends |
 * | a page with `more` and the cursor it was asked from (`MilestoneFeedProtocolError`) | ends |
 * | any other error | ends |
 */
function retriesFollow(error: unknown): boolean {
  if (error instanceof StationHttpError) {
    if (error.code !== undefined && AUTHORITY_CODES.has(error.code))
      return false;
    return (
      error.status === 408 ||
      error.status === 429 ||
      (error.status >= 500 && error.status <= 599)
    );
  }
  return isTransportFailure(error);
}

/** Station answered a read in a way that cannot be followed: it says more and does not move on. */
export class MilestoneFeedProtocolError extends Error {
  constructor() {
    super(
      'Station answered the milestone read with more to read and the cursor it was asked from, so asking again would read the same page. Update Station.',
    );
    this.name = 'MilestoneFeedProtocolError';
  }
}

const pause = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

export interface MilestoneFollowOptions
  extends Omit<ClientRequestOptions, 'timeoutMs' | 'progressTimeoutMs'> {
  /**
   * How long to wait before asking again after a read that reached the end of
   * the record, or failed in a way worth another try, in milliseconds: an
   * integer from 1000 to 3,600,000. Required: Station does not hold a request
   * open, so how often to ask is the caller's choice.
   */
  intervalMs: number;
  /** Called when a read failed in a way that will be tried again. */
  onRetry?(error: unknown): void;
  /**
   * How long one read may take before the follower ends with
   * `StationRequestTimeoutError`: an integer from 1000 to 30,000, which is
   * also the default. It can shorten the deadline and cannot lengthen it.
   */
  readTimeoutMs?: number;
}

/**
 * Follow the feed: read, and when a page comes back without `more`, wait
 * `intervalMs` and read again from the cursor it returned. A page with more
 * is followed by the next read at once. It is a loop of `listMilestones`, not
 * a stream, and Station holds nothing between its reads. Every read has a
 * 30 s deadline, also with a `signal`.
 *
 * It yields each page that carries milestones, oldest first, and ends by
 * returning when `opts.signal` aborts, or by throwing the error of a read
 * that asking again would not change. Only a transport failure, `408`, `429`
 * and `5xx` that is not an authority answer are asked again, after the pause
 * (see `retriesFollow` for each error). A page with `more` that returns the
 * cursor it was asked from ends the follow with `MilestoneFeedProtocolError`.
 * The options are read once, when this is called.
 *
 * It throws a `RangeError`, at the call, for an `intervalMs` that is not an
 * integer from 1000 to 3,600,000 (a timer longer than that does not wait as
 * long as it says).
 */
export function followMilestones(
  apiBase: string,
  request: MilestoneQuery,
  opts: MilestoneFollowOptions,
): AsyncGenerator<MilestonePage, void, void> {
  // Read once, now, and validated as read: a later change to the caller's
  // object, or an option that answers differently the second time it is read,
  // does not reach the loop (the generator body does not run until the first
  // `next()`).
  const options: MilestoneFollowOptions = {
    ...opts,
    ...(opts.headers ? { headers: { ...opts.headers } } : {}),
    ...(opts.requestScope ? { requestScope: { ...opts.requestScope } } : {}),
  };
  const { intervalMs, readTimeoutMs } = options;
  if (
    readTimeoutMs !== undefined &&
    (!Number.isInteger(readTimeoutMs) ||
      readTimeoutMs < 1_000 ||
      readTimeoutMs > MILESTONE_READ_DEADLINE_MS)
  )
    throw new RangeError(
      `followMilestones needs readTimeoutMs to be a whole number from 1000 to ${MILESTONE_READ_DEADLINE_MS}.`,
    );
  if (
    !Number.isInteger(intervalMs) ||
    intervalMs < MILESTONE_FOLLOW_MIN_INTERVAL_MS ||
    intervalMs > MILESTONE_FOLLOW_MAX_INTERVAL_MS
  )
    throw new RangeError(
      `followMilestones needs intervalMs to be a whole number from ${MILESTONE_FOLLOW_MIN_INTERVAL_MS} to ${MILESTONE_FOLLOW_MAX_INTERVAL_MS}, because Station answers each read at once and holds nothing open.`,
    );
  return follow(apiBase, { ...request }, options);
}

async function* follow(
  apiBase: string,
  request: MilestoneQuery,
  opts: MilestoneFollowOptions,
): AsyncGenerator<MilestonePage, void, void> {
  const { intervalMs, onRetry, readTimeoutMs, ...requestOptions } = opts;
  const { signal } = requestOptions;
  let after = request.after;
  while (!signal?.aborted) {
    let page: MilestonePage;
    try {
      page = await listMilestones(
        apiBase,
        { ...request, ...(after !== undefined ? { after } : {}) },
        {
          ...requestOptions,
          timeoutMs: readTimeoutMs ?? MILESTONE_READ_DEADLINE_MS,
        },
      );
    } catch (error) {
      if (signal?.aborted) return;
      if (!retriesFollow(error)) throw error;
      onRetry?.(error);
      await pause(intervalMs, signal);
      continue;
    }
    // A page that says more and stays where it was asked from made no
    // progress: asking again at once would read it again, without end.
    if (page.more && after !== undefined && page.cursor === after)
      throw new MilestoneFeedProtocolError();
    after = page.cursor;
    if (page.milestones.length > 0) yield page;
    if (!page.more) await pause(intervalMs, signal);
  }
}
