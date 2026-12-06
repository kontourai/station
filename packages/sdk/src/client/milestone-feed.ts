/**
 * #5868: the milestone feed for a person's own credential — one bounded,
 * in-memory list of the moments a follower of several chats waits for (a
 * turn ended, a person is needed, a scheduled run settled), read by poll
 * instead of polling each chat. Ids and times only.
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
  /** Only this Project's chats; a Project the person may not view is not found. */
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

/** Station refused, and would refuse the same request again. */
const isRefusal = (error: unknown): boolean =>
  error instanceof MilestoneFeedUnsupportedError ||
  (error instanceof StationHttpError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429);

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
  /** How long each poll asks Station to hold it; at most, and by default, 50 000 ms. */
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
 *   found, the credential is no longer accepted, the host predates the
 *   feed);
 * - it returns when `opts.signal` aborts.
 *
 * A poll that fails in transit (the network, a timeout, `429`, a `5xx`) is
 * tried again after a pause that grows to thirty seconds.
 */
export async function* pollMilestones(
  apiBase: string,
  request: MilestoneQuery = {},
  opts: MilestonePollOptions = {},
): AsyncGenerator<MilestonePage, void, void> {
  const { waitMs = MILESTONE_WAIT_MAX_MS, onRetry, ...requestOptions } = opts;
  const { signal } = requestOptions;
  let after = request.after;
  let retryMs = RETRY_FIRST_MS;
  while (!signal?.aborted) {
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
    if (page.milestones.length === 0 && !page.missed) continue;
    yield page;
    if (page.missed) return;
  }
}
