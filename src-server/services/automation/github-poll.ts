/**
 * The `github-poll` Automation source (epic kontourai/station#3439, owner
 * decision 1): Station polls GitHub for completed workflow runs, so it needs
 * no public ingress.
 *
 * It has no timer of its own. The built-in scheduler calls {@link poll} on
 * its existing minute tick, and each source's own interval
 * (`pollIntervalMs`) is enforced here from the ledger's poll state, so a
 * restart neither re-polls early nor loses its place. GitHub is read through
 * the external monitor's REST transport and secret-binding credential path
 * (`listGitHubWorkflowRuns`). Telltale (`@kontourai/telltale`) owns the
 * rest of the intake: `githubPollStep` decides which runs are in the window
 * and where the cursor goes, and `normalizeGitHubWorkflowRun` checks each run.
 *
 * Observe-only (slice S2): each run is normalized, deduped, matched and
 * recorded; nothing is started.
 *
 * The cursor tracks coverage, including after a partial look. Fresh valid
 * runs can appear behind it; the ledger dedupes them by run and attempt.
 * Only refusals older than the cursor minus {@link CURSOR_OVERLAP_MS} are skipped.
 */

import {
  AUTOMATION_EXECUTION_LIMITS,
  type AutomationEvent,
  type AutomationEventType,
  type AutomationPollOutcome,
  type AutomationPollRecord,
  type AutomationPollStream,
  type AutomationRefusalReason,
  type AutomationRule,
  type AutomationSource,
  armedAutomationPollStreams,
  GITHUB_NEW_ITEM_EVENTS,
  type GitHubNewItemEventType,
  type GitHubNewItemResource,
  type GitHubPollAutomationSource,
  isGitHubNewItemEventType,
} from '@kontourai/station-contracts/automation';
import {
  type GitHubCreatedPollCursor,
  type GitHubItemListing,
  githubCreatedCursorAfter,
  githubCreatedPollStep,
  githubPollStep,
  listGitHubIssues,
  listGitHubPullRequests,
} from '@kontourai/telltale';
import { errorMessage } from '../../utils/error-message.js';
import type { Logger } from '../../utils/logger.js';
import type {
  FeaturePreviewRegistry,
  FeaturePreviewSelector,
} from '../feature-previews/feature-preview-registry.js';
import { settleRetiredPreviewChoice } from '../feature-previews/retired-preview-choices.js';
import {
  type GitHubWorkflowRunListing,
  listGitHubWorkflowRuns,
  withGitHubCredential,
} from '../scheduling/external-monitor.js';
import type { IntegrationSecretResolver } from '../secrets/secret-binding-administration.js';
import {
  recordAutomationEvent,
  recordAutomationRefusal,
} from './automation-intake.js';
import { automationConfigurationFingerprint } from './automation-intent.js';
import type {
  AutomationLedger,
  CreatedPollOutcome,
  SharedAutomationLedger,
  WorkflowPollOutcome,
} from './automation-ledger.js';
import type { AutomationStore } from './automation-store.js';
import {
  githubAutomationEvent,
  WORKFLOW_RUN_COMPLETED,
  workflowRunNormalization,
} from './github-workflow-run.js';

/** Overlap retained when filtering refusals behind the coverage cursor. */
export { CURSOR_OVERLAP_MS } from '@kontourai/telltale';

/** Runs requested per listing; one page, never paginated. */
const GITHUB_POLL_RUNS_PER_PAGE = 20;
/** Above this many pinned workflow files, one repository-wide listing is cheaper. */
const MAX_POLLED_WORKFLOW_FILES = 4;
const WORKFLOW_PATH = /^\.github\/workflows\/([A-Za-z0-9_.-]{1,100}\.ya?ml)$/;

const ITEM_LISTERS: Readonly<
  Record<
    GitHubNewItemResource,
    (
      input: Parameters<typeof listGitHubIssues>[0],
    ) => Promise<GitHubItemListing>
  >
> = { issue: listGitHubIssues, pull_request: listGitHubPullRequests };

