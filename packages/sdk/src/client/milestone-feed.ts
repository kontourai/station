/**
 * #5868: the milestone feed for the Station operator's own credential: a read
 * you repeat to learn which of your chats ended a turn or need a person,
 * instead of asking each chat. Ids and times only.
 *
 * `listMilestones` is one read, answered at once. `followMilestones` is a
 * client loop over it: it asks, pauses when it has reached the end of the
 * record, and asks again. Station holds nothing between the reads.
 *
 * The feed sits behind the `milestone-feed` Feature Preview. While it is off
 * the route answers `feature_preview_disabled` (a `StationHttpError` with
 * its `previewId`); a Station that predates the feed answers an uncoded 404,
 * reported as `MilestoneFeedUnsupportedError`.
 */

import {
  MILESTONE_FOLLOW_MIN_INTERVAL_MS,
  type MilestonePage,
  parseMilestonePage,
} from '@kontourai/station-contracts/milestone-feed';
import { envelopeError, StationHttpError } from './api-error-message';
import { type ClientRequestOptions, getJson } from './http';
import { rethrowDeadline } from './request-deadline';

const MILESTONES_API = '/api/orchestration/milestones';

/** The host does not serve the milestone feed (it predates it). */
export class MilestoneFeedUnsupportedError extends Error {
  constructor() {
    super(
      'This Station does not serve the milestone feed. Update Station to use it.',
    );
    this.name = 'MilestoneFeedUnsupportedError';
  }
}

/** An uncoded 404 is a host with no such route; every refusal of ours has a code. */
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
 * so asking again at once may find more.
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
    opts,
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

/** Station refused, and would refuse the same request again. */
const isRefusal = (error: unknown): boolean =>
  error instanceof MilestoneFeedUnsupportedError ||
  (error instanceof StationHttpError &&
    ((error.code !== undefined && AUTHORITY_CODES.has(error.code)) ||
      error.status === 401 ||
      error.status === 403 ||
      (error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 429)));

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

export interface MilestoneFollowOptions extends ClientRequestOptions {
  /**
   * How long to wait before asking again after a read that reached the end of
   * the record, in milliseconds: at least 1000. Required: Station does not
   * hold a request open, so how often to ask is the caller's choice.
   */
  intervalMs: number;
  /** Called when a read failed in transit and will be tried again. */
  onRetry?(error: unknown): void;
}

/**
 * Follow the feed: read, and when a page comes back without `more`, wait
 * `intervalMs` and read again from the cursor it returned. A page with more
 * is followed by the next read at once. It is a loop of `listMilestones`, not
 * a stream, and Station holds nothing between its reads.
 *
 * It yields each page that carries milestones, oldest first, and ends in one
 * of two ways:
 *
 * - it throws when Station refuses and would refuse again: any answer about
 *   who may read (401, 403, a 503 `authentication_unavailable`), the preview
 *   being off (404), a Project that is not found, a cursor Station did not
 *   give (400), or a host that predates the feed;
 * - it returns when `opts.signal` aborts.
 *
 * A read that fails in transit (the network, a timeout, `429`, any other
 * `5xx`) is tried again after the interval.
 *
 * It throws a `RangeError`, at the call, for an `intervalMs` that is not a
 * number of at least 1000.
 */
export function followMilestones(
  apiBase: string,
  request: MilestoneQuery,
  opts: MilestoneFollowOptions,
): AsyncGenerator<MilestonePage, void, void> {
  const { intervalMs } = opts;
  if (
    !Number.isFinite(intervalMs) ||
    intervalMs < MILESTONE_FOLLOW_MIN_INTERVAL_MS
  )
    throw new RangeError(
      `followMilestones needs intervalMs of at least ${MILESTONE_FOLLOW_MIN_INTERVAL_MS}, because Station answers each read at once and holds nothing open.`,
    );
  return follow(apiBase, request, opts);
}

async function* follow(
  apiBase: string,
  request: MilestoneQuery,
  opts: MilestoneFollowOptions,
): AsyncGenerator<MilestonePage, void, void> {
  const { intervalMs, onRetry, ...requestOptions } = opts;
  const { signal } = requestOptions;
  let after = request.after;
  while (!signal?.aborted) {
    let page: MilestonePage;
    try {
      page = await listMilestones(
        apiBase,
        { ...request, ...(after !== undefined ? { after } : {}) },
        requestOptions,
      );
    } catch (error) {
      if (signal?.aborted) return;
      if (isRefusal(error)) throw error;
      onRetry?.(error);
      await pause(intervalMs, signal);
      continue;
    }
    after = page.cursor;
    if (page.milestones.length > 0) yield page;
    if (!page.more) await pause(intervalMs, signal);
  }
}
