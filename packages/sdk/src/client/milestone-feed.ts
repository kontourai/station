/**
 * #5868: the milestone feed for a person's own credential — one bounded,
 * in-memory list of the moments a follower of several chats waits for (a
 * turn ended, a person is needed, a scheduled run settled), read by poll or
 * by stream instead of polling each chat. Ids and times only.
 *
 * The feed sits behind the `milestone-feed` Feature Preview. While it is off
 * the routes answer `feature_preview_disabled` (a `StationHttpError` with
 * its `previewId`); a Station that predates the feed answers an uncoded 404,
 * reported as `MilestoneFeedUnsupportedError`.
 */

import {
  type Milestone,
  type MilestonePage,
  type MilestonesMissed,
  parseMilestone,
  parseMilestonePage,
  parseMilestonesMissed,
} from '@kontourai/station-contracts/milestone-feed';
import { envelopeError, StationHttpError } from './api-error-message';
import {
  type ClientRequestOptions,
  type FetchSseConnection,
  type FetchSseOptions,
  fetchSSE,
  getJson,
} from './http';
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
  /** The cursor a previous page or frame returned; omit to read what is held. */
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
 * Station restarted or the reader fell behind what the feed holds.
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

export interface MilestoneStreamHandlers {
  onMilestone(milestone: Milestone): void;
  /**
   * Milestones were missed. The stream reconnects by itself and carries on
   * from the earliest milestone still held.
   */
  onMissed?(missed: MilestonesMissed): void;
  /** A connection attempt failed; the stream is reconnecting. */
  onError?(error: unknown): void;
  /**
   * The Station refused and will keep refusing (the preview is off, the
   * Project is not found, the credential is not accepted, the host predates
   * the feed). The stream has stopped; `error` says why.
   */
  onRefused?(error: unknown): void;
}

/** A followed feed: `close` ends it, `completed` settles once it has ended. */
export interface MilestoneStream {
  close(): void;
  readonly completed: Promise<void>;
}

const isRefusal = (error: unknown): error is StationHttpError =>
  error instanceof StationHttpError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 408 &&
  error.status !== 429;

/**
 * `GET /api/orchestration/milestones/stream` — follow the feed. The
 * connection resumes from the last frame it received after a drop, and stops
 * by itself when the Station refuses it.
 */
export function streamMilestones(
  apiBase: string,
  request: MilestoneQuery,
  handlers: MilestoneStreamHandlers,
  opts?: Omit<FetchSseOptions, 'onMessage' | 'onError' | 'initialLastEventId'>,
): MilestoneStream {
  let connection: FetchSseConnection | undefined;
  let closed = false;
  let refused: Promise<void> | undefined;
  const close = () => {
    closed = true;
    connection?.close();
  };
  connection = fetchSSE(
    `${apiBase}${MILESTONES_API}/stream${query({ projectSlug: request.projectSlug })}`,
    {
      ...opts,
      ...(request.after ? { initialLastEventId: request.after } : {}),
      onMessage: (message) => {
        if (message.event !== 'milestone' && message.event !== 'missed') return;
        let value: unknown;
        try {
          value = JSON.parse(message.data);
        } catch {
          return false;
        }
        if (message.event === 'missed') {
          const missed = parseMilestonesMissed(value);
          if (missed) handlers.onMissed?.(missed);
          return missed !== undefined;
        }
        const milestone = parseMilestone(value);
        if (milestone) handlers.onMilestone(milestone);
        return milestone !== undefined;
      },
      onError: (error) => {
        if (closed) return;
        if (!isRefusal(error)) {
          handlers.onError?.(error);
          return;
        }
        // A refused stream's body is left unread, so its status is all the
        // stream knows. The poll route reads its refusal: ask it once why.
        close();
        refused = readMilestones(
          apiBase,
          { limit: 1, projectSlug: request.projectSlug },
          {
            ...(opts?.requestScope ? { requestScope: opts.requestScope } : {}),
            ...(opts?.headers ? { headers: opts.headers } : {}),
          },
        )
          .then(
            () => error,
            (reason: unknown) => reason,
          )
          .then((reason) => handlers.onRefused?.(reason));
      },
    },
  );
  if (closed) connection.close();
  return { close, completed: connection.completed.then(() => refused) };
}