/** One stream per new item type, from the contract's table. */
const CREATED_STREAMS = (
  Object.keys(GITHUB_NEW_ITEM_EVENTS) as GitHubNewItemEventType[]
).map((type) => {
  const { resource } = GITHUB_NEW_ITEM_EVENTS[type];
  return { type, resource, list: ITEM_LISTERS[resource] };
});
type CreatedStream = (typeof CREATED_STREAMS)[number];

const ANONYMOUS_ITEM_POLL_INTERVAL_MS = 15 * 60_000;

/**
 * How long a stream waits after its last look, from the source's current
 * settings: its interval, and at least 15 minutes for a new item stream
 * without a credential. A changed interval applies at once.
 */
function pollStreamSpacingMs(
  source: GitHubPollAutomationSource,
  stream: AutomationPollStream,
): number {
  const interval =
    source.pollIntervalMs ?? AUTOMATION_EXECUTION_LIMITS.defaultPollIntervalMs;
  return stream === 'workflow_run' || source.credentialSecretBinding
    ? interval
    : Math.max(interval, ANONYMOUS_ITEM_POLL_INTERVAL_MS);
}

/**
 * What a GitHub 403, 404 or 429 says, read in Station's own fetch wrapper
 * because Telltale's item listings answer each `unavailable`. GitHub
 * documents a used-up allowance as 403 or 429 with `x-ratelimit-remaining: 0`
 * (wait for `x-ratelimit-reset`, epoch seconds) or with `retry-after`
 * (whole seconds); a secondary limit can come as a 403 with neither header
 * and only its message ("secondary rate limit", or the older "abuse
 * detection mechanism"). Any other 403 is `forbidden`. A 429 is always a rate
 * limit. A 404 is `not_found`: GitHub answers it both for a repository that
 * does not exist and for one the credential cannot see. Undefined for every
 * other status.
 */
type GitHubRefusal =
  | Readonly<{ reason: 'rate_limited'; retryAt?: number }>
  | Readonly<{ reason: 'forbidden' }>
  | Readonly<{ reason: 'not_found' }>;

const MAX_REFUSAL_BODY_CHARS = 4_096;

/** However long GitHub asks for, a stream waits at most this long. */
const GITHUB_RATE_LIMIT_MAX_WAIT_MS = 60 * 60_000;

const RATE_LIMIT_MESSAGE = /rate limit|abuse detection/i;

/** A header of whole, non-negative seconds; anything else is no answer. */
function headerSeconds(value: string | null): number | undefined {
  const text = value?.trim();
  return text && /^\d+$/.test(text) ? Number(text) : undefined;
}

async function githubRefusal(
  response: Response,
  now: number,
): Promise<GitHubRefusal | undefined> {
  if (response.status === 404) return { reason: 'not_found' };
  if (response.status !== 403 && response.status !== 429) return undefined;
  const capped = (retryAt: number): GitHubRefusal => ({
    reason: 'rate_limited',
    retryAt: Math.min(retryAt, now + GITHUB_RATE_LIMIT_MAX_WAIT_MS),
  });
  const headers = response.headers;
  const retryAfter = headerSeconds(headers.get('retry-after'));
  if (retryAfter !== undefined) return capped(now + retryAfter * 1000);
  if (headers.get('x-ratelimit-remaining')?.trim() === '0') {
    const reset = headerSeconds(headers.get('x-ratelimit-reset'));
    return reset !== undefined && reset > 0
      ? capped(reset * 1000)
      : { reason: 'rate_limited' };
  }
  if (response.status === 429) return { reason: 'rate_limited' };
  let message = '';
  try {
    message = (await response.clone().text()).slice(0, MAX_REFUSAL_BODY_CHARS);
  } catch {
    message = '';
  }
  return RATE_LIMIT_MESSAGE.test(message)
    ? { reason: 'rate_limited' }
    : { reason: 'forbidden' };
}

/**
 * The poll records with each stream's next look, worked out from the
 * current configuration as the poller decides it. A stopped stream, or a
 * source no longer configured, has none.
 */
