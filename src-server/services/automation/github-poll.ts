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
  type AutomationRefusalReason,
  type AutomationRule,
  type AutomationSource,
  type GitHubPollAutomationSource,
  isGitHubNewItemEventType,
} from '@kontourai/station-contracts/automation';
import {
  type GitHubItemListing,
  githubCreatedCursorAfter,
  githubCreatedPollStep,
  githubPollStep,
  ISSUE_OPENED,
  listGitHubIssues,
  listGitHubPullRequests,
  PULL_REQUEST_OPENED,
} from '@kontourai/telltale';
import { errorMessage } from '../../utils/error-message.js';
import type { Logger } from '../../utils/logger.js';
import type {
  FeaturePreviewRegistry,
  FeaturePreviewSelector,
} from '../feature-previews/feature-preview-registry.js';
import {
  type GitHubWorkflowRunListing,
  listGitHubWorkflowRuns,
  resolveGitHubCredential,
} from '../scheduling/external-monitor.js';
import type { IntegrationSecretResolver } from '../secrets/secret-binding-administration.js';
import { sourceGrantsRuleAction } from './automation-config-validation.js';
import {
  recordAutomationEvent,
  recordAutomationRefusal,
} from './automation-intake.js';
import type {
  AutomationLedger,
  SharedAutomationLedger,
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

const CREATED_STREAMS = [
  { resource: 'issue', type: `github.${ISSUE_OPENED}`, list: listGitHubIssues },
  {
    resource: 'pull_request',
    type: `github.${PULL_REQUEST_OPENED}`,
    list: listGitHubPullRequests,
  },
] as const;
type CreatedStream = (typeof CREATED_STREAMS)[number];

const ANONYMOUS_ITEM_POLL_INTERVAL_MS = 15 * 60_000;

export function githubNewItemsPreviewEnabled(
  preview: FeaturePreviewSelector | undefined,
): boolean {
  return (
    preview?.select({ enabled: () => true, disabled: () => false }) === true
  );
}

export const GITHUB_NEW_ITEMS_PREVIEW_REFUSAL = {
  success: false,
  error:
    'Enable GitHub new issue and pull request triggers in Settings → Advanced → Feature previews.',
  code: 'feature_preview_disabled',
  previewId: 'github-automation-new-items',
  settingsPath: '/settings?view=feature-previews&highlight=feature-previews',
} as const;

export class GitHubNewItemsPreviewDisabled extends Error {
  constructor() {
    super(GITHUB_NEW_ITEMS_PREVIEW_REFUSAL.error);
  }
}

export function assertGitHubNewItemsPreview(
  type: unknown,
  preview: FeaturePreviewSelector | undefined,
): void {
  if (isGitHubNewItemEventType(type) && !githubNewItemsPreviewEnabled(preview))
    throw new GitHubNewItemsPreviewDisabled();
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
  newItemsPreview?: FeaturePreviewSelector | undefined;
  store: Pick<AutomationStore, 'read' | 'actionableRules'>;
  /** Opened on the first due poll; closed with the poller. */
  ledger: Pick<SharedAutomationLedger, 'get' | 'getExisting' | 'close'>;
  fetcher?: MonitorFetch;
  integrationSecretResolver?: IntegrationSecretResolver;
  logger?: Logger;
}

export function composeGitHubAutomationObservation(
  featurePreviews: FeaturePreviewRegistry,
  hosted: boolean,
  options: Omit<GitHubPollAutomationPollerOptions, 'preview'>,
) {
  if (hosted) return { preview: undefined, poller: undefined };
  const preview = featurePreviews.bind({
    id: 'github-automation-observations',
    label: 'GitHub automation observations',
    description:
      'Observe configured GitHub workflow runs without starting agents. Uses GitHub API requests and stores bounded delivery history.',
  });
  const poller = new GitHubPollAutomationPoller({ ...options, preview });
  return { preview, poller };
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
        const armed = githubNewItemsPreviewEnabled(this.options.newItemsPreview)
          ? sources.flatMap((source) =>
              CREATED_STREAMS.filter(({ type }) =>
                configuration.rules.some(
                  (rule) =>
                    rule.sourceId === source.id &&
                    rule.mode !== 'off' &&
                    rule.match.type === type &&
                    sourceGrantsRuleAction(source, rule),
                ),
              ).map(({ resource }) => ({ sourceId: source.id, resource })),
            )
          : [];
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

  private pollRefusal(
    source: GitHubPollAutomationSource,
    signal: AbortSignal,
    type: AutomationEventType,
  ): GitHubPollSourceSummary['outcome'] | undefined {
    if (signal.aborted) return 'skipped-stopping';
    if (
      !this.observationsEnabled() ||
      (isGitHubNewItemEventType(type) &&
        !githubNewItemsPreviewEnabled(this.options.newItemsPreview))
    )
      return 'skipped-disabled';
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
    const enabled = githubNewItemsPreviewEnabled(this.options.newItemsPreview);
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
    const interval =
      source.pollIntervalMs ??
      AUTOMATION_EXECUTION_LIMITS.defaultPollIntervalMs;
    if (state && input.now < state.lastPolledAt + interval)
      return 'skipped-not-due';

    const files = pinnedWorkflowFiles(rules);
    const listings: GitHubWorkflowRunListing[] = [];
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
          this.options.fetcher,
          this.options.integrationSecretResolver,
        ),
      );
    }
    const failed = listings.find((listing) => listing.kind === 'failed');
    const refusal = this.pollRefusal(
      source,
      input.signal,
      WORKFLOW_RUN_COMPLETED,
    );
    if (refusal) return refusal;
    const currentRules = this.options.store.actionableRules(source.id);
    const observedAt = Date.now();
    if (failed?.kind === 'failed') {
      const outcome =
        failed.outcome === 'unauthorized' ? 'unauthorized' : 'unavailable';
      ledger.recordPoll({
        sourceId: source.id,
        polledAt: input.now,
        outcome,
      });
      this.options.logger?.warn('Automation GitHub poll unavailable', {
        sourceId: source.id,
        outcome: failed.outcome,
        detail: failed.detail,
      });
      return outcome;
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
    const refuse = () => this.pollRefusal(source, input.signal, type);
    const refusal = refuse();
    if (refusal) return refusal;
    const state = ledger.createdPollState(key);
    const interval =
      source.pollIntervalMs ??
      AUTOMATION_EXECUTION_LIMITS.defaultPollIntervalMs;
    const dueAfter = source.credentialSecretBinding
      ? interval
      : Math.max(interval, ANONYMOUS_ITEM_POLL_INTERVAL_MS);
    if (state && input.now < state.lastPolledAt + dueAfter)
      return 'skipped-not-due';
    if (
      state?.lastOutcome === 'invalid_cursor' ||
      state?.lastOutcome === 'repository_changed'
    )
      return 'unavailable';

    const listing = await this.listCreated(
      source,
      stream,
      state?.cursor,
      input.signal,
      refuse,
    );
    const superseded = refuse();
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
    const poll = { lastPolledAt: input.now, lastOutcome: step.outcome };
    if (step.cursor) {
      const finalCursor = step.cursor;
      for (const observation of step.observations) {
        ledger.commitCreatedPoll(
          key,
          {
            ...poll,
            cursor: githubCreatedCursorAfter(finalCursor, observation),
          },
          () => {
            // Telltale tolerates future timestamps. A Station intent requires
            // occurrence at or before receipt, so record a bounded refusal.
            const normalized =
              observation.kind === 'refused'
                ? observation
                : observation.createdAtMs > observedAt
                  ? {
                      kind: 'refused' as const,
                      semanticKey: observation.semanticKey,
                      reason: 'malformed_request' as const,
                    }
                  : {
                      kind: 'event' as const,
                      event: githubAutomationEvent(type, observation, {
                        source,
                        receivedAt: observedAt,
                        occurredAt: observation.createdAtMs,
                      }),
                    };
            recordObservation(
              ledger,
              source,
              rules,
              type,
              normalized,
              observedAt,
              counts,
            );
          },
        );
      }
    }
    // The stream row is also its poll record. Trailing non-items are covered
    // only once all observations have committed.
    ledger.commitCreatedPoll(
      key,
      { ...poll, cursor: step.cursor },
      () => undefined,
    );
    return step.outcome === 'invalid_cursor' ||
      step.outcome === 'repository_changed'
      ? 'unavailable'
      : step.outcome;
  }

  private async listCreated(
    source: GitHubPollAutomationSource,
    stream: CreatedStream,
    cursor: Parameters<CreatedStream['list']>[0]['cursor'],
    signal: AbortSignal,
    refuse: () => PollOutcome | undefined,
  ): Promise<GitHubItemListing> {
    let secret: Extract<
      Awaited<ReturnType<typeof resolveGitHubCredential>>,
      { kind: 'resolved' }
    >['secret'];
    let succeeded = false;
    try {
      const credential = await resolveGitHubCredential({
        binding: source.credentialSecretBinding,
        resolver: this.options.integrationSecretResolver,
        integrationId: 'automation:github-poll',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (credential.kind === 'unauthorized')
        return {
          kind: 'failed',
          outcome: 'unauthorized',
          detail: 'GitHub credential binding is unavailable.',
        };
      secret = credential.secret;
      const token = secret?.environment.GITHUB_TOKEN;
      if (source.credentialSecretBinding && !token)
        return {
          kind: 'failed',
          outcome: 'unauthorized',
          detail: 'GitHub credential binding is unavailable.',
        };
      const fetcher = this.options.fetcher ?? globalThis.fetch;
      const listing = await stream.list({
        repository: source.repository,
        cursor,
        signal,
        ...(token ? { token } : {}),
        fetch: async (url, init) => {
          if (refuse()) throw new Error('GitHub item polling is disarmed');
          const response = await fetcher(url, init);
          if (!refuse()) return response;
          void response.body?.cancel().catch(() => undefined);
          throw new Error('GitHub item polling is disarmed');
        },
      });
      succeeded =
        listing.kind === 'items' &&
        listing.stopped !== 'unavailable' &&
        listing.stopped !== 'unauthorized';
      return listing;
    } catch {
      return {
        kind: 'failed',
        outcome: 'unavailable',
        detail: 'GitHub item poll failed.',
      };
    } finally {
      secret?.settlement.settle(
        succeeded
          ? { outcome: 'success' }
          : {
              outcome: 'failure',
              reason: 'child_establishment_failed',
            },
      );
    }
  }
}
