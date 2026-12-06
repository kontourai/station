/**
 * #5868: the milestone feed for the Station operator's own credential — one
 * bounded, in-memory list of the moments they wait for across their chats (a
 * turn ended, a chat needs a person, pull request feedback is waiting), read
 * by poll instead of polling each chat. Ids and times only.
 *
 * The feed sits behind the `milestone-feed` Feature Preview. While it is off
 * the route answers `feature_preview_disabled` (a `StationHttpError` with
 * its `previewId`); a Station that predates the feed answers an uncoded 404,
 * reported as `MilestoneFeedUnsupportedError`.
 */

import {
  MILESTONE_WAIT_MAX_MS,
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
  /** The cursor a previous page returned; omit to read what is held. */
  after?: string;
  /** Only this Project's chats; a slug that names no Project is not found. */
  projectSlug?: string;
}

export interface MilestonePollQuery extends MilestoneQuery {
  limit?: number;
  /**
   * Hold the request open this long for the next milestone (at most 50 000
   * ms). Pass a longer request deadline in `opts.timeoutMs`.
   */
  waitMs?: number;
}

function query(values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined) params.set(key, String(value));
  return params.size ? `?${params}` : '';
}

/**
 * `GET /api/orchestration/milestones` — one page of the milestones the
 * person may read after `after`, oldest first. `missed` on the page means
 * the cursor is not one this feed can continue from, or the reader fell
 * behind what the feed holds.
 */
export async function readMilestones(
  apiBase: string,
  request: MilestonePollQuery = {},
  opts?: ClientRequestOptions,
): Promise<MilestonePage> {
  const fallback = 'Failed to read milestones';
  const response = await getJson(
    `${apiBase}${MILESTONES_API}${query({
      after: request.after,
      limit: request.limit,
      waitMs: request.waitMs,
      projectSlug: request.projectSlug,
    })}`,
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

/** How long one poll may take beyond the time it asks Station to hold it. */
const POLL_GRACE_MS = 15_000;
/** The pause before polling again after a poll that failed in transit. */
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/**
 * The least time from the start of one poll to the start of the next when a
 * poll comes back empty. A Station that holds polls takes far longer than
 * this; one that answers at once is asked once a second, not in a spin.
 */
const EMPTY_PACE_MS = 1_000;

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

export interface MilestonePollOptions
  extends Omit<ClientRequestOptions, 'timeoutMs'> {
  /**
   * How long each poll asks Station to hold it: more than 0 and at most, and
   * by default, 50 000 ms. Following is a held poll, so zero is refused; for
   * one page without waiting, call `readMilestones`.
   */
  waitMs?: number;
  /** Called when a poll failed in transit and will be tried again. */
  onRetry?(error: unknown): void;
}

/**
 * Follow the feed by polling: each poll is held open by Station until a
 * milestone arrives, and the next one continues from the cursor the last
 * returned. It is a loop of `readMilestones`, not a stream.
 *
 * It yields one page at a time, and only pages that carry something: one or
 * more milestones, or `missed`. It ends in one of three ways:
 *
 * - it returns after yielding a page with `missed`: milestones were lost, so
 *   it does not carry on as though they were not. To carry on, call it again
 *   with that page's `cursor`;
 * - it throws when Station refuses (the preview is off, the Project is not
 *   found, the host predates the feed), and on any answer about who may
 *   read, a `503` `authentication_unavailable` included;
 * - it returns when `opts.signal` aborts.
 *
 * A poll that fails in transit (the network, a timeout, `429`, any other
 * `5xx`) is tried again after a pause that grows to thirty seconds. A poll
 * that comes back empty sooner than a second after it began waits out the
 * second, so a Station that does not hold polls is not asked in a spin.
 *
 * It throws a `RangeError`, at the call, for a `waitMs` that is not more
 * than zero.
 */
export function pollMilestones(
  apiBase: string,
  request: MilestoneQuery = {},
  opts: MilestonePollOptions = {},
): AsyncGenerator<MilestonePage, void, void> {
  const waitMs = opts.waitMs ?? MILESTONE_WAIT_MAX_MS;
  if (!Number.isFinite(waitMs) || waitMs <= 0)
    throw new RangeError(
      'pollMilestones holds each poll open, so waitMs must be more than 0. Use readMilestones to read one page without waiting.',
    );
  return follow(apiBase, request, { ...opts, waitMs });
}

async function* follow(
  apiBase: string,
  request: MilestoneQuery,
  opts: MilestonePollOptions & { waitMs: number },
): AsyncGenerator<MilestonePage, void, void> {
  const { waitMs, onRetry, ...requestOptions } = opts;
  const { signal } = requestOptions;
  let after = request.after;
  let retryMs = RETRY_FIRST_MS;
  while (!signal?.aborted) {
    const began = Date.now();
    let page: MilestonePage;
    try {
      page = await readMilestones(
        apiBase,
        {
          waitMs,
          ...(after !== undefined ? { after } : {}),
          ...(request.projectSlug !== undefined
            ? { projectSlug: request.projectSlug }
            : {}),
        },
        { ...requestOptions, timeoutMs: waitMs + POLL_GRACE_MS },
      );
    } catch (error) {
      if (signal?.aborted) return;
      if (isRefusal(error)) throw error;
      onRetry?.(error);
      await pause(retryMs, signal);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      continue;
    }
    retryMs = RETRY_FIRST_MS;
    after = page.cursor;
    if (page.milestones.length === 0 && !page.missed) {
      const left = EMPTY_PACE_MS - (Date.now() - began);
      if (left > 0) await pause(left, signal);
      continue;
    }
    yield page;
    if (page.missed) return;
  }
}