export function withNextPollTimes(
  polls: readonly AutomationPollRecord[],
  sources: readonly AutomationSource[],
): AutomationPollRecord[] {
  return polls.map((poll) => {
    const source = sources.find(
      (entry): entry is GitHubPollAutomationSource =>
        entry.id === poll.sourceId && entry.kind === 'github-poll',
    );
    if (!source || !poll.streams) return poll;
    return {
      ...poll,
      streams: poll.streams.map((stream) =>
        stream.reason === 'invalid_cursor' ||
        stream.reason === 'repository_changed'
          ? stream
          : {
              ...stream,
              // A rate-limited stream also waits for GitHub's reset.
              nextDueAt: new Date(
                Math.max(
                  Date.parse(stream.lastPolledAt) +
                    pollStreamSpacingMs(source, stream.stream),
                  stream.retryAt ? Date.parse(stream.retryAt) : 0,
                ),
              ).toISOString(),
            },
      ),
    };
  });
}

/**
 * How far an item's `created_at` may be ahead of Station's clock and still
 * wait for it (`not_yet`). Beyond this the item is refused and the stream
 * moves on, so a wildly wrong date cannot stop the stream.
 */
export const FUTURE_ITEM_SKEW_MS = 10 * 60_000;

/** New issue and pull request triggers poll wherever observations run. */
export function githubNewItemsEnabled(
  setting: FeaturePreviewSelector | undefined,
): boolean {
  return (
    setting?.select({ enabled: () => true, disabled: () => false }) === true
  );
}

/** Answered where Station does not observe GitHub (a hosted Station). */
export const GITHUB_NEW_ITEMS_REFUSAL = {
  success: false,
  error: "This Station doesn't offer new issue and pull request triggers.",
  code: 'github_new_items_unavailable',
} as const;

export class GitHubNewItemsDisabled extends Error {
  constructor() {
    super(GITHUB_NEW_ITEMS_REFUSAL.error);
  }
}

export function assertGitHubNewItemsEnabled(
  type: unknown,
  setting: FeaturePreviewSelector | undefined,
): void {
  if (isGitHubNewItemEventType(type) && !githubNewItemsEnabled(setting))
    throw new GitHubNewItemsDisabled();
}

type MonitorFetch = (input: string, init: RequestInit) => Promise<Response>;

export type GitHubPollSourceSummary = Readonly<{
  sourceId: string;
  outcome:
    | AutomationPollOutcome
    | 'skipped-not-due'
    | 'skipped-no-rules'
    | 'skipped-disabled'
    | 'skipped-source-changed'
    | 'skipped-stopping';
  matched: number;
  noMatch: number;
  ignored: number;
  duplicate: number;
  refused: number;
  seen: number;
}>;

export interface GitHubPollAutomationPollerOptions {
  preview: FeaturePreviewSelector;
  newItemsSetting?: FeaturePreviewSelector | undefined;
  store: Pick<AutomationStore, 'read' | 'actionableRules'>;
  /** Opened on the first due poll; closed with the poller. */
  ledger: Pick<SharedAutomationLedger, 'get' | 'getExisting' | 'close'>;
  fetcher?: MonitorFetch;
  integrationSecretResolver?: IntegrationSecretResolver;
  logger?: Logger;
}

/** Observation, and its new item triggers, wherever a Station observes. */
const OBSERVING: FeaturePreviewSelector = {
  select: (branches) => branches.enabled(),
};

/**
 * New issue and pull request triggers, composed once at runtime. They
 * graduated with observations on 2026-12-21 and need no setting: a source
 * the operator turns on is the choice. Clients offer the triggers only while
 * the graduated `github-automation-new-items` catalog entry reads as on.
 * Hosted Stations have neither.
 */
export function composeGitHubNewItemsSetting(
  featurePreviews: FeaturePreviewRegistry,
  hosted: boolean,
): FeaturePreviewSelector | undefined {
  if (hosted) return undefined;
  featurePreviews.keepGraduated({
    id: 'github-automation-new-items',
    label: 'GitHub new issue and pull request triggers',
    description:
      'Now part of GitHub automations. This switch can no longer be changed.',
    enabled: () => true,
  });
  return OBSERVING;
}

export function composeGitHubAutomationObservation(
  hosted: boolean,
  options: Omit<GitHubPollAutomationPollerOptions, 'preview'>,
) {
  if (hosted) return { preview: undefined, poller: undefined };
  const poller = new GitHubPollAutomationPoller({
    ...options,
    preview: OBSERVING,
  });
  return { preview: OBSERVING, poller };
}

