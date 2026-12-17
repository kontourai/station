import type {
  IPullRequestProvider,
  PullRequest,
  PullRequestReference,
  PullRequestRepositoryContext,
  PullRequestResult,
} from '@kontourai/station-contracts/pull-request-provider';

/** Recent pull requests a `#` menu lists before anything is typed. */
export const PULL_REQUEST_REFERENCE_RECENT_LIMIT = 50;
/** Pull requests a search returns. */
export const PULL_REQUEST_REFERENCE_SEARCH_LIMIT = 20;
/** Longest search the route forwards to a forge. */
export const PULL_REQUEST_REFERENCE_SEARCH_MAX = 100;
/** How long one answer is reused: long enough for a burst of keystrokes. */
export const PULL_REQUEST_REFERENCE_TTL_MS = 30_000;
/** Distinct reads remembered at once; the oldest is forgotten first. */
export const PULL_REQUEST_REFERENCE_MAX_ENTRIES = 64;
const MAX_TITLE = 300;

type ReferenceRead =
  | { available: true; pullRequests: PullRequestReference[] }
  | { available: false; reason: string };

interface Entry {
  storedAt?: number;
  promise: Promise<ReferenceRead>;
}

function project(
  provider: IPullRequestProvider,
  host: string,
  context: PullRequestRepositoryContext,
  pullRequest: PullRequest,
): PullRequestReference | null {
  if (!/^[1-9]\d{0,9}$/.test(pullRequest.ref)) return null;
  if (!/^https?:\/\//i.test(pullRequest.url)) return null;
  return {
    provider: provider.id,
    host,
    repository: {
      owner: context.repository.owner,
      name: context.repository.name,
    },
    ref: pullRequest.ref,
    title: pullRequest.title.slice(0, MAX_TITLE),
    state: pullRequest.state,
    url: pullRequest.url,
    ...(pullRequest.draft === true ? { draft: true } : {}),
    ...(pullRequest.author?.login ? { author: pullRequest.author.login } : {}),
  };
}

/**
 * Bounded, briefly cached forge reads behind the composer's `#` menu. The
 * cache holds only a forge's answer for one repository: the route admits the
 * request (principal, Project, Session, preview) before it asks, so a hit
 * never stands in for admission. Concurrent identical reads share one call;
 * an unavailable or failed read is shared only while in flight, then
 * forgotten, so the next keystroke asks again.
 */
export class PullRequestReferenceReads {
  private readonly entries = new Map<string, Entry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(
    options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {},
  ) {
    this.ttlMs = options.ttlMs ?? PULL_REQUEST_REFERENCE_TTL_MS;
    this.maxEntries = options.maxEntries ?? PULL_REQUEST_REFERENCE_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  /** The repository's recent pull requests, any state, newest first. */
  recent(
    provider: IPullRequestProvider,
    context: PullRequestRepositoryContext,
  ): Promise<ReferenceRead> {
    return this.read(provider, context, ['recent'], () =>
      provider.listPullRequestReferences
        ? provider.listPullRequestReferences(context, {
            limit: PULL_REQUEST_REFERENCE_RECENT_LIMIT,
          })
        : provider.listPullRequests(context, {
            state: 'ALL',
            limit: PULL_REQUEST_REFERENCE_RECENT_LIMIT,
          }),
    );
  }

  /** Pull requests matching `search`; undefined when the provider cannot search. */
  search(
    provider: IPullRequestProvider,
    context: PullRequestRepositoryContext,
    search: string,
  ): Promise<ReferenceRead> | undefined {
    const list = provider.listPullRequestReferences?.bind(provider);
    if (!list) return undefined;
    return this.read(provider, context, ['search', search.toLowerCase()], () =>
      list(context, { search, limit: PULL_REQUEST_REFERENCE_SEARCH_LIMIT }),
    );
  }

  /**
   * One pull request by number: served from a remembered recent list when it
   * is there, else one detail read. A number the forge does not answer is an
   * empty list, not a failure.
   */
  async exact(
    provider: IPullRequestProvider,
    context: PullRequestRepositoryContext,
    ref: string,
  ): Promise<ReferenceRead> {
    const recent = this.entries.get(this.key(provider, context, ['recent']));
    if (recent?.storedAt !== undefined && this.fresh(recent)) {
      const listed = await recent.promise;
      const match = listed.available
        ? listed.pullRequests.find((candidate) => candidate.ref === ref)
        : undefined;
      if (match) return { available: true, pullRequests: [match] };
    }
    const read = await this.read(provider, context, ['ref', ref], async () => {
      const result = await provider.getPullRequest(context, ref);
      return { ...result, data: result.data ? [result.data] : undefined };
    });
    // The forge answers an unknown number the way it answers a failed read,
    // and neither is remembered; the menu says it found no such number.
    return read.available ? read : { available: true, pullRequests: [] };
  }

  private key(
    provider: IPullRequestProvider,
    context: PullRequestRepositoryContext,
    parts: string[],
  ) {
    return JSON.stringify([
      provider.id,
      provider.getHost(context).toLowerCase(),
      context.repository.owner.toLowerCase(),
      context.repository.name.toLowerCase(),
      ...parts,
    ]);
  }

  private fresh(entry: Entry) {
    return (
      entry.storedAt === undefined || this.now() - entry.storedAt < this.ttlMs
    );
  }

  private read(
    provider: IPullRequestProvider,
    context: PullRequestRepositoryContext,
    parts: string[],
    load: () => Promise<PullRequestResult<PullRequest[]>>,
  ): Promise<ReferenceRead> {
    const key = this.key(provider, context, parts);
    const hit = this.entries.get(key);
    if (hit && this.fresh(hit)) return hit.promise;
    if (hit) this.entries.delete(key);
    const host = provider.getHost(context).toLowerCase();
    const entry = {} as Entry;
    entry.promise = Promise.resolve()
      .then(load)
      .then(
        (result): ReferenceRead => {
          if (!result.available || !Array.isArray(result.data)) {
            if (this.entries.get(key) === entry) this.entries.delete(key);
            return {
              available: false,
              reason: result.reason ?? 'The forge did not list pull requests.',
            };
          }
          const pullRequests = result.data.flatMap((pullRequest) => {
            const reference = project(provider, host, context, pullRequest);
            return reference ? [reference] : [];
          });
          if (this.entries.get(key) === entry) entry.storedAt = this.now();
          return { available: true, pullRequests };
        },
        (): ReferenceRead => {
          if (this.entries.get(key) === entry) this.entries.delete(key);
          return {
            available: false,
            reason: 'The forge read failed.',
          };
        },
      );
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return entry.promise;
  }
}
