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
import {
  type ClientRequestOptions,
  getJson,
  StationRequestAuthorityError,
} from './http';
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
 * so asking again at once may find more. A read that does not answer in
 * 30 seconds fails with `StationRequestTimeoutError`, unless the caller gives
 * `opts.timeoutMs`.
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
  const response = await getJson(
    `${apiBase}${MILESTONES_API}/${encodeURIComponent(request.projectSlug)}${params.size ? `?${params}` : ''}`,
    { ...opts, timeoutMs: opts?.timeoutMs ?? MILESTONE_READ_DEADLINE_MS },
  );
  let body: { success?: boolean; data?: unknown } | undefined;
  try {
    body = (await response.json()) as typeof body;
  } catch (error) {
    rethrowDeadline(error);
    if (response.ok) throw error;
  }
  const page =
    response.ok && body?.success === true
      ? parseMilestonePage(body.data)
      : undefined;
  if (page) return page;
  const failure = envelopeError(response, body, fallback);
  throw isUnsupported(failure) ? new MilestoneFeedUnsupportedError() : failure;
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

/**
 * What a follower does with each error a read can end in. It ends (and the
 * error is thrown) on everything that asking again would not change; it
 * pauses and asks again on the rest. Nothing is asked again without the pause.
 *
 * | Error | Follower |
 * | --- | --- |
 * | the caller's signal aborted | returns |
 * | `StationRequestTimeoutError` (the 30 s deadline) | ends |
 * | `StationRequestAuthorityError` (a stale request scope) | ends |
 * | `MilestoneFeedUnsupportedError` (a `404` with no code) | ends |
 * | `StationHttpError` with an authority code | ends |
 * | `StationHttpError` `4xx`, but `408` and `429` | ends |
 * | `StationHttpError` below `400` (a success that is not a page) | ends |
 * | `StationHttpError` `408`, `429`, `5xx` | pauses, asks again |
 * | anything else (the network) | pauses, asks again |
 */
function endsFollow(error: unknown): boolean {
  if (
    error instanceof StationRequestTimeoutError ||
    error instanceof StationRequestAuthorityError ||
    error instanceof MilestoneFeedUnsupportedError
  )
    return true;
  if (!(error instanceof StationHttpError)) return false;
  if (error.code !== undefined && AUTHORITY_CODES.has(error.code)) return true;
  if (error.status < 400) return true;
  return error.status < 500 && error.status !== 408 && error.status !== 429;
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
  extends Omit<ClientRequestOptions, 'timeoutMs'> {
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
   * `StationRequestTimeoutError`: an integer from 1000 to 300,000, 30,000 by
   * default.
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
 * that asking again would not change (see `endsFollow` for each error).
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
  const { intervalMs, readTimeoutMs } = opts;
  if (
    readTimeoutMs !== undefined &&
    (!Number.isInteger(readTimeoutMs) ||
      readTimeoutMs < 1_000 ||
      readTimeoutMs > 300_000)
  )
    throw new RangeError(
      'followMilestones needs readTimeoutMs to be a whole number from 1000 to 300000.',
    );
  if (
    !Number.isInteger(intervalMs) ||
    intervalMs < MILESTONE_FOLLOW_MIN_INTERVAL_MS ||
    intervalMs > MILESTONE_FOLLOW_MAX_INTERVAL_MS
  )
    throw new RangeError(
      `followMilestones needs intervalMs to be a whole number from ${MILESTONE_FOLLOW_MIN_INTERVAL_MS} to ${MILESTONE_FOLLOW_MAX_INTERVAL_MS}, because Station answers each read at once and holds nothing open.`,
    );
  return follow(apiBase, request, opts);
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
      if (endsFollow(error)) throw error;
      onRetry?.(error);
      await pause(intervalMs, signal);
      continue;
    }
    after = page.cursor;
    if (page.milestones.length > 0) yield page;
    if (!page.more) await pause(intervalMs, signal);
  }
}