/**
 * GitHub automation observations graduated on 2026-12-21 (with new issue and
 * pull request triggers). While the preview was off, no source was polled,
 * so a home whose saved choice was not "on" pauses each enabled source once,
 * before any poll: the update never starts observing a repository the
 * operator had held back. A paused source shows Turn on in Settings →
 * GitHub automations. A saved "on" leaves them on. The marker in
 * `<home>/config/feature-previews.json` records that this happened.
 * Returns how many it paused (0 when already settled).
 */
export async function settleRetiredGitHubObservations(
  homeDir: string,
  store: Pick<AutomationStore, 'read' | 'setEnabled'>,
): Promise<number> {
  let paused = 0;
  await settleRetiredPreviewChoice(
    homeDir,
    'github-automation-observations',
    'graduated',
    async (saved) => {
      if (saved === true) return;
      for (const source of store.read().sources) {
        if (!source.enabled || source.revokedAt !== undefined) continue;
        await store.setEnabled({
          kind: 'source',
          id: source.id,
          expectedFingerprint: automationConfigurationFingerprint(store.read()),
          enabled: false,
        });
        paused += 1;
      }
    },
  );
  return paused;
}

/**
 * The workflow files every actionable rule (and its `closeOn`) pins, or
 * undefined when any matcher leaves `workflow.path` open, names a path
 * outside `.github/workflows/`, or there are too many to list separately.
 * Listing per workflow keeps a long run (created hours ago, completed now)
 * on the first page in a busy repository.
 */
export function pinnedWorkflowFiles(
  rules: readonly AutomationRule[],
): string[] | undefined {
  const files = new Set<string>();
  const matchers = rules.flatMap((rule) => [
    rule.match,
    ...(rule.episode?.closeOn ? [rule.episode.closeOn] : []),
  ]);
  for (const matcher of matchers) {
    const pinned = matcher.where['workflow.path'];
    if (pinned === undefined) return undefined;
    for (const path of typeof pinned === 'string' ? [pinned] : pinned) {
      const file = WORKFLOW_PATH.exec(path)?.[1];
      if (!file) return undefined;
      files.add(file);
    }
  }
  if (files.size === 0 || files.size > MAX_POLLED_WORKFLOW_FILES)
    return undefined;
  return [...files].sort();
}

function isDuePollSource(
  source: AutomationSource,
): source is GitHubPollAutomationSource {
  return (
    source.kind === 'github-poll' &&
    source.enabled &&
    source.revokedAt === undefined
  );
}

function emptyCounts() {
  return {
    matched: 0,
    noMatch: 0,
    ignored: 0,
    duplicate: 0,
    refused: 0,
    seen: 0,
  };
}

type PollCounts = ReturnType<typeof emptyCounts>;
type PollOutcome = GitHubPollSourceSummary['outcome'];

function recordObservation(
  ledger: AutomationLedger,
  source: GitHubPollAutomationSource,
  rules: readonly AutomationRule[],
  type: AutomationEventType,
  normalized:
    | { kind: 'event'; event: AutomationEvent }
    | { kind: 'refused'; semanticKey: string; reason: AutomationRefusalReason },
  now: number,
  counts: PollCounts,
): void {
  counts.seen += 1;
  if (normalized.kind === 'refused') {
    recordAutomationRefusal({
      ledger,
      sourceId: source.id,
      semanticKey: normalized.semanticKey,
      eventType: type,
      reason: normalized.reason,
      now,
    });
    counts.refused += 1;
    return;
  }
  const result = recordAutomationEvent({
    ledger,
    rules,
    source,
    event: normalized.event,
    transportId: normalized.event.semanticKey,
    now,
  });
  counts[result.outcome === 'no-match' ? 'noMatch' : result.outcome] += 1;
}

const POLL_OUTCOME_ORDER: readonly PollOutcome[] = [
  'unavailable',
  'unauthorized',
  'partial',
  'ok',
  'skipped-stopping',
  'skipped-source-changed',
  'skipped-disabled',
  'skipped-not-due',
  'skipped-no-rules',
];

export class GitHubPollAutomationPoller {
  constructor(private readonly options: GitHubPollAutomationPollerOptions) {}

  /**
   * Polls every enabled, due `github-poll` source once. Errors are logged
   * per source and never thrown: the scheduler tick must not fail with it.
   */
  async poll(input: {
    now: number;
    signal: AbortSignal;
  }): Promise<GitHubPollSourceSummary[]> {
    let sources: GitHubPollAutomationSource[];
    try {
      const enabled = this.observationsEnabled();
      const existing = this.options.ledger.getExisting();
      if (!enabled) {
        existing?.retainCreatedPollStreams([]);
        return [];
      }
      const configuration = this.options.store.read();
      sources = configuration.sources.filter(isDuePollSource);
      if (existing) {
        const newItems = githubNewItemsEnabled(this.options.newItemsSetting);
        const armed = sources.flatMap((source) =>
          armedAutomationPollStreams(source, configuration.rules, newItems)
            .filter((stream) => stream !== 'workflow_run')
            .map((resource) => ({ sourceId: source.id, resource })),
        );
        existing.retainCreatedPollStreams(armed);
      }
    } catch (error) {
      this.options.logger?.warn(
        'Automation policy or cursor cleanup unavailable; poll skipped',
        {
          error: errorMessage(error),
        },
      );
      return [];
    }
    if (sources.length === 0) return [];
    const summaries: GitHubPollSourceSummary[] = [];
    for (const source of sources) {
      if (
        input.signal.aborted ||
        !this.options.preview.select({
          enabled: () => true,
          disabled: () => false,
        })
      )
        break;
      try {
        summaries.push(await this.pollSource(source, input));
      } catch (error) {
        this.options.logger?.warn('Automation poll failed', {
          sourceId: source.id,
          error: errorMessage(error),
        });
      }
    }
    return summaries;
  }

  close(): void {
    this.options.ledger.close();
  }

  private observationsEnabled(): boolean {
    return this.options.preview.select({
      enabled: () => true,
      disabled: () => false,
    });
  }

  /**
   * The check made before every GitHub request: the scheduler is stopping,
   * or a preview this look needs was turned off. It reads no configuration.
   */
  private requestRefusal(
    signal: AbortSignal,
    type: AutomationEventType,
  ): 'skipped-stopping' | 'skipped-disabled' | undefined {
    if (signal.aborted) return 'skipped-stopping';
    if (
      !this.observationsEnabled() ||
      (isGitHubNewItemEventType(type) &&
        !githubNewItemsEnabled(this.options.newItemsSetting))
    )
      return 'skipped-disabled';
    return undefined;
  }

  /**
   * The full check, before a listing and again before anything it found is
   * recorded: the request check, plus the source unchanged and a rule of
   * this type still acting on it.
   */
  private pollRefusal(
    source: GitHubPollAutomationSource,
    signal: AbortSignal,
    type: AutomationEventType,
  ): GitHubPollSourceSummary['outcome'] | undefined {
    const refused = this.requestRefusal(signal, type);
    if (refused) return refused;
    const current = this.options.store
      .read()
      .sources.find((entry) => entry.id === source.id);
    if (
      !current ||
      !isDuePollSource(current) ||
      JSON.stringify(current) !== JSON.stringify(source)
    )
      return 'skipped-source-changed';
    if (
      !this.options.store
        .actionableRules(source.id)
        .some((rule) => rule.match.type === type)
    )
      return 'skipped-no-rules';
    return undefined;
  }

  private async pollSource(
    source: GitHubPollAutomationSource,
    input: { now: number; signal: AbortSignal },
  ): Promise<GitHubPollSourceSummary> {
    const counts = emptyCounts();
    const rules = this.options.store.actionableRules(source.id);
    const enabled = githubNewItemsEnabled(this.options.newItemsSetting);
    const workflowRules = rules.filter(
      (rule) => rule.match.type === WORKFLOW_RUN_COMPLETED,
    );
    if (!workflowRules.length && (!enabled || !rules.length))
      return {
        sourceId: source.id,
        outcome: rules.length ? 'skipped-disabled' : 'skipped-no-rules',
        ...counts,
      };
    const ledger = this.options.ledger.get();
    const outcomes: PollOutcome[] = [];
    if (workflowRules.length)
      outcomes.push(
        await this.pollWorkflow(ledger, source, input, workflowRules, counts),
      );
    if (enabled) {
      for (const stream of CREATED_STREAMS) {
        if (!rules.some((rule) => rule.match.type === stream.type)) continue;
        outcomes.push(
          await this.pollCreated(ledger, source, input, stream, counts),
        );
      }
    }
    const outcome =
      POLL_OUTCOME_ORDER.find((candidate) => outcomes.includes(candidate)) ??
      (rules.length ? 'skipped-disabled' : 'skipped-no-rules');
    return { sourceId: source.id, outcome, ...counts };
  }

  private async pollWorkflow(
    ledger: AutomationLedger,
    source: GitHubPollAutomationSource,
    input: { now: number; signal: AbortSignal },
    rules: readonly AutomationRule[],
    counts: PollCounts,
  ): Promise<PollOutcome> {
    const state = ledger.pollState(source.id);
    if (
      state &&
      input.now <
        state.lastPolledAt + pollStreamSpacingMs(source, 'workflow_run')
    )
      return 'skipped-not-due';

    const files = pinnedWorkflowFiles(rules);
    const listings: GitHubWorkflowRunListing[] = [];
    // What each listing sent and GitHub last answered, so a failed listing
    // can tell an unresolved credential (nothing sent) and a 404 apart.
    const sent: { requests: number; lastStatus?: number }[] = [];
    let requests = 0;
    let lastStatus: number | undefined;
    const baseFetcher = this.options.fetcher ?? globalThis.fetch;
    const fetcher: typeof baseFetcher = async (url, init) => {
      requests += 1;
      const response = await baseFetcher(url, init);
      lastStatus = response.status;
      return response;
    };
    for (const workflowFile of files ?? [undefined]) {
      const refusal = this.pollRefusal(
        source,
        input.signal,
        WORKFLOW_RUN_COMPLETED,
      );
      if (refusal) return refusal;
      listings.push(
        await listGitHubWorkflowRuns(
          {
            repository: source.repository,
            ...(workflowFile ? { workflowFile } : {}),
            ...(source.credentialSecretBinding
              ? { credentialSecretBinding: source.credentialSecretBinding }
              : {}),
            perPage: GITHUB_POLL_RUNS_PER_PAGE,
            signal: input.signal,
          },
          fetcher,
          this.options.integrationSecretResolver,
        ),
      );
      sent.push({ requests, lastStatus });
      requests = 0;
      lastStatus = undefined;
    }
    const failedAt = listings.findIndex((listing) => listing.kind === 'failed');
    const failed = listings[failedAt];
    const refusal = this.pollRefusal(
      source,
      input.signal,
      WORKFLOW_RUN_COMPLETED,
    );
    if (refusal) return refusal;
    const currentRules = this.options.store
      .actionableRules(source.id)
      .filter((rule) => rule.match.type === WORKFLOW_RUN_COMPLETED);
    const observedAt = Date.now();
    if (failed?.kind === 'failed') {
      const look = sent[failedAt];
      // Nothing sent, with a binding to resolve: the binding failed.
      const outcome: WorkflowPollOutcome =
        look?.requests === 0 && source.credentialSecretBinding !== undefined
          ? 'credential_unresolved'
          : failed.outcome === 'unauthorized'
            ? 'unauthorized'
            : look?.lastStatus === 404
              ? 'not_found'
              : 'unavailable';
      ledger.recordPoll({
        sourceId: source.id,
        polledAt: input.now,
        outcome,
      });
      this.options.logger?.warn('Automation GitHub poll unavailable', {
        sourceId: source.id,
        outcome,
        detail: failed.detail,
      });
      return outcome === 'unauthorized' || outcome === 'credential_unresolved'
        ? 'unauthorized'
        : 'unavailable';
    }

    // Telltale orders observations oldest first so an episode opens on the
    // first failing run.
    const step = githubPollStep({
      listings: listings.flatMap((listing) =>
        listing.kind === 'runs' ? [listing] : [],
      ),
      cursor:
        state?.cursorMs === undefined
          ? undefined
          : { cursorMs: state.cursorMs },
      repository: source.repository,
      observedAt,
      maxEventAgeMs: AUTOMATION_EXECUTION_LIMITS.maxEventAgeMs,
    });
    for (const observation of step.observations)
      recordObservation(
        ledger,
        source,
        currentRules,
        WORKFLOW_RUN_COMPLETED,
        workflowRunNormalization(observation, {
          source,
          receivedAt: observedAt,
        }),
        observedAt,
        counts,
      );
    const outcome = step.outcome === 'partial' ? 'partial' : 'ok';
    ledger.recordPoll({
      sourceId: source.id,
      polledAt: input.now,
      outcome,
      cursorMs: step.cursor.cursorMs,
    });
    return outcome;
  }

  private async pollCreated(
    ledger: AutomationLedger,
    source: GitHubPollAutomationSource,
    input: { now: number; signal: AbortSignal },
    stream: CreatedStream,
    counts: PollCounts,
  ): Promise<PollOutcome> {
    const { type, resource } = stream;
    const key = { sourceId: source.id, resource };
    const refusal = this.pollRefusal(source, input.signal, type);
    if (refusal) return refusal;
    const state = ledger.createdPollState(key);
    if (
      state?.lastOutcome === 'invalid_cursor' ||
      state?.lastOutcome === 'repository_changed'
    )
      return 'unavailable';
    if (
      state &&
      (input.now < state.lastPolledAt + pollStreamSpacingMs(source, resource) ||
        (state.retryAt !== undefined && input.now < state.retryAt))
    )
      return 'skipped-not-due';

    const {
      listing,
      refusal: githubAnswer,
      credentialUnresolved,
    } = await this.listCreated(source, stream, state?.cursor, input.signal);
    // A source or rule changed during the listing: nothing it found counts.
    const superseded = this.pollRefusal(source, input.signal, type);
    if (superseded) return superseded;
    const observedAt = Date.now();
    const step = githubCreatedPollStep({
      resource,
      repository: source.repository,
      listing,
      cursor: state?.cursor,
      observedAt,
      maxEventAgeMs: AUTOMATION_EXECUTION_LIMITS.maxEventAgeMs,
    });
    const rules = this.options.store
      .actionableRules(source.id)
      .filter((rule) => rule.match.type === type);
    let committed: GitHubCreatedPollCursor | undefined = state?.cursor;
    let notYet = false;
    let clockBehind = false;
    if (step.cursor) {
      const finalCursor = step.cursor;
      for (const observation of step.observations) {
        // An item dated after Station's clock (GitHub's clock can be ahead)
        // waits for a later poll: the cursor stays before it, so neither it
        // nor anything numbered after it is skipped.
        if (
          observation.kind === 'event' &&
          observation.createdAtMs > observedAt &&
          observation.createdAtMs <= observedAt + FUTURE_ITEM_SKEW_MS
        ) {
          notYet = true;
          break;
        }
        const after = githubCreatedCursorAfter(finalCursor, observation);
        const beyondSkew =
          observation.kind === 'event' && observation.createdAtMs > observedAt;
        if (beyondSkew) clockBehind = true;
        ledger.commitCreatedPoll(
          key,
          {
            lastPolledAt: input.now,
            lastOutcome: step.outcome,
            cursor: after,
          },
          () =>
            recordObservation(
              ledger,
              source,
              rules,
              type,
              observation.kind === 'refused'
                ? observation
                : beyondSkew
                  ? // Beyond the tolerated skew: refused, and passed.
                    {
                      kind: 'refused',
                      semanticKey: observation.semanticKey,
                      reason: 'clock_behind',
                    }
                  : {
                      kind: 'event',
                      event: githubAutomationEvent(type, observation, {
                        source,
                        receivedAt: observedAt,
                        occurredAt: observation.createdAtMs,
                      }),
                    },
              observedAt,
              counts,
            ),
        );
        committed = after;
      }
    }
    // A request failure is the stream's state; otherwise a refused item says
    // the clock is behind before a held one says it is waiting.
    const completed = step.outcome === 'ok' || step.outcome === 'partial';
    // A failed look says what GitHub's 403 or 429 meant, when it said.
    const outcome: CreatedPollOutcome =
      completed && clockBehind
        ? 'clock_behind'
        : completed && notYet
          ? 'not_yet'
          : credentialUnresolved
            ? 'credential_unresolved'
            : step.outcome === 'unavailable' && githubAnswer
              ? githubAnswer.reason
              : step.outcome;
    const stopped =
      outcome === 'invalid_cursor' || outcome === 'repository_changed';
    // The stream row is also its poll record. Trailing non-items are covered
    // only once every observation has committed.
    ledger.commitCreatedPoll(
      key,
      {
        lastPolledAt: input.now,
        lastOutcome: outcome,
        cursor: notYet ? committed : step.cursor,
        ...(outcome === 'partial' && step.behind !== undefined
          ? { behind: step.behind }
          : {}),
        ...(githubAnswer?.reason === 'rate_limited' &&
        outcome === 'rate_limited' &&
        githubAnswer.retryAt !== undefined
          ? { retryAt: githubAnswer.retryAt }
          : {}),
      },
      () => undefined,
    );
    if (outcome === 'not_yet' || outcome === 'clock_behind') return 'partial';
    if (outcome === 'credential_unresolved') return 'unauthorized';
    return stopped ||
      outcome === 'rate_limited' ||
      outcome === 'forbidden' ||
      outcome === 'not_found'
      ? 'unavailable'
      : outcome;
  }

  private async listCreated(
    source: GitHubPollAutomationSource,
    stream: CreatedStream,
    cursor: GitHubCreatedPollCursor | undefined,
    signal: AbortSignal,
  ): Promise<{
    listing: GitHubItemListing;
    refusal?: GitHubRefusal;
    /** The credential binding could not be resolved; nothing was sent. */
    credentialUnresolved?: true;
  }> {
    const failed = (
      outcome: 'unauthorized' | 'unavailable',
      detail: string,
    ): GitHubItemListing => ({ kind: 'failed', outcome, detail });
    const unresolved = () =>
      failed('unauthorized', 'GitHub credential binding is unavailable.');
    let requests = 0;
    // What GitHub's latest failed answer in this listing refused, if it
    // did: a later failure replaces an earlier refusal, so a 404 Telltale
    // read as an absent item and went past does not stand for a look that
    // failed on something else. A later success leaves it as it was.
    let refusal: GitHubRefusal | undefined;
    const listing = await (async () => {
      try {
        return await withGitHubCredential<GitHubItemListing>(
          {
            binding: source.credentialSecretBinding,
            resolver: this.options.integrationSecretResolver,
            integrationId: 'automation:github-poll',
            signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          },
          async (secret) => {
            const token = secret?.environment.GITHUB_TOKEN;
            if (source.credentialSecretBinding && !token) return unresolved();
            const fetcher = this.options.fetcher ?? globalThis.fetch;
            // Before and after each request: the previews and the scheduler
            // only. The source and its rules are checked around the listing.
            const disarmed = () => this.requestRefusal(signal, stream.type);
            return await stream.list({
              repository: source.repository,
              cursor,
              signal,
              ...(token ? { token } : {}),
              fetch: async (url, init) => {
                if (disarmed())
                  throw new Error('GitHub item polling is disarmed');
                requests += 1;
                const response = await fetcher(url, init);
                if (!response.ok)
                  refusal = await githubRefusal(response, Date.now());
                if (!disarmed()) return response;
                void response.body?.cancel().catch(() => undefined);
                throw new Error('GitHub item polling is disarmed');
              },
            });
          },
          {
            succeeded: (listing) =>
              listing.kind === 'items' &&
              listing.stopped !== 'unavailable' &&
              listing.stopped !== 'unauthorized',
            unauthorized: unresolved,
          },
        );
      } catch {
        return failed('unavailable', 'GitHub item poll failed.');
      }
    })();
    // A failed look that sent nothing, with a binding to resolve, failed on
    // the binding: refused, missing its token, or not answering in time.
    const credentialUnresolved =
      listing.kind === 'failed' &&
      requests === 0 &&
      source.credentialSecretBinding !== undefined;
    return {
      listing,
      ...(refusal ? { refusal } : {}),
      ...(credentialUnresolved ? { credentialUnresolved: true as const } : {}),
    };
  }
}
