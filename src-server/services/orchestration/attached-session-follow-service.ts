import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type {
  ExternalSessionHistoryEntry,
  ExternalSessionHistoryImport,
  ExternalSessionHistoryPage,
  ExternalSessionTranscriptPage,
} from '@kontourai/station-contracts/orchestration';
import type { ProviderSession } from '@kontourai/station-contracts/provider';
import {
  ATTACHED_SESSION_CONTINUATION_REFRESH,
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import type { IProviderAdapterRegistry } from '../../providers/provider-interfaces.js';
import {
  nativeSessionIdentityMatchesSource,
  providerNativeSessionIdentity,
} from '../../providers/provider-session-identity.js';
import type {
  AttachedSessionCursor,
  AttachedSessionDescriptor,
  AttachedSessionDiscoveryPage,
  AttachedSessionDiscoveryResult,
  AttachedSessionReadResult,
  AttachedSessionSource,
} from '../../providers/sessions/attached-session-source.js';
import {
  isSessionSourceAffinity,
  snapshotSessionSourceAffinity,
} from '../../providers/sessions/session-source-affinity.js';
import { truncateJsonString } from '../../providers/tool-output-projection.js';
import { isHostedTenantExecutionRequired } from '../../runtime/bootstrap/runtime-tenant-context.js';
import { safeSanitizeUIBlockEventProvenance } from '../../runtime/conversation/ui-block-provenance.js';
import {
  attachedSessionDiscovery,
  attachedSessionEventsImported,
  attachedSessionProjectAttribution,
  attachedSessionScanDuration,
} from '../../telemetry/metrics.js';
import { mapWithConcurrency } from '../../utils/bounded-async.js';
import { errorMessage } from '../../utils/error-message.js';
import { expandTilde } from '../../utils/paths.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../identity/principal-resolver.js';
import type { AdoptionLedger } from './adoption-ledger.js';
import {
  type AttachedPathProbe,
  type AttachedPollPaths,
  sharedAttachedPathProbe,
} from './attached-session-path-probe.js';
import { PollSessionSnapshot } from './attached-session-poll-snapshot.js';
import {
  createPollRepositories,
  isWithinRepositoryPath,
  type PollRepositories,
  type RepositoryLookup,
} from './attached-session-repository.js';
import { ATTACHED_SOURCE_CLOCK_SKEW_MS } from './attached-source-activity.js';
import type { EventBus } from './event-bus.js';
import type { EventStore } from './event-store.js';
import { EventStoreIngressError } from './event-store.js';
import { readCompletedSourceBoundary } from './external-session-continuation-context.js';

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const IDLE_POLL_INTERVAL_MS = 12_000;
const BACKGROUND_SESSIONS_PER_SOURCE = 4;
const BACKGROUND_WORK_BUDGET_MS = 500;
const BACKGROUND_RECENCY_MS = 30 * 60_000;
const DISCOVERY_SNAPSHOT_MS = 15_000;
const ARCHIVE_PAGE_SIZE = 24;
const ARCHIVE_MAX_OFFSET = 4096;
const ARCHIVE_SELECTION_LIMIT = 512;
const ARCHIVE_PAGE_CACHE_LIMIT = 32;
const ARCHIVE_READ_CURSORS = 64;
const ARCHIVE_IMPORT_PAGES_PER_REQUEST = 2;
const ARCHIVE_PREVIEW_MAX_MESSAGES = 80;
const ARCHIVE_PREVIEW_MAX_TEXT_BYTES = 256 * 1024;
const ARCHIVE_PREVIEW_MAX_MESSAGE_BYTES = 24 * 1024;

interface DiscoverySnapshot extends AttachedSessionDiscoveryResult {
  at: number;
}

/**
 * Refuses (throws) unless third-party history may still run: without a
 * provider it checks the caller and the setting's master switch; with one it
 * also checks that provider's consent.
 */
export type ArchiveAdmission = (provider?: string) => void;

export class ExternalSessionHistoryUnavailable extends Error {
  constructor(
    readonly status: 404 | 409,
    readonly publicMessage: string,
    readonly code = 'external_history_unavailable',
  ) {
    super(publicMessage);
  }
}

const MIN_POLL_INTERVAL_MS = 250;
const MAX_POLL_INTERVAL_MS = 60_000;
const MAX_TRACKED_THREADS = 256;
const MAX_SEEN_EVENT_IDS = 2_048;

interface FollowState {
  ownership: 'attached' | 'collision';
  seen: Map<string, true>;
  cursors: Map<string, AttachedSessionCursorOwner>;
  /**
   * The attribution the PERSISTED log already expresses, read once when this
   * thread is first followed in this process. Without it the fingerprinted
   * envelope id would re-stamp every session ever followed on the first poll
   * after upgrade (their stored ids predate the fingerprint), which is work
   * nobody asked for and, worse, would make an attach fact the newest event
   * on every one of those threads.
   *
   * It is also the PREDECESSOR half of the envelope id (archive#3495): the
   * id addresses the transition `storedAttribution -> fingerprint`, so this
   * field determines ordinary transition identity. See
   * {@link envelopeEventId}.
   */
  storedAttribution?: string;
  /** A full window without a claim leaves the prior attribution unknown. */
  unresolvedAttributionAnchor?: string;
  /**
   * createdAt of the newest event known for this thread. A correction is
   * dated no earlier than this, so `lastEventAt` (which the home list reads
   * as last activity) can never jump BACKWARDS to session-creation time when
   * a re-attribution lands on a session whose transcript has moved on.
   */
  latestEventAt?: string;
  /**
   * Whether the persisted log records an owner for this thread. An attached
   * session enveloped before owners were recorded carries none, and its
   * envelope is only rewritten when its attribution changes, so without an
   * explicit owner record it would stay unreadable while still followed.
   */
  ownerRecorded: boolean;
  /** Whether a refused owner record was already logged for this thread. */
  ownerRecordRefusalLogged?: boolean;
}

const ATTACHED_SESSION_CURSOR_KIND = 'station.attached-session-cursor/v1';

interface PersistedAttachedSessionCursor {
  kind: typeof ATTACHED_SESSION_CURSOR_KIND;
  provider: string;
  sourceHandle: string;
  cursor: AttachedSessionCursor;
}

interface AttachedSessionCursorOwner {
  provider: string;
  sourceKind: string;
  sourceHandle: string;
  affinity?: AttachedSessionDescriptor['affinity'];
  cursor: AttachedSessionCursor;
}

export interface AttachedProjectRoot {
  slug: string;
  defaultWorkspaceIsolation?: WorkspaceIsolationMode;
  workingDirectory?: string;
  /** `ProjectConfig.id`, when the source lists it (Station #90 lane D, D5). */
  id?: string;
  /** `ProjectConfig.copyEngineChats`: only `false` keeps this Project's chats out. */
  copyEngineChats?: boolean;
  /**
   * The folder as the Project stores it, on a root {@link
   * resolveAttachedProjectRoots} made of a Project that keeps chats out:
   * comparable with `listProjects()`, which the resolved folder is not.
   */
  storedWorkingDirectory?: string;
}

/**
 * How many project roots {@link resolveAttachedProjectRoots} resolves at once.
 *
 * Four, not "all of them": each resolution can spawn a `git` subprocess, and
 * this runs on a two-second poll. Four keeps the steady-state fan-out well
 * below any plausible process limit while still finishing a 100-project
 * Station's healthy resolution (single-digit ms each) inside one poll tick.
 */
const DEFAULT_ROOT_RESOLUTION_CONCURRENCY = 4;

/**
 * How often a running poll looks again which Projects keep chats out. A first
 * copy of many chats takes far longer than a poll normally does; when one says
 * no meanwhile, the poll stops and the next one starts from the new facts.
 */
const KEPT_OUT_RECHECK_MS = 1_000;

/**
 * archive#1501, seam S5: the candidate roots for the reverse map,
 * with each project's directory taken from `resolveProjectResource` when that
 * resolver can vouch for it.
 *
 * **It UPGRADES a root; it never REMOVES one.** When the resolver answers
 * anything but `bound`, the raw stored `workingDirectory` is kept as the
 * candidate. That is not a softening of the exact-match-or-honest-unavailable
 * rule — it is archive#1462's finding applied in the direction it points.
 * `canonicalPath`'s docblock below records that DROPPING a root that does not
 * resolve right now (an unmounted volume, a deleted checkout) "hid a real
 * second project on the same directory", turning a genuine ambiguity into a
 * confident, wrong `attributed`. In a REVERSE map, a missing candidate is not
 * a smaller claim than a present one; it is a bigger one, and it is written
 * once into a content-addressed event id that never re-derives.
 *
 * So the candidate set is identical in size and membership to what
 * `listProjects()` produces. Only the path string improves, and only when the
 * resolver could actually verify it.
 *
 * Note that "never removes a root" is a rule at PROJECT granularity: the
 * candidate list keeps one entry per project either way. It is not a promise
 * that a project's path is never *changed* — a manifest binding that points
 * somewhere other than `workingDirectory` deliberately replaces the path, and
 * that replacement is the whole point of the seam. What can never happen is a
 * project dropping out of the candidate set because its path failed to
 * resolve.
 *
 * For a project without a manifest this is observably a no-op today: the
 * resolver's compat branch returns `resolve(expandTilde(workingDirectory))`,
 * which `canonicalPath` already computed before its own `realpath`. It starts
 * mattering once a manifest and a binding exist and the binding points
 * somewhere other than `workingDirectory`.
 *
 * ## Concurrency (archive#1501 review, FIX 3)
 *
 * `resolvePath` is not cheap: for a manifest-bearing project it spawns a
 * `git remote -v` subprocess. This runs once per project per poll, and the
 * poll interval is two seconds. An unbounded `Promise.all` over a Station
 * with N projects therefore spawns N git processes simultaneously, every two
 * seconds, forever — on a large fleet that is a process-table and page-cache
 * problem of its own, independent of any hang.
 *
 * So resolution runs through a fixed-size worker pool. `concurrency` is a
 * parameter with a conservative default rather than a constant, because the
 * right value is a property of the host, not of this function.
 *
 * The pool interacts with `DEFAULT_CHECKOUT_REMOTE_TIMEOUT_MS`
 * (`../projects/checkout-remote-reader.ts`): the
 * per-read timeout is what stops a wedged mount from making this function
 * (and therefore `poll()`) hang forever. Bounding concurrency alone would not
 * — it would only cap how many processes hang at once. With both, the
 * worst-case duration of a fully-pathological resolution is
 * `ceil(N / concurrency) * timeout`, which degrades the discovery *cadence*
 * (`pollNow`'s single-flight guard skips overlapping ticks) instead of
 * stopping discovery permanently, and every root falls back to its stored
 * `workingDirectory` in the meantime.
 *
 * **Residual, disclosed:** a `resolvePath` that hangs for some reason OTHER
 * than the bounded git read — a caller-supplied resolver, a future filesystem
 * probe with no timeout of its own — still stalls this function and with it
 * the poll. There is no deadline here that would catch that; the bound lives
 * at the operation that actually blocks.
 */
export async function resolveAttachedProjectRoots(
  projects: readonly AttachedProjectRoot[],
  resolvePath: (
    slug: string,
  ) => string | undefined | Promise<string | undefined>,
  concurrency = DEFAULT_ROOT_RESOLUTION_CONCURRENCY,
): Promise<AttachedProjectRoot[]> {
  return mapWithConcurrency(
    projects,
    Math.max(1, Math.floor(concurrency)),
    async (project) => ({
      slug: project.slug,
      workingDirectory:
        (await resolvePath(project.slug)) ?? project.workingDirectory,
      ...(project.copyEngineChats === false
        ? {
            copyEngineChats: false,
            storedWorkingDirectory: project.workingDirectory,
          }
        : {}),
    }),
  );
}

interface AttachedSessionFollowServiceOptions {
  sources: AttachedSessionSource[];
  eventStore: EventStore;
  /** Adoption's composed Interface, used only for durable cursor ownership. */
  adoptionLedger?: AdoptionLedger;
  /** Provider-owned projection of opaque cursors for duplicate suppression. */
  adapterRegistry?: Pick<IProviderAdapterRegistry, 'get'>;
  eventBus: EventBus;
  /**
   * The raw project roots, straight off the project store. Still required:
   * it is the fallback when `resolveProjectRoots` is unwired, and — see that
   * option — the source of a root the resolver declines to vouch for.
   *
   * NOTE: this callback is deliberately NOT shared with `OrchestrationService`,
   * which passes its own `() => storageAdapter.listProjects()` closure and
   * consumes it from the SYNCHRONOUS `resolveStartSessionCwd`. Do not make
   * this one async; flipping that seam is slice 3c's job.
   */
  listProjects: () => AttachedProjectRoot[];
  /**
   * archive#1501, seam S5 (`docs/design/portable-project-identity.md`
   * §2.2.1): where the roots come from. Optional so an unwired host (and every
   * existing test) keeps resolving through `listProjects()` unchanged.
   */
  resolveProjectRoots?: () => Promise<AttachedProjectRoot[]>;
  pollIntervalMs?: number;
  /**
   * How long `stop()` waits for a poll in flight before closing the sources
   * anyway. Default 5 s; bounded so a hung source call cannot block shutdown.
   */
  stopPollWaitMs?: number;
  /** Testable lower bound for the fixed production deduplication cache. */
  maxSeenEventIds?: number;
  /**
   * archive#1399 fix round 2, B1/B4: optional so every existing caller/test
   * keeps constructing this service unchanged. When present, a
   * provenance-sanitizer failure inside `appendAndPublish` is logged
   * through it rather than silently swallowed; absent, sanitization still
   * runs (and still never throws or drops the event) — only the warning is
   * lost.
   */
  logger?: { warn: (message: string, meta?: Record<string, unknown>) => void };
  /**
   * The session-owner cache's invalidation. The envelope below records the
   * local operator as owner, and it is published here rather than through
   * `OrchestrationService.projectAndPublishEvent`, so this path must drop a
   * cached owner itself whenever it writes or deletes an ownership-shaped
   * event. Optional only so isolated tests can construct the service.
   */
  invalidateSessionOwner?: (threadId: string) => void;
  /** Live binding owner may refuse a new source subject before any import. */
  canBindNewAttachedSubject?: (threadId: string) => boolean;
  /**
   * #3406: where a poll reads session and project folders (real path and
   * repository), off the main thread and with a deadline. Defaults to the
   * process's shared probe; tests pass their own.
   */
  pathProbe?: AttachedPathProbe;
  /**
   * #3386: follow a session no project claims, with no project (the UI's
   * "No project"), instead of dropping it. It is owned by the local operator
   * exactly like an attributed one, so it is readable by nobody else.
   *
   * Defaults to on for a personal Station and OFF for a hosted one: a hosted
   * runtime has no tenant binding for a transcript in its own engine homes,
   * and whether such discovery happens at all there is the per-person
   * opt-in of #3386 Phase C, not this default. Hosted therefore keeps the
   * old behaviour of skipping it.
   */
  followUnattributed?: boolean;
  /**
   * #3386 review F1: the operator's setting
   * (`AppConfig.attachedSessionsOutsideProjects`), read once per poll that
   * finds such a session, so turning it off takes effect on the next poll
   * without a restart. Applies only where `followUnattributed` allows them at
   * all. Without this option they are followed. Production passes
   * {@link attachedSessionsOutsideProjectsEnabled} over the config loader.
   */
  outsideProjectsEnabled?: () => boolean | Promise<boolean>;
  /** For tests: how a folder's repository is found. One lookup per poll is built from it. */
  locateRepository?: RepositoryLookup;
}

/**
 * Follows provider-neutral, read-only transcript sources. It deliberately
 * never asks an adapter whether an external process is alive. Source event
 * time describes imported activity; polling supplies no durable freshness
 * promise. Transcript records are retained after their source disappears.
 */
const DEFAULT_STOP_POLL_WAIT_MS = 5_000;

export class AttachedSessionFollowService {
  private readonly pollIntervalMs: number;
  private readonly stopPollWaitMs: number;
  private readonly maxSeenEventIds: number;
  private readonly followStates = new Map<string, FollowState>();
  /** Threads whose refused write was already logged; cleared on success. */
  private readonly staleWriteLogged = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private activePoll: Promise<boolean> | undefined;
  private backgroundRun: AbortController | undefined;
  private stopped = false;
  private nextBackgroundSource = 0;
  private archiveWork: Promise<unknown> | undefined;
  private activeArchiveImport?: {
    id: string;
    operationId: string;
    controller: AbortController;
    work: Promise<ExternalSessionHistoryImport>;
  };
  private readonly canceledArchiveImports = new Map<string, number>();
  private readonly discoveries = new Map<
    AttachedSessionSource,
    DiscoverySnapshot
  >();
  private readonly archivePages = new Map<string, DiscoverySnapshot>();
  private recentArchiveCatalog?: {
    scope: string;
    entries: ExternalSessionHistoryEntry[];
    partial: boolean;
    at: number;
  };
  private readonly archiveLocations = new Map<
    string,
    { source: AttachedSessionSource; offset: number }
  >();
  private readonly registeredArchivePages = new Map<
    AttachedSessionSource,
    number
  >();
  private readonly archiveCursors = new Map<
    string,
    {
      id: string;
      cursor: AttachedSessionCursor;
      startsNearEnd: boolean;
      expires: number;
    }
  >();
  private readonly pendingDiscovery = new Map<
    AttachedSessionSource,
    { sessions: AttachedSessionDescriptor[]; next: number; recentOnly: boolean }
  >();
  private readonly adoptionLedger: AdoptionLedger;
  private readonly followUnattributed: boolean;

  constructor(private readonly options: AttachedSessionFollowServiceOptions) {
    assertUniqueAttachedSessionSourceKinds(options.sources);
    this.followUnattributed =
      options.followUnattributed ?? !isHostedTenantExecutionRequired();
    this.adoptionLedger =
      options.adoptionLedger ?? options.eventStore.createAdoptionLedger();
    this.pollIntervalMs = boundedPollInterval(
      options.pollIntervalMs ?? resolveAttachedSessionPollInterval(),
    );
    this.stopPollWaitMs =
      Number.isSafeInteger(options.stopPollWaitMs) &&
      (options.stopPollWaitMs as number) >= 0
        ? (options.stopPollWaitMs as number)
        : DEFAULT_STOP_POLL_WAIT_MS;
    this.maxSeenEventIds =
      Number.isInteger(options.maxSeenEventIds) &&
      (options.maxSeenEventIds ?? 0) > 0
        ? Math.min(options.maxSeenEventIds!, MAX_SEEN_EVENT_IDS)
        : MAX_SEEN_EVENT_IDS;
  }

  start(initialDelayMs = 0): void {
    if (this.backgroundRun) return;
    this.stopped = false;
    const run = new AbortController();
    this.backgroundRun = run;
    let delay = this.pollIntervalMs;
    const schedule = (nextDelay: number) => {
      this.timer = setTimeout(async () => {
        this.timer = undefined;
        let progressed = false;
        try {
          progressed = await this.runPoll(run.signal);
        } catch (error) {
          this.options.logger?.warn('Attached-session poll failed', {
            error: errorMessage(error),
          });
        }
        if (run.signal.aborted) return;
        delay = progressed
          ? this.pollIntervalMs
          : Math.max(
              this.pollIntervalMs,
              Math.min(IDLE_POLL_INTERVAL_MS, delay * 2),
            );
        schedule(delay);
      }, nextDelay);
      this.timer.unref?.();
    };
    schedule(initialDelayMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.backgroundRun?.abort();
    this.activeArchiveImport?.controller.abort();
    this.backgroundRun = undefined;
    this.pendingDiscovery.clear();
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    // A poll in flight could open a source's store handle after it closed;
    // let it finish first (its own failures are not the stop's), but only
    // for a bounded time: a hung source call must not block shutdown.
    const inFlight = [this.activePoll, this.archiveWork].filter(
      (work) => work !== undefined,
    );
    if (inFlight.length > 0) {
      let timer: NodeJS.Timeout | undefined;
      const settled = await Promise.race([
        Promise.allSettled(inFlight).then(() => 'settled' as const),
        new Promise<'timed-out'>((resolve) => {
          timer = setTimeout(() => resolve('timed-out'), this.stopPollWaitMs);
          timer.unref?.();
        }),
      ]);
      clearTimeout(timer);
      if (settled === 'timed-out') {
        this.options.logger?.warn(
          'Attached-session poll did not finish before stop; closing sources anyway',
          { waitedMs: this.stopPollWaitMs },
        );
      }
    }
    this.discoveries.clear();
    this.archiveCursors.clear();
    this.archivePages.clear();
    this.recentArchiveCatalog = undefined;
    this.archiveLocations.clear();
    this.registeredArchivePages.clear();
    // A source may hold store handles (OpenCode's SQLite connections) between
    // polls; none should outlive following.
    for (const source of this.options.sources) {
      try {
        source.close?.();
      } catch (error) {
        this.options.logger?.warn('Attached-session source failed to close', {
          source: sourceLabel(source),
          error: errorMessage(error),
        });
      }
    }
  }

  async pollNow(): Promise<void> {
    await this.runPoll();
  }

  private runPoll(background?: AbortSignal): Promise<boolean> {
    if (this.activePoll) return this.activePoll;
    if (this.archiveWork) return Promise.resolve(false);
    const poll = this.poll(background).finally(() => {
      if (this.activePoll === poll) this.activePoll = undefined;
    });
    this.activePoll = poll;
    return poll;
  }

  /**
   * The candidate roots for one poll.
   *
   * Resolved ONCE per poll rather than once per discovered session: the
   * resolver performs live filesystem checks, and the previous per-session
   * `listProjects()` call was a cheap in-memory read. Every session in one
   * poll now sees one consistent snapshot of the project set, which is
   * strictly better for attribution than re-reading between sessions.
   */
  private async projectRoots(): Promise<AttachedProjectRoot[]> {
    if (this.options.resolveProjectRoots) {
      return await this.options.resolveProjectRoots();
    }
    return this.options.listProjects();
  }

  private async preparePollProjects() {
    const startedAt = performance.now();
    const projectRoots = await this.projectRoots();
    // From the very list this poll goes by, so no change since is missed.
    const keptOut = { by: projectsKeepingOut(projectRoots), at: startedAt };
    const paths = (
      this.options.pathProbe ?? sharedAttachedPathProbe()
    ).forPoll();
    await paths.prepare(
      projectRoots.map((project) => project.workingDirectory),
    );
    const locate = this.options.locateRepository;
    const repositories = locate
      ? createPollRepositories(async (path) => ({
          location: await locate(path),
          certain: true,
        }))
      : paths.repositories;
    const projectSlugs = new Set(projectRoots.map((project) => project.slug));
    return {
      projectRoots,
      paths,
      repositories,
      projectSlugs,
      keptOutSlugs: new Set(
        projectRoots
          .filter((project) => project.copyEngineChats === false)
          .map((project) => project.slug),
      ),
      keptOut,
    };
  }

  /** Whether that changed since this poll began; looked up once a second. */
  private keptOutChanged(keptOut: { by: string; at: number }): boolean {
    if (performance.now() - keptOut.at < KEPT_OUT_RECHECK_MS) return false;
    keptOut.at = performance.now();
    return projectsKeepingOut(this.options.listProjects()) !== keptOut.by;
  }

  private async discover(
    source: AttachedSessionSource,
    page?: AttachedSessionDiscoveryPage,
  ) {
    const startedAt = performance.now();
    let discovered: AttachedSessionDiscoveryResult;
    try {
      discovered = await source.discover(page);
    } catch {
      discovered = { outcome: 'unknown_source', sessions: [] };
    }
    attachedSessionDiscovery.add(1, {
      source: sourceLabel(source),
      outcome: discovered.outcome,
    });
    attachedSessionScanDuration.record(performance.now() - startedAt, {
      source: sourceLabel(source),
      outcome: discovered.outcome,
    });
    const snapshot = { ...discovered, at: Date.now() };
    if (page) {
      this.registeredArchivePages.set(source, page.offset);
      this.discoveries.delete(source);
    } else {
      this.registeredArchivePages.delete(source);
      this.discoveries.set(source, snapshot);
    }
    return snapshot;
  }

  private async poll(background?: AbortSignal): Promise<boolean> {
    const recentOnly = Boolean(background);
    const now = Date.now();
    let context:
      | Awaited<ReturnType<AttachedSessionFollowService['preparePollProjects']>>
      | undefined;
    let progressed = false;
    let outdated = false;
    // Read only when a poll finds a session outside every project.
    let outsideProjects: Promise<boolean> | undefined;
    const followOutsideProjects = () =>
      (outsideProjects ??= this.followUnattributed
        ? Promise.resolve(this.options.outsideProjectsEnabled?.() ?? true)
        : Promise.resolve(false));
    // #3386 review F2: one persisted-sessions read per poll, not per session.
    let snapshot: PollSessionSnapshot | undefined;
    const sessions = () =>
      (snapshot ??= new PollSessionSnapshot(
        this.options.eventStore.readSessions(),
      ));
    const startedAt = performance.now();
    const sources = this.options.sources;
    const spentBudget = () =>
      Boolean(
        background &&
          performance.now() - startedAt >= BACKGROUND_WORK_BUDGET_MS,
      );
    for (let index = 0; index < sources.length; index++) {
      if (background?.aborted) break;
      if (index > 0 && spentBudget()) return true;
      const sourceIndex = background ? this.nextBackgroundSource : index;
      const source = sources[sourceIndex]!;
      if (background)
        this.nextBackgroundSource = (sourceIndex + 1) % sources.length;
      if (
        !background ||
        this.pendingDiscovery.get(source)?.recentOnly !== recentOnly
      ) {
        this.pendingDiscovery.delete(source);
      }
      const pending = this.pendingDiscovery.get(source) ?? {
        sessions: (await this.discover(source)).sessions.filter(
          ({ modifiedAtMs }) =>
            !recentOnly ||
            modifiedAtMs === undefined ||
            !Number.isFinite(modifiedAtMs) ||
            (modifiedAtMs >= now - BACKGROUND_RECENCY_MS &&
              modifiedAtMs <= now + ATTACHED_SOURCE_CLOCK_SKEW_MS),
        ),
        next: 0,
        recentOnly,
      };
      if (background?.aborted) break;
      const end = background
        ? pending.next + BACKGROUND_SESSIONS_PER_SOURCE
        : pending.sessions.length;
      const batch = pending.sessions.slice(pending.next, end);
      if (batch.length === 0) {
        this.pendingDiscovery.delete(source);
        continue;
      }
      context ??= await this.preparePollProjects();
      const {
        projectRoots,
        paths,
        repositories,
        projectSlugs,
        keptOutSlugs,
        keptOut,
      } = context;
      await prepareSessionFolders(
        paths,
        repositories.locate,
        batch,
        projectRoots,
      );
      let followedSessions = 0;
      let position = pending.next;
      let lastFollowYieldAt = performance.now();
      for (const observed of batch) {
        if (background?.aborted || (position > pending.next && spentBudget()))
          break;
        if (this.keptOutChanged(keptOut)) {
          outdated = true;
          break;
        }
        position++;
        if (
          observed.provider !== source.provider ||
          (observed.affinity !== undefined &&
            !isSessionSourceAffinity(observed.affinity))
        ) {
          attachedSessionDiscovery.add(1, {
            source: sourceLabel(source),
            outcome: 'rejected_candidate',
          });
          continue;
        }
        const session: AttachedSessionDescriptor = Object.freeze({
          provider: observed.provider,
          sessionId: observed.sessionId,
          threadId: observed.threadId,
          cwd: observed.cwd,
          createdAt: observed.createdAt,
          sourceHandle: observed.sourceHandle,
          ...(observed.affinity
            ? { affinity: snapshotSessionSourceAffinity(observed.affinity) }
            : {}),
        });
        let attribution = await resolveAttachedSessionProject(
          session.cwd,
          projectRoots,
          repositories.locate,
          paths.canonical,
        );
        attachedSessionProjectAttribution.add(1, {
          source: sourceLabel(source),
          state: attribution.state,
        });
        // The Project this chat belongs to keeps such chats out. Asked before
        // anything is read, so not one message of it is copied.
        if (projectKeepsChatOut(attribution, keptOutSlugs)) continue;
        // An ambiguous attribution is still followed: the session is real and
        // dropping it would hide a live external session entirely. What it
        // does NOT get is a slug it hasn't earned (archive#1462). The same
        // holds for an unattributed one (#3386), except on a hosted Station
        // or when the operator turned it off.
        // #3406 delta D1: a session whose folder could not be read this poll
        // is unattributed only for want of an answer. If the log already
        // names its project it is still followed, and `follow()` keeps that
        // project; anything else outside every project is skipped as before.
        let onlyWithStoredProject = false;
        if (
          !(await chatIsOutsideForCertain(
            session.cwd,
            projectRoots,
            paths,
            repositories,
          ))
        ) {
          // Nothing is decided on a guess: only a chat whose Project the log
          // already names, and which copies, goes on this poll.
          attribution = { state: 'unattributed' };
          onlyWithStoredProject = true;
        } else if (
          attribution.state === 'unattributed' &&
          !(await followOutsideProjects())
        ) {
          if (!session.cwd || paths.canonical(session.cwd) !== undefined)
            continue;
          onlyWithStoredProject = true;
        }
        const changed = await this.follow(
          source,
          session,
          attribution,
          sessions(),
          projectSlugs,
          onlyWithStoredProject,
          keptOutSlugs,
        );
        progressed ||= changed === true;
        followedSessions += 1;
        // `follow()` performs synchronous EventStore reads and writes. Its
        // source calls can resolve immediately, which otherwise chains every
        // following session through Promise microtasks and prevents HTTP/timer
        // work from running on a large persisted attached-session set.
        if (
          followedSessions % FOLLOW_YIELD_EVERY === 0 ||
          performance.now() - lastFollowYieldAt >= FOLLOW_WORK_SLICE_MS
        ) {
          await yieldEventLoop();
          lastFollowYieldAt = performance.now();
        }
      }
      if (!background?.aborted && position < pending.sessions.length) {
        this.pendingDiscovery.set(source, {
          sessions: pending.sessions,
          next: position,
          recentOnly,
        });
        progressed = true;
      } else {
        this.pendingDiscovery.delete(source);
      }
      if (outdated) return true;
    }
    return progressed;
  }

  /**
   * `assertCurrent` is the caller's admission, rechecked before and after
   * each provider read: with a provider it also refuses one that has lost
   * consent. Without `input.provider`, only `input.providers` are read.
   */
  listArchive(
    input: {
      offset: number;
      search: string;
      provider?: string;
      providers?: readonly string[];
    },
    assertCurrent: ArchiveAdmission,
  ): Promise<ExternalSessionHistoryPage> {
    return this.withArchive(assertCurrent, async () => {
      const snapshot = new PollSessionSnapshot(
        this.options.eventStore.readSessions(),
      );
      const matches: ExternalSessionHistoryEntry[] = [];
      let nextSourceOffset: number | undefined;
      const sources = input.provider
        ? this.options.sources.filter(
            ({ provider }) => provider === input.provider,
          )
        : input.providers
          ? this.options.sources.filter(({ provider }) =>
              input.providers?.includes(provider),
            )
          : this.options.sources;
      const pagedSource =
        input.provider && sources.length === 1 && !sources[0]?.metadataOnly;
      const searchTerm = input.search.toLowerCase();
      const catalogScope = JSON.stringify([
        input.provider,
        searchTerm,
        sources.map(({ kind }) => kind),
      ]);
      const recent = this.recentArchiveCatalog;
      if (
        !pagedSource &&
        input.offset > 0 &&
        recent?.scope === catalogScope &&
        Date.now() - recent.at < DISCOVERY_SNAPSHOT_MS
      ) {
        return recentArchivePage(recent.entries, recent.partial, input.offset);
      }

      const reservations = this.adoptionLedger.reservations();
      let partial = false;
      for (const source of sources) {
        assertCurrent(source.provider);
        const found = pagedSource
          ? await this.archiveSourcePage(source, input.offset)
          : await this.archiveDiscovery(source);
        nextSourceOffset = found.nextOffset;
        assertCurrent(source.provider);
        partial ||= found.outcome !== 'ok' && found.outcome !== 'missing_root';
        for (const descriptor of found.sessions) {
          if (!this.canBrowse(source, descriptor, snapshot, reservations))
            continue;
          const search =
            `${descriptor.cwd} ${descriptor.provider} ${descriptor.sessionId}`.toLowerCase();
          if (!search.includes(searchTerm)) continue;
          const id = archiveId(source, descriptor);
          if (pagedSource) {
            this.archiveLocations.delete(id);
            this.archiveLocations.set(id, { source, offset: input.offset });
            if (this.archiveLocations.size > ARCHIVE_SELECTION_LIMIT) {
              const oldest = this.archiveLocations.keys().next().value;
              if (oldest) this.archiveLocations.delete(oldest);
            }
          }
          matches.push({
            id,
            provider: descriptor.provider,
            cwd: descriptor.cwd,
            updatedAt:
              Number.isFinite(descriptor.modifiedAtMs) &&
              Math.abs(descriptor.modifiedAtMs!) <= 8.64e15
                ? new Date(descriptor.modifiedAtMs!).toISOString()
                : descriptor.createdAt,
            hasTranscript: !source.metadataOnly,
          });
        }
        await yieldEventLoop();
      }
      assertCurrent();
      matches.sort(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
      );
      if (pagedSource) {
        if (
          nextSourceOffset !== undefined &&
          nextSourceOffset > ARCHIVE_MAX_OFFSET
        ) {
          partial = true;
          nextSourceOffset = undefined;
        }
        return {
          sessions: matches,
          nextOffset: nextSourceOffset ?? null,
          partial,
        };
      }
      this.recentArchiveCatalog = {
        scope: catalogScope,
        entries: matches,
        partial,
        at: Date.now(),
      };
      return recentArchivePage(matches, partial, input.offset);
    });
  }

  readArchive(
    id: string,
    cursorToken: string | undefined,
    fromStart: boolean,
    admission: ArchiveAdmission,
  ): Promise<ExternalSessionTranscriptPage> {
    return this.withArchive(admission, async () => {
      const { source, descriptor } = await this.archiveSession(id, admission);
      const assertCurrent = () => admission(source.provider);
      const previous = cursorToken
        ? this.archiveCursors.get(cursorToken)
        : undefined;
      if (
        cursorToken &&
        (!previous || previous.id !== id || previous.expires < Date.now())
      ) {
        throw new ExternalSessionHistoryUnavailable(
          409,
          'Reopen the conversation to refresh its transcript.',
        );
      }
      const cursor =
        previous?.cursor ??
        (source.initialCursor
          ? fromStart
            ? { offset: 0 }
            : await source.initialCursor(descriptor)
          : 0);
      if (cursor === undefined) {
        throw new ExternalSessionHistoryUnavailable(
          409,
          'This transcript changed. Reopen the conversation.',
        );
      }
      const startsNearEnd =
        previous?.startsNearEnd ??
        (typeof cursor !== 'number' && cursor.offset > 0);
      assertCurrent();
      const read = await source.read(descriptor, cursor);
      assertCurrent();
      if (
        read.outcome === 'unknown_source' ||
        read.outcome === 'rejected_candidate' ||
        !validAttachedSessionCursor(read.cursor) ||
        read.events.some(
          (event) =>
            event.provider !== source.provider ||
            event.threadId !== descriptor.threadId,
        )
      ) {
        throw new ExternalSessionHistoryUnavailable(
          409,
          'This transcript changed. Reopen the conversation.',
        );
      }
      let nextCursor: string | null = null;
      if (read.hasMore && !sameBoundedPersistedValues(cursor, read.cursor)) {
        nextCursor = randomUUID();
        this.archiveCursors.set(nextCursor, {
          id,
          cursor: read.cursor,
          startsNearEnd,
          expires: Date.now() + 300_000,
        });
        if (this.archiveCursors.size > ARCHIVE_READ_CURSORS) {
          const oldest = this.archiveCursors.keys().next().value;
          if (oldest) this.archiveCursors.delete(oldest);
        }
      }
      return { ...archiveText(read.events), nextCursor, startsNearEnd };
    });
  }

  async importArchive(
    id: string,
    operationId: string,
    assertAdmission: ArchiveAdmission,
    requestSignal: AbortSignal,
  ): Promise<ExternalSessionHistoryImport> {
    const controller = new AbortController();
    const signal = AbortSignal.any([requestSignal, controller.signal]);
    const admission: ArchiveAdmission = (provider) => {
      assertAdmission(provider);
      if (
        (this.canceledArchiveImports.get(`${id}:${operationId}`) ?? 0) >
        Date.now()
      ) {
        throw new ExternalSessionHistoryUnavailable(409, 'Import canceled.');
      }
      if (signal.aborted) {
        throw new ExternalSessionHistoryUnavailable(409, 'Import canceled.');
      }
    };
    const work = this.withArchive(admission, async () => {
      const { source, descriptor, snapshot } = await this.archiveSession(
        id,
        admission,
      );
      // Every later check, including each one before a write, also asks
      // whether this conversation's provider is still consented.
      const assertCurrent = () => admission(source.provider);
      // An import that would create this conversation saves it whole or not
      // at all: a canceled, refused or failed request (preview turned off,
      // owner standing lost, source unreadable) must not leave an envelope
      // naming the provider session and its folder that nobody imported.
      // That includes the provider's consent being withdrawn mid-import.
      // Polls are paused while archive work runs, so nothing else writes
      // this thread in between. Pages committed by an EARLIER request stay.
      const creates =
        !snapshot.get(descriptor.threadId) &&
        this.options.eventStore.countEventsByThread(descriptor.threadId) === 0;
      try {
        const { projectRoots, paths, repositories, projectSlugs } =
          await this.preparePollProjects();
        assertCurrent();
        await prepareSessionFolders(
          paths,
          repositories.locate,
          [descriptor],
          projectRoots,
        );
        const attribution = await resolveAttachedSessionProject(
          descriptor.cwd,
          projectRoots,
          repositories.locate,
          paths.canonical,
        );
        assertCurrent();
        let more = false;
        for (let page = 0; page < ARCHIVE_IMPORT_PAGES_PER_REQUEST; page++) {
          more =
            (await this.follow(
              source,
              descriptor,
              attribution,
              snapshot,
              projectSlugs,
              false,
              // A person chose this conversation; the Project's switch is
              // about what Station copies by itself.
              undefined,
              { assertCurrent, signal },
            )) === true;
          if (!more) break;
          await yieldEventLoop();
        }
        assertCurrent();
        const persisted = this.options.eventStore.readSessionByThread(
          descriptor.threadId,
        );
        if (
          persisted?.controlMode !== 'read-only-attached' ||
          !sameAttachedSourceSubject(persisted, source, descriptor)
        ) {
          throw new ExternalSessionHistoryUnavailable(
            409,
            'This conversation could not be saved.',
          );
        }
        return { threadId: persisted.threadId, more };
      } catch (error) {
        if (creates) await this.discardUnsavedImport(descriptor.threadId);
        throw error;
      }
    });
    const operation = { id, operationId, controller, work };
    this.activeArchiveImport = operation;
    try {
      return await work;
    } finally {
      if (this.activeArchiveImport === operation)
        this.activeArchiveImport = undefined;
    }
  }

  /** Removes every fact a failed first import wrote for its thread. */
  private async discardUnsavedImport(threadId: string): Promise<void> {
    this.followStates.delete(threadId);
    try {
      await this.deleteAttachedAlias(threadId);
    } catch (error) {
      this.options.logger?.warn(
        'A canceled third-party history import could not be removed',
        {
          threadId,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }

  async cancelArchiveImport(id: string, operationId: string): Promise<void> {
    const key = `${id}:${operationId}`;
    this.canceledArchiveImports.delete(key);
    this.canceledArchiveImports.set(key, Date.now() + 300_000);
    if (this.canceledArchiveImports.size > ARCHIVE_READ_CURSORS) {
      const oldest = this.canceledArchiveImports.keys().next().value;
      if (oldest) this.canceledArchiveImports.delete(oldest);
    }
    const active = this.activeArchiveImport;
    if (active?.id === id && active.operationId === operationId) {
      active.controller.abort(
        new ExternalSessionHistoryUnavailable(409, 'Import canceled.'),
      );
      await active.work.catch(() => undefined);
    }
  }

  private withArchive<T>(
    assertCurrent: ArchiveAdmission,
    operation: () => Promise<T>,
  ): Promise<T> {
    assertCurrent();
    if (this.stopped)
      throw new ExternalSessionHistoryUnavailable(
        409,
        'Station is shutting down.',
      );
    if (this.archiveWork) {
      throw new ExternalSessionHistoryUnavailable(
        409,
        'Another conversation request is in progress. Try again.',
        'external_history_busy',
      );
    }
    const activePoll = this.activePoll;
    const work = Promise.resolve()
      .then(async () => {
        // Discovery replaces each provider's handle registry.
        await activePoll?.catch(() => undefined);
        assertCurrent();
        return operation();
      })
      .finally(() => {
        if (this.archiveWork === work) this.archiveWork = undefined;
      });
    this.archiveWork = work;
    return work;
  }

  private async archiveDiscovery(
    source: AttachedSessionSource,
  ): Promise<DiscoverySnapshot> {
    const cached = this.discoveries.get(source);
    if (cached && Date.now() - cached.at < DISCOVERY_SNAPSHOT_MS) return cached;
    this.pendingDiscovery.delete(source);
    return this.discover(source);
  }

  private async archiveSourcePage(
    source: AttachedSessionSource,
    offset: number,
  ) {
    const key = `${source.kind}:${offset}`;
    const cached = this.archivePages.get(key);
    if (cached && Date.now() - cached.at < DISCOVERY_SNAPSHOT_MS) return cached;
    this.pendingDiscovery.delete(source);
    const result = await this.discover(source, {
      offset,
      limit: ARCHIVE_PAGE_SIZE,
    });
    this.archivePages.delete(key);
    this.archivePages.set(key, result);
    if (this.archivePages.size > ARCHIVE_PAGE_CACHE_LIMIT) {
      const oldest = this.archivePages.keys().next().value;
      if (oldest) this.archivePages.delete(oldest);
    }
    return result;
  }

  private canBrowse(
    source: AttachedSessionSource,
    descriptor: AttachedSessionDescriptor,
    snapshot: PollSessionSnapshot,
    reservations?: ReturnType<AdoptionLedger['reservations']>,
  ): boolean {
    const stored = snapshot.get(descriptor.threadId);
    return (
      descriptor.provider === source.provider &&
      (descriptor.affinity === undefined ||
        isSessionSourceAffinity(descriptor.affinity)) &&
      (!stored ||
        (stored.controlMode === 'read-only-attached' &&
          !stored.tenantExecutionContext)) &&
      !attachedSessionAffinityConflicts(stored, descriptor) &&
      !this.isStationOwnedProviderCursor(
        source,
        descriptor,
        snapshot,
        reservations,
      )
    );
  }

  private async archiveSession(id: string, assertCurrent: ArchiveAdmission) {
    const snapshot = new PollSessionSnapshot(
      this.options.eventStore.readSessions(),
    );
    const location = this.archiveLocations.get(id);
    if (location) {
      const { source, offset } = location;
      assertCurrent(source.provider);
      const key = `${source.kind}:${offset}`;
      const found =
        this.registeredArchivePages.get(source) === offset
          ? this.archivePages.get(key)
          : undefined;
      if (!found) this.archivePages.delete(key);
      const page = found ?? (await this.archiveSourcePage(source, offset));
      assertCurrent(source.provider);
      const descriptor = page.sessions.find(
        (item) => archiveId(source, item) === id,
      );
      if (descriptor && this.canBrowse(source, descriptor, snapshot)) {
        return { source, descriptor, snapshot };
      }
    }
    for (const source of this.options.sources) {
      assertCurrent();
      if (source.metadataOnly) continue;
      const cached = this.discoveries.get(source);
      if (!cached?.sessions.some((item) => archiveId(source, item) === id))
        continue;
      // The id names this provider's conversation: refuse before reading it.
      assertCurrent(source.provider);
      const found = await this.archiveDiscovery(source);
      const descriptor = found.sessions.find(
        (item) => archiveId(source, item) === id,
      );
      assertCurrent(source.provider);
      if (descriptor && this.canBrowse(source, descriptor, snapshot)) {
        return { source, descriptor, snapshot };
      }
    }
    throw new ExternalSessionHistoryUnavailable(
      404,
      'Reopen third-party history to refresh this conversation.',
    );
  }

  private async follow(
    source: AttachedSessionSource,
    descriptor: AttachedSessionDescriptor,
    attribution: AttachedProjectAttribution,
    snapshot: PollSessionSnapshot,
    projectSlugs: ReadonlySet<string>,
    onlyWithStoredProject = false,
    keptOutSlugs?: ReadonlySet<string>,
    manual?: { assertCurrent: () => void; signal: AbortSignal },
  ): Promise<boolean | undefined> {
    manual?.assertCurrent();
    const persisted = snapshot.get(descriptor.threadId);
    if (persisted && persisted.controlMode !== 'read-only-attached') {
      this.rejectFollow(source, descriptor);
      return;
    }
    // A bound subject cannot be replaced under the live authorizer's old
    // tenant binding. Keep the original subject intact; import no new one.
    if (
      !sameAttachedSourceSubject(persisted, source, descriptor) &&
      !this.admitAttachedSubject(source, descriptor, persisted)
    ) {
      this.rejectFollow(source, descriptor);
      return;
    }
    // A stable Station thread id may outlive the configured source home (Claude
    // derives it from the native session id). Never combine the old attachment
    // with a newly discovered home under that same id. Legacy attachments with
    // no affinity are allowed to migrate, but their cursor is not reusable, so
    // the new source must replay from its beginning before gaining an affinity.
    if (attachedSessionAffinityConflicts(persisted, descriptor)) {
      attachedSessionDiscovery.add(1, {
        source: sourceLabel(source),
        outcome: 'rejected_candidate',
      });
      return;
    }
    const state = await this.followState(source, descriptor, snapshot);
    manual?.assertCurrent();
    const stillAdmitted = () => {
      manual?.assertCurrent();
      return this.admitAttachedSubject(source, descriptor, persisted);
    };
    // archive#1997: one persisted-sessions snapshot for both the ownership
    // check and the alias lookup. Every scan is synchronous sqlite + JSON
    // parsing on the main thread, so the snapshot is passed into followState
    // (and, #3386 F2, shared by every session of the poll).
    if (this.isStationOwnedProviderCursor(source, descriptor, snapshot)) {
      const alias = snapshot.get(descriptor.threadId);
      if (alias?.controlMode === 'read-only-attached') {
        await this.deleteAttachedAlias(descriptor.threadId);
      }
      state.ownership = 'collision';
    }
    if (state.ownership === 'collision') return;
    const fingerprint = attributionFingerprint(attribution);
    // #3386: "no project claims it now" never replaces a project the log
    // already names. The common cause is a removed worktree, whose folder no
    // longer leads to its repository, and re-filing every such session under
    // No project would erase a correct attribution for a missing folder.
    // Review F5: unless a project it names no longer exists — a deleted
    // project's sessions move to No project. Delta review D3: an EMPTY
    // project set is not evidence of deletion — `listProjects()` answers
    // `[]` when the projects directory is missing or unreadable — so one
    // such poll never drops a project from every session that names one.
    const keepsStoredAttribution =
      attribution.state === 'unattributed' &&
      state.storedAttribution !== undefined &&
      (projectSlugs.size === 0 ||
        storedProjectsStillExist(state.storedAttribution, projectSlugs));
    // #3406 delta D1: with sessions outside projects not followed, an
    // unreadable folder's session continues only under the project it has.
    if (
      onlyWithStoredProject &&
      !(keepsStoredAttribution && state.storedAttribution !== 'unattributed')
    )
      return;
    // The folder no longer leads to the Project (a removed worktree), but the
    // log still names it, and that Project keeps its chats out.
    if (
      keepsStoredAttribution &&
      storedProjectSlugs(state.storedAttribution).some((slug) =>
        keptOutSlugs?.has(slug),
      )
    )
      return;
    let publicationAttempted = false;
    if (
      state.storedAttribution !== fingerprint &&
      !keepsStoredAttribution &&
      !(
        attribution.state === 'unattributed' &&
        state.unresolvedAttributionAnchor
      )
    ) {
      let envelopeWrites = 0;
      let lastEnvelopeYieldAt = performance.now();
      for (const event of attachedSessionEnvelope(
        descriptor,
        attribution,
        fingerprint,
        state.latestEventAt,
        state.storedAttribution ?? state.unresolvedAttributionAnchor,
      )) {
        if (!state.seen.has(event.eventId)) {
          if (!stillAdmitted()) {
            this.rejectFollow(source, descriptor);
            return;
          }
          publicationAttempted = true;
          const committed = await this.appendIngestibleEvent(
            state,
            event,
            stillAdmitted,
          );
          if (committed === 'stale') {
            this.rejectFollow(source, descriptor);
            return;
          }
          if (committed && event.method === 'session.configured') {
            state.storedAttribution = fingerprint;
            state.unresolvedAttributionAnchor = undefined;
          }
          envelopeWrites += 1;
          if (
            envelopeWrites % APPEND_YIELD_EVERY === 0 ||
            performance.now() - lastEnvelopeYieldAt >= FOLLOW_WORK_SLICE_MS
          ) {
            await yieldEventLoop();
            lastEnvelopeYieldAt = performance.now();
          }
        }
      }
    }
    if (!state.ownerRecorded) {
      // Every envelope event carries the owner, so a fresh envelope usually
      // recorded it already; otherwise append the owner record.
      if (
        this.options.eventStore.findSessionOwnerUserId(descriptor.threadId) ===
        undefined
      ) {
        if (!stillAdmitted()) {
          this.rejectFollow(source, descriptor);
          return;
        }
        publicationAttempted = true;
        const record = attachedSessionOwnerRecord(
          descriptor,
          state.latestEventAt,
        );
        await this.appendAndPublish(
          record,
          (error) => {
            // Retried every poll (below), but a deterministic refusal is
            // logged once per thread, not once per poll.
            if (!state.ownerRecordRefusalLogged) {
              state.ownerRecordRefusalLogged = true;
              this.options.logger?.warn(
                'Attached-session owner record cannot be persisted; the session stays unreadable until it can',
                { threadId: record.threadId, error: error.message },
              );
            }
          },
          manual ? stillAdmitted : undefined,
        );
      }
      // Marked only once the log actually holds an owner: a write the store
      // refused (a skipped ingress error) is retried on the next poll.
      state.ownerRecorded =
        this.options.eventStore.findSessionOwnerUserId(descriptor.threadId) !==
        undefined;
    }

    if (
      publicationAttempted &&
      !this.admitAttachedSubject(source, descriptor, persisted)
    ) {
      this.rejectFollow(source, descriptor);
      return;
    }
    const priorCursor = state.cursors.get(sourceCursorKey(source));
    let reusableCursor = cursorMatchesSource(priorCursor, source, descriptor)
      ? priorCursor.cursor
      : undefined;
    let anchorPersisted = false;
    if (
      source.initialCursor &&
      (reusableCursor === undefined || reusableCursor === 0)
    ) {
      if (manual) reusableCursor = { offset: 0 };
      else {
        const anchor = await source.initialCursor(descriptor);
        if (anchor === undefined) return;
        if (!validAttachedSessionCursor(anchor)) {
          throw new Error(
            'Attached session source returned an invalid initial cursor.',
          );
        }
        // #3708: no observable page may depend on a moving cold-read window.
        // A legacy row gains affinity only after a successful read. Its migration
        // anchor stays in memory until then; other rows pin it before read().
        const migratingLegacyAffinity =
          persisted?.controlMode === 'read-only-attached' &&
          !persisted.attachedSource?.affinity &&
          descriptor.affinity !== undefined;
        if (!migratingLegacyAffinity) {
          if (
            !(await this.persistAttachedSession(
              source,
              descriptor,
              snapshot,
              anchor,
            ))
          ) {
            this.rejectFollow(source, descriptor);
            return;
          }
          anchorPersisted = true;
        }
        reusableCursor = anchor;
        state.cursors.set(sourceCursorKey(source), {
          provider: source.provider,
          sourceKind: source.kind,
          sourceHandle: descriptor.sourceHandle,
          ...(descriptor.affinity
            ? { affinity: snapshotSessionSourceAffinity(descriptor.affinity) }
            : {}),
          cursor: anchor,
        });
      }
    }
    let read: AttachedSessionReadResult;
    try {
      read = await source.read(descriptor, reusableCursor);
      if (!validAttachedSessionCursor(read.cursor)) {
        throw new Error('Attached session source returned an invalid cursor.');
      }
      if (
        read.events.some(
          (event) =>
            event.provider !== source.provider ||
            event.threadId !== descriptor.threadId,
        )
      ) {
        throw new Error(
          'Attached session source returned an out-of-scope event.',
        );
      }
    } catch {
      if (manual)
        throw new ExternalSessionHistoryUnavailable(
          409,
          'The transcript could not be read. Try the import again.',
        );
      // Preserve an already durable cursor even when this observation fails.
      // A later successful poll can continue without replaying the source.
      // In particular, do not grant a legacy attachment a newly discovered
      // affinity until that source has completed one successful bounded read.
      if (!persisted && !anchorPersisted) {
        await this.persistAttachedSession(
          source,
          descriptor,
          snapshot,
          reusableCursor,
        );
      }
      attachedSessionDiscovery.add(1, {
        source: sourceLabel(source),
        outcome: 'unknown_source',
      });
      return;
    }
    manual?.assertCurrent();
    if (
      manual &&
      (read.outcome === 'unknown_source' ||
        read.outcome === 'rejected_candidate')
    ) {
      throw new ExternalSessionHistoryUnavailable(
        409,
        'This transcript changed. Reopen the conversation.',
      );
    }
    const persistedEventIds = this.options.eventStore.existingEventIds(
      read.events.map((event) => event.eventId),
    );
    const hasNewEvents = read.events.some(
      (event) =>
        !state.seen.has(event.eventId) && !persistedEventIds.has(event.eventId),
    );
    // Revalidate the current row after source.read yielded, before any page
    // import or meaningful attachment write. Never advance progress here.
    if (
      !(await this.persistAttachedSession(
        source,
        descriptor,
        snapshot,
        reusableCursor,
        hasNewEvents,
        undefined,
        manual?.assertCurrent,
      ))
    ) {
      this.rejectFollow(source, descriptor);
      return;
    }
    // Check the current row semantically once per page, then let each append
    // compare cheap raw columns inside its own queued write: another writer
    // may run between any two appends, and a full row parse per event made
    // large backfills pay for it.
    let attachmentFingerprint: string | undefined;
    if (hasNewEvents) {
      const current = this.options.eventStore.readSessionByThread(
        descriptor.threadId,
      );
      if (
        current?.controlMode !== 'read-only-attached' ||
        !sameAttachedSourceSubject(current, source, descriptor) ||
        !sameBoundedPersistedValues(
          current.resumeCursor,
          snapshot.get(descriptor.threadId)?.resumeCursor,
        )
      ) {
        this.refuseStaleWrite(source, descriptor, 'event');
        return;
      }
      attachmentFingerprint =
        this.options.eventStore.sessionAttachmentFingerprint(
          descriptor.threadId,
        );
    }
    const attachmentUnchanged = () => {
      manual?.assertCurrent();
      return (
        attachmentFingerprint !== undefined &&
        this.options.eventStore.sessionAttachmentFingerprint(
          descriptor.threadId,
        ) === attachmentFingerprint
      );
    };
    let appendOperations = 0;
    let lastAppendYieldAt = performance.now();
    for (const event of read.events) {
      if (
        event.threadId !== descriptor.threadId ||
        state.seen.has(event.eventId) ||
        persistedEventIds.has(event.eventId)
      ) {
        continue;
      }
      manual?.signal.throwIfAborted();
      const appended = await this.appendIngestibleEvent(
        state,
        event,
        attachmentUnchanged,
      );
      if (appended === 'stale') {
        this.refuseStaleWrite(source, descriptor, 'event');
        return;
      }
      if (appended) {
        if (!state.latestEventAt || event.createdAt > state.latestEventAt) {
          state.latestEventAt = event.createdAt;
        }
        attachedSessionEventsImported.add(1, {
          source: sourceLabel(source),
          method: event.method,
        });
      }
      appendOperations += 1;
      // Refused and raced duplicate attempts still consume work; slicing
      // must not depend on the count of newly committed events.
      if (
        appendOperations % APPEND_YIELD_EVERY === 0 ||
        performance.now() - lastAppendYieldAt >= FOLLOW_WORK_SLICE_MS
      ) {
        await yieldEventLoop();
        lastAppendYieldAt = performance.now();
      }
    }
    manual?.assertCurrent();
    if (
      !(await this.persistAttachedSession(
        source,
        descriptor,
        snapshot,
        read.cursor,
        false,
        read.sourceWriteAt,
        manual?.assertCurrent,
      ))
    ) {
      this.rejectFollow(source, descriptor);
      return;
    }
    state.cursors.set(sourceCursorKey(source), {
      provider: source.provider,
      sourceKind: source.kind,
      sourceHandle: descriptor.sourceHandle,
      ...(descriptor.affinity
        ? { affinity: snapshotSessionSourceAffinity(descriptor.affinity) }
        : {}),
      cursor: read.cursor,
    });
    if (manual)
      return (
        read.hasMore && !sameBoundedPersistedValues(reusableCursor, read.cursor)
      );
    return (
      !persisted ||
      publicationAttempted ||
      hasNewEvents ||
      !sameBoundedPersistedValues(reusableCursor, read.cursor) ||
      persisted.attachedSource?.lastWriteAt !==
        snapshot.get(descriptor.threadId)?.attachedSource?.lastWriteAt
    );
  }

  private async followState(
    source: AttachedSessionSource,
    descriptor: AttachedSessionDescriptor,
    snapshot: PollSessionSnapshot,
  ): Promise<FollowState> {
    const cached = this.followStates.get(descriptor.threadId);
    if (cached) {
      const owned = this.isStationOwnedProviderCursor(
        source,
        descriptor,
        snapshot,
      );
      if (owned) {
        const alias = snapshot.get(descriptor.threadId);
        if (alias?.controlMode === 'read-only-attached') {
          await this.deleteAttachedAlias(descriptor.threadId);
        }
        cached.ownership = 'collision';
      }
      this.followStates.delete(descriptor.threadId);
      // Its copy was deleted and it is copied again: what was remembered of the
      // first copy would leave out everything that one had.
      const copiedAgain =
        !owned &&
        !snapshot.get(descriptor.threadId) &&
        (cached.ownership === 'collision' ||
          cached.cursors.size > 0 ||
          cached.seen.size > 0);
      if (!copiedAgain) {
        this.followStates.set(descriptor.threadId, cached);
        return cached;
      }
    }

    const persisted = snapshot.get(descriptor.threadId);
    const isStationOwnedProviderCursor = this.isStationOwnedProviderCursor(
      source,
      descriptor,
      snapshot,
    );
    if (
      isStationOwnedProviderCursor &&
      persisted?.controlMode === 'read-only-attached'
    ) {
      await this.deleteAttachedAlias(descriptor.threadId);
    }
    // archive#1867 class: never materialize the full thread via listEvents on
    // the cold path — large Claude-import threads (10k–20k events) held the
    // event loop inside sqlite3_step and made identity probes time out while
    // the port stayed bound.
    //
    // archive#3495: "ownership rows" was still an UNBOUNDED read. On a thread
    // this service had itself grown to 259,286 `session.started` rows it cost
    // ~1.2 GB of parsed payloads at boot with no client connected. Only ONE
    // fact is wanted — the attribution the newest `session.configured`
    // expresses — so a bounded newest-first window is enough, and the id no
    // longer depends on a COUNT of the log (see `envelopeEventId`), which is
    // what previously made "read every row" the only correct read.
    const configuredEvents =
      this.options.eventStore.listRecentConfiguredEventsByThread(
        descriptor.threadId,
        ATTRIBUTION_LOOKBACK_EVENTS,
      );
    const state: FollowState = {
      ownership:
        isStationOwnedProviderCursor ||
        (persisted && persisted.controlMode !== 'read-only-attached')
          ? 'collision'
          : 'attached',
      seen: new Map(),
      cursors: restoredAttachedSessionCursors(persisted, source, descriptor),
      ownerRecorded:
        this.options.eventStore.findSessionOwnerUserId(descriptor.threadId) !==
        undefined,
      ...persistedEnvelopeFacts(configuredEvents, {
        latestEventAt: this.options.eventStore.latestEventCreatedAtByThread(
          descriptor.threadId,
        ),
      }),
    };
    // Persistence is the authoritative idempotence boundary. The bounded
    // in-memory set only avoids repeated database work during steady-state
    // polling; restart and LRU eviction safely replay through INSERT IGNORE.
    this.followStates.set(descriptor.threadId, state);
    while (this.followStates.size > MAX_TRACKED_THREADS) {
      const oldest = this.followStates.keys().next().value;
      if (oldest === undefined) break;
      this.followStates.delete(oldest);
    }
    return state;
  }

  private isStationOwnedProviderCursor(
    source: AttachedSessionSource,
    descriptor: AttachedSessionDescriptor,
    snapshot: PollSessionSnapshot,
    reservations = this.adoptionLedger.reservations(),
  ): boolean {
    const adapter = this.options.adapterRegistry?.get(descriptor.provider);
    const matchesDescriptor = (resumeCursor: unknown) =>
      nativeSessionIdentityMatchesSource(
        providerNativeSessionIdentity(adapter, resumeCursor),
        descriptor.sessionId,
        descriptor.affinity,
      );
    return (
      this.isDeletedHere(descriptor) ||
      reservations.some(
        (reservation) =>
          reservation.provider === descriptor.provider &&
          matchesDescriptor(reservation.providerResumeCursor),
      ) ||
      snapshot.ownsNativeSession(descriptor, adapter) ||
      snapshot.ownedThroughSource(source, descriptor)
    );
  }

  /**
   * A chat deleted here has no Session left to own the engine's copy, and must
   * not come back as one from outside.
   */
  private isDeletedHere(descriptor: AttachedSessionDescriptor): boolean {
    const { conversationDeletions } = this.options.eventStore;
    return (
      conversationDeletions.isDeleted(descriptor.threadId) ||
      conversationDeletions.isDeletedNativeSession(
        descriptor.provider,
        descriptor.sessionId,
      )
    );
  }

  private admitAttachedSubject(
    source: AttachedSessionSource,
    descriptor: AttachedSessionDescriptor,
    observed: ProviderSession | undefined,
  ): boolean {
    const current = this.options.eventStore.readSessionByThread(
      descriptor.threadId,
    );
    if (
      this.isDeletedHere(descriptor) ||
      (observed && !current) ||
      (!observed && current) ||
      (current && current.controlMode !== 'read-only-attached') ||
      attachedSessionAffinityConflicts(current, descriptor) ||
      (current &&
        observed &&
        recordedAttachedSubjectChanged(observed, current)) ||
      (current &&
        comparableAttachedCursor(current.resumeCursor) &&
        !sameBoundedPersistedValues(
          current.resumeCursor,
          observed?.resumeCursor,
        ))
    )
      return false;
    return (
      sameAttachedSourceSubject(current, source, descriptor) ||
      (!current?.tenantExecutionContext &&
        this.options.canBindNewAttachedSubject?.(descriptor.threadId) !== false)
    );
  }

  private async persistAttachedSession(
    source: AttachedSessionSource,
    descriptor: AttachedSessionDescriptor,
    snapshot: PollSessionSnapshot,
    cursor?: AttachedSessionCursor,
    hasNewEvents = false,
    sourceWriteAt?: string,
    assertCurrent?: () => void,
  ): Promise<boolean> {
    const completedBoundary =
      source.continuationBoundary === 'completed-turn'
        ? readCompletedSourceBoundary(
            this.options.eventStore,
            descriptor.provider,
            descriptor.threadId,
          )
        : undefined;
    const observedAt = Date.now();
    const attachedFor = (previous: ProviderSession | undefined) => {
      const lastWriteAt = nextSourceWriteAt(
        sameAttachedSourceSubject(previous, source, descriptor)
          ? previous?.attachedSource?.lastWriteAt
          : undefined,
        sourceWriteAt,
        observedAt,
      );
      return {
        kind: source.kind,
        ...(completedBoundary ? { completedBoundary } : {}),
        externalSessionId: descriptor.sessionId,
        ...(descriptor.affinity
          ? { affinity: snapshotSessionSourceAffinity(descriptor.affinity) }
          : {}),
        ...(lastWriteAt ? { lastWriteAt } : {}),
      };
    };
    const candidateFor = (
      previous: ProviderSession | undefined,
    ): ProviderSession => {
      const attached = attachedFor(previous);
      const sameSourceSubject = sameAttachedSourceSubject(
        previous,
        source,
        descriptor,
      );
      return {
        provider: descriptor.provider,
        threadId: descriptor.threadId,
        status: 'ready',
        cwd: descriptor.cwd,
        createdAt: previous?.createdAt ?? descriptor.createdAt,
        updatedAt: previous?.updatedAt ?? descriptor.createdAt,
        // Retain server facts for the same source subject; discovery cannot
        // transfer tenant or lineage authority to a different kind/home/id.
        model: sameSourceSubject ? previous?.model : undefined,
        persistSession:
          previous?.persistSession === false
            ? false
            : sameSourceSubject
              ? previous?.persistSession
              : undefined,
        ephemeral: previous?.ephemeral,
        tenantExecutionContext: sameSourceSubject
          ? previous?.tenantExecutionContext
          : undefined,
        continuationSourceThreadId: sameSourceSubject
          ? previous?.continuationSourceThreadId
          : undefined,
        adoptionIdempotencyKey: sameSourceSubject
          ? previous?.adoptionIdempotencyKey
          : undefined,
        controlMode: 'read-only-attached',
        attachedSource: attached,
        ...(cursor === undefined
          ? {}
          : {
              resumeCursor: {
                kind: ATTACHED_SESSION_CURSOR_KIND,
                provider: descriptor.provider,
                sourceHandle: descriptor.sourceHandle,
                cursor,
              } satisfies PersistedAttachedSessionCursor,
            }),
      };
    };
    const observed = snapshot.get(descriptor.threadId);
    if (
      observed &&
      sameAttachedSessionPersistence(observed, candidateFor(observed)) &&
      !hasNewEvents
    )
      return true;

    // This single-row read owns currentness across source.read's await. It
    // is skipped entirely for a semantically unchanged, event-free page. It
    // runs inside the queued write so no other writer can interleave between
    // these checks and the upsert.
    const outcome = await this.options.eventStore.upsertSessionInBackgroundIf(
      descriptor.threadId,
      () => {
        assertCurrent?.();
        const current = this.options.eventStore.readSessionByThread(
          descriptor.threadId,
        );
        if (
          // Deleted while this page was read.
          this.isDeletedHere(descriptor) ||
          (observed && !current) ||
          (!observed && current) ||
          (current && current.controlMode !== 'read-only-attached') ||
          attachedSessionAffinityConflicts(current, descriptor) ||
          (!sameAttachedSourceSubject(current, source, descriptor) &&
            (current?.tenantExecutionContext ||
              this.options.canBindNewAttachedSubject?.(descriptor.threadId) ===
                false))
        )
          return false;
        if (
          current &&
          observed &&
          recordedAttachedSubjectChanged(observed, current)
        )
          return false;
        // A different writer advanced durable progress while this page was
        // read. Defer and rebuild follow state next poll; never overwrite it.
        if (
          current &&
          comparableAttachedCursor(current.resumeCursor) &&
          !sameBoundedPersistedValues(
            current.resumeCursor,
            observed?.resumeCursor,
          )
        )
          return false;
        const next = candidateFor(current);
        if (current && sameAttachedSessionPersistence(current, next))
          return true;
        // Do not migrate an idle row's old poll timestamp. Only a meaningful
        // metadata write needs the durable clock, including after a committed
        // event's publication failed before the cached clock advanced.
        next.updatedAt =
          this.options.eventStore.latestEventCreatedAtByThread(
            descriptor.threadId,
          ) ?? next.createdAt;
        return next;
      },
    );
    if (outcome === false) {
      this.logStaleWriteOnce(descriptor.threadId, 'session');
      return false;
    }
    this.staleWriteLogged.delete(descriptor.threadId);
    if (outcome === true) return true;
    snapshot.set(outcome);
    if (
      !sameBoundedPersistedValues(
        observed?.attachedSource?.completedBoundary,
        outcome.attachedSource?.completedBoundary,
      )
    ) {
      // The terminal transcript event can reach readers before this commit.
      // Wake the authorized summary reader once the completed boundary lands.
      this.options.eventBus.emit(
        SERVER_EVENTS.ORCHESTRATION_SESSION_PROJECTION_UPDATED,
        {
          threadId: descriptor.threadId,
          reason: ATTACHED_SESSION_CONTINUATION_REFRESH,
        },
      );
    }
    return true;
  }

  /** A refused write retries every poll, so it is logged once per thread. */
  private logStaleWriteOnce(threadId: string, write: 'session' | 'event') {
    if (this.staleWriteLogged.has(threadId)) return;
    this.staleWriteLogged.add(threadId);
    this.options.logger?.warn(
      'Attached-session write refused: the stored session changed since it was read; following stops until the next poll',
      { threadId, write },
    );
  }

  private refuseStaleWrite(
    source: AttachedSessionSource,
    descriptor: AttachedSessionDescriptor,
    write: 'session' | 'event',
  ): void {
    this.logStaleWriteOnce(descriptor.threadId, write);
    this.rejectFollow(source, descriptor);
  }

  private rejectFollow(
    source: AttachedSessionSource,
    descriptor: AttachedSessionDescriptor,
  ): void {
    this.followStates.delete(descriptor.threadId);
    attachedSessionDiscovery.add(1, {
      source: sourceLabel(source),
      outcome: 'rejected_candidate',
    });
  }

  /** Deleting the alias removes its recorded owner, so the cached one goes too. */
  private async deleteAttachedAlias(threadId: string): Promise<void> {
    await this.options.eventStore.deleteThreadInBackground(threadId);
    this.options.invalidateSessionOwner?.(threadId);
  }

  /**
   * archive#1399 fix round 2, B1 (independent review) — a SECOND
   * provenance-sanitizing writer, sibling to
   * `OrchestrationService#publishCanonicalEvent`. This service imports
   * source events straight off an attached transcript
   * (`claude-transcript-session-source.ts`'s `mapToolResult` builds a
   * `tool.completed` event with `output: raw.content` — unvalidated
   * transcript content) and appends+publishes them directly, entirely
   * outside `OrchestrationService`'s call graph. Sanitizing HERE,
   * immediately before `appendEventIfAbsent` and the event-bus emit — same
   * one-writer discipline, same order (sanitize before persist, before
   * publish) — is what closes that bypass rather than trusting whatever a
   * transcript file happened to contain. The safe wrapper (B4) means a
   * sanitizer exception here can never drop an imported event or crash the
   * poll loop.
   */
  private async appendAndPublish(
    event: CanonicalRuntimeEvent,
    onIngressRefusal?: (error: EventStoreIngressError) => void,
    guard?: () => boolean,
  ): Promise<boolean | 'stale'> {
    this.options.eventStore.assertNoOuterTransactionForPublication();
    event = safeSanitizeUIBlockEventProvenance(event, (message, meta) =>
      this.options.logger?.warn(message, meta),
    );
    let sequence: number | undefined;
    try {
      const appended = guard
        ? await this.options.eventStore.appendEventIfAbsentInBackgroundIf(
            event,
            guard,
          )
        : await this.options.eventStore.appendEventIfAbsentInBackground(event);
      if (appended === false) return 'stale';
      sequence = appended;
    } catch (error) {
      if (!(error instanceof EventStoreIngressError) || !onIngressRefusal)
        throw error;
      // docs/design/event-content-spill.md#residual-refusal: content over
      // the per-event ceiling is stored marked unavailable rather than lost.
      const marked = this.options.eventStore.markContentUnavailable?.(event);
      if (marked) {
        try {
          const appended = guard
            ? await this.options.eventStore.appendEventIfAbsentInBackgroundIf(
                marked,
                guard,
              )
            : await this.options.eventStore.appendEventIfAbsentInBackground(
                marked,
              );
          if (appended === false) return 'stale';
          sequence = appended;
        } catch (markedError) {
          if (!(markedError instanceof EventStoreIngressError))
            throw markedError;
          onIngressRefusal(error);
          return false;
        }
      } else {
        onIngressRefusal(error);
        return false;
      }
    }
    if (sequence === undefined) return false;
    if (
      event.method === 'session.started' ||
      event.method === 'session.configured'
    ) {
      this.options.invalidateSessionOwner?.(event.threadId);
    }
    // Live frames carry what was stored: out-of-line content stays a
    // reference (docs/design/event-content-spill.md), never the raw value.
    this.options.eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
      event:
        this.options.eventStore.storedLiveEvent?.(
          event.threadId,
          event.eventId,
        ) ?? event,
      globalSequence: this.options.eventStore.readGlobalSequence(event.eventId),
    });
    return true;
  }

  /**
   * station#2210: one event that can never be ingested used to abort the
   * whole poll — the rejection escaped as unhandled (the same oversized
   * event logged ~42k unhandled rejections in a day), the in-memory seen
   * set and the durable cursor never advanced, and every later poll
   * re-emitted the same event into the same wall. A deterministic
   * EventStoreIngressError is now a logged, identified skip: the tail stays
   * alive, the cursor moves past the event, and the log names the subject.
   * Anything else still throws and surfaces through the poll failure path.
   */
  private async appendIngestibleEvent(
    state: FollowState,
    event: CanonicalRuntimeEvent,
    guard?: () => boolean,
  ): Promise<boolean | 'stale'> {
    // chat-host-images: Station derives this event from files it read
    // itself; one arriving from an imported transcript would map paths to
    // images Station never admitted. Skipped like an ingress refusal.
    if (event.method === 'content.host-images') {
      this.options.logger?.warn('Ignored imported host images', {
        threadId: event.threadId,
        eventId: event.eventId,
      });
      rememberEvent(state.seen, event.eventId, this.maxSeenEventIds);
      return false;
    }
    const committed = await this.appendAndPublish(
      event,
      (error) => {
        this.options.logger?.warn(
          'Attached-session event cannot be persisted; skipping it and advancing',
          {
            method: event.method,
            threadId: event.threadId,
            eventId: event.eventId,
            error: error.message,
          },
        );
      },
      guard,
    );
    // Nothing was written, so a later page must still import this event.
    if (committed === 'stale') return committed;
    rememberEvent(state.seen, event.eventId, this.maxSeenEventIds);
    return committed;
  }
}

function recordedAttachedSubject(session: ProviderSession):
  | {
      provider: string;
      kind: string;
      nativeId: string;
      affinity: AttachedSessionDescriptor['affinity'];
    }
  | undefined {
  const attached = session.attachedSource;
  if (
    !attached ||
    typeof attached.kind !== 'string' ||
    typeof attached.externalSessionId !== 'string' ||
    (attached.affinity !== undefined &&
      !isSessionSourceAffinity(attached.affinity))
  )
    return undefined;
  return {
    provider: session.provider,
    kind: attached.kind,
    nativeId: attached.externalSessionId,
    affinity: attached.affinity,
  };
}

function recordedAttachedSubjectChanged(
  before: ProviderSession,
  current: ProviderSession,
): boolean {
  const a = recordedAttachedSubject(before);
  const b = recordedAttachedSubject(current);
  if (!a || !b) return Boolean(a) !== Boolean(b);
  return (
    a.provider !== b.provider ||
    a.kind !== b.kind ||
    a.nativeId !== b.nativeId ||
    !sameSessionSourceAffinity(a.affinity, b.affinity)
  );
}

function sameAttachedSourceSubject(
  previous: ProviderSession | undefined,
  source: AttachedSessionSource,
  descriptor: AttachedSessionDescriptor,
): boolean {
  const affinity = previous?.attachedSource?.affinity;
  if (affinity !== undefined && !isSessionSourceAffinity(affinity))
    return false;
  return (
    previous?.controlMode === 'read-only-attached' &&
    previous.provider === descriptor.provider &&
    previous.attachedSource?.kind === source.kind &&
    previous.attachedSource.externalSessionId === descriptor.sessionId &&
    sameSessionSourceAffinity(
      previous.attachedSource.affinity,
      descriptor.affinity,
    )
  );
}

/** A rejected legacy cursor must be repaired, never declared idle by comparison. */
function comparableAttachedCursor(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Partial<PersistedAttachedSessionCursor>;
  const keys = Object.keys(record);
  if (
    keys.length !== 4 ||
    keys.some(
      (key) => !['kind', 'provider', 'sourceHandle', 'cursor'].includes(key),
    ) ||
    record.kind !== ATTACHED_SESSION_CURSOR_KIND ||
    typeof record.provider !== 'string' ||
    typeof record.sourceHandle !== 'string' ||
    !validAttachedSessionCursor(record.cursor)
  )
    return false;
  if (typeof record.cursor === 'number') return true;
  const cursorKeys = Object.keys(record.cursor);
  if (
    cursorKeys.length > 7 ||
    cursorKeys.some(
      (key) =>
        ![
          'offset',
          'sourceState',
          'eventIndex',
          'turnId',
          'usageAggregationVersion',
          'usage',
          'usageDeferred',
        ].includes(key),
    )
  )
    return false;
  if (record.cursor.usage === undefined) return true;
  const usageKeys = Object.keys(record.cursor.usage);
  return (
    usageKeys.length <= 10 &&
    usageKeys.every((key) =>
      [
        'turnId',
        'promptTokens',
        'completionTokens',
        'cacheReadTokens',
        'cacheWriteTokens',
        'cacheWriteTokens5m',
        'cacheWriteTokens1h',
        'serviceTier',
        'serviceTierConflict',
      ].includes(key),
    )
  );
}

/** The complete durable field set, with scalar SQLite defaults normalized. */
function attachedSessionPersistenceFields(session: ProviderSession): unknown[] {
  return [
    session.provider,
    session.threadId,
    session.status,
    session.model ?? null,
    session.cwd ?? '',
    session.resumeCursor,
    session.controlMode ?? 'station-owned',
    session.attachedSource,
    session.continuationSourceThreadId ?? null,
    session.adoptionIdempotencyKey ?? null,
    session.persistSession ?? null,
    session.ephemeral === true,
    session.tenantExecutionContext,
    session.createdAt,
  ];
}

/** A source write within this of the recorded one is not worth a row write. */
const SOURCE_WRITE_STEP_MS = 30_000;

function recentArchivePage(
  entries: ExternalSessionHistoryEntry[],
  partial: boolean,
  offset: number,
): ExternalSessionHistoryPage {
  const sessions = entries.slice(offset, offset + ARCHIVE_PAGE_SIZE);
  const end = offset + sessions.length;
  return { sessions, nextOffset: end < entries.length ? end : null, partial };
}

function archiveId(
  source: AttachedSessionSource,
  descriptor: AttachedSessionDescriptor,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        source.kind,
        descriptor.threadId,
        descriptor.sourceHandle,
      ]),
    )
    .digest('hex');
}

function archiveText(
  events: readonly CanonicalRuntimeEvent[],
): Pick<ExternalSessionTranscriptPage, 'messages' | 'truncated'> {
  const messages: ExternalSessionTranscriptPage['messages'] = [];
  let previousItem: string | undefined;
  for (const event of events) {
    if (
      event.method === 'turn.started' &&
      typeof event.prompt === 'string' &&
      event.prompt
    ) {
      messages.push({ id: event.eventId, role: 'user', text: event.prompt });
      previousItem = undefined;
    } else if (event.method === 'content.text-delta' && event.delta) {
      const text = event.delta;
      const last = messages.at(-1);
      if (event.itemId === previousItem && last?.role === 'assistant')
        last.text += text;
      else messages.push({ id: event.eventId, role: 'assistant', text });
      previousItem = event.itemId;
    }
  }
  let remaining = ARCHIVE_PREVIEW_MAX_TEXT_BYTES;
  let truncated = messages.length > ARCHIVE_PREVIEW_MAX_MESSAGES;
  const preview: typeof messages = [];
  for (const message of messages.slice(0, ARCHIVE_PREVIEW_MAX_MESSAGES)) {
    if (remaining < 8) {
      truncated = true;
      break;
    }
    const text = truncateJsonString(
      message.text,
      Math.min(remaining, ARCHIVE_PREVIEW_MAX_MESSAGE_BYTES),
    );
    remaining -= Buffer.byteLength(JSON.stringify(text.value));
    truncated ||= text.omittedBytes > 0;
    preview.push({ ...message, text: text.value });
  }
  return { messages: preview, ...(truncated && { truncated }) };
}

/**
 * The attachment's recorded last source write after this read: the source's
 * report when it is at least {@link SOURCE_WRITE_STEP_MS} newer than the
 * recorded one, else the recorded one. A report dated past the read (beyond
 * the clock-skew allowance) is not evidence and is not recorded.
 */
function nextSourceWriteAt(
  recorded: string | undefined,
  reported: string | undefined,
  observedAt: number,
): string | undefined {
  const reportedMs = reported === undefined ? NaN : Date.parse(reported);
  if (
    !Number.isFinite(reportedMs) ||
    reportedMs > observedAt + ATTACHED_SOURCE_CLOCK_SKEW_MS
  )
    return recorded;
  const recordedMs = recorded === undefined ? NaN : Date.parse(recorded);
  if (
    Number.isFinite(recordedMs) &&
    reportedMs - recordedMs < SOURCE_WRITE_STEP_MS
  )
    return recorded;
  return new Date(reportedMs).toISOString();
}

function sameAttachedSessionPersistence(
  left: ProviderSession,
  right: ProviderSession,
): boolean {
  if (
    !comparableAttachedCursor(left.resumeCursor) ||
    !comparableAttachedCursor(right.resumeCursor)
  )
    return false;
  return sameBoundedPersistedValues(
    attachedSessionPersistenceFields(left),
    attachedSessionPersistenceFields(right),
  );
}

/**
 * sourceState's codec permits depth 8 and 128 KiB. The enclosing field array,
 * envelope and cursor add four levels; two compared values plus their scalar
 * metadata fit this budget. Uncomparable data requires a write, not a no-op.
 */
function sameBoundedPersistedValues(left: unknown, right: unknown): boolean {
  const pending: [unknown, unknown, number][] = [[left, right, 0]];
  let values = 0;
  let bytes = 0;
  const byteLimit = 2 * (128 * 1024 + 16 * 1024);
  while (pending.length > 0) {
    const [a, b, depth] = pending.pop()!;
    if (++values > 4096 || depth > 12) return false;
    if (a === undefined || b === undefined || a === null || b === null) {
      if (a !== b) return false;
      continue;
    }
    if (typeof a === 'string' && typeof b === 'string') {
      if (a.length + b.length > (byteLimit - bytes) / 6) return false;
      bytes +=
        6 * (Buffer.byteLength(a, 'utf8') + Buffer.byteLength(b, 'utf8'));
      if (bytes > byteLimit || a !== b) return false;
      continue;
    }
    if (typeof a === 'number' && typeof b === 'number') {
      if (!Number.isFinite(a) || !Number.isFinite(b) || a !== b) return false;
      continue;
    }
    if (typeof a === 'boolean' && typeof b === 'boolean') {
      if (a !== b) return false;
      continue;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      if (
        !Array.isArray(a) ||
        !Array.isArray(b) ||
        a.length !== b.length ||
        a.length > 1024
      )
        return false;
      if (values + pending.length + a.length > 4096) return false;
      for (let index = 0; index < a.length; index++)
        pending.push([a[index], b[index], depth + 1]);
      continue;
    }
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    if (
      ![Object.prototype, null].includes(Object.getPrototypeOf(a)) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(b))
    )
      return false;
    const aKeys = boundedPersistedObjectKeys(a);
    const bKeys = boundedPersistedObjectKeys(b);
    if (!aKeys || !bKeys || aKeys.length !== bKeys.length) return false;
    if (values + pending.length + aKeys.length > 4096) return false;
    const otherKeys = new Set(bKeys);
    for (const key of aKeys) {
      if (!otherKeys.has(key)) return false;
      bytes += 12 * Buffer.byteLength(key, 'utf8') + 6;
      if (bytes > byteLimit) return false;
      pending.push([
        Object.getOwnPropertyDescriptor(a, key)!.value,
        Object.getOwnPropertyDescriptor(b, key)!.value,
        depth + 1,
      ]);
    }
  }
  return true;
}

/** Match JSON's omitted undefined object members without invoking getters. */
function boundedPersistedObjectKeys(value: object): string[] | undefined {
  const keys = Object.keys(value);
  if (keys.length > 128) return undefined;
  const present: string[] = [];
  for (const key of keys) {
    if (key.length > 128) return undefined;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !('value' in field)) return undefined;
    if (field.value !== undefined) present.push(key);
  }
  return present;
}

function restoredAttachedSessionCursors(
  persisted: ProviderSession | undefined,
  source: AttachedSessionSource,
  descriptor: AttachedSessionDescriptor,
): FollowState['cursors'] {
  const cursors: FollowState['cursors'] = new Map();
  const value = persisted?.resumeCursor;
  if (
    persisted?.controlMode !== 'read-only-attached' ||
    !value ||
    typeof value !== 'object' ||
    !comparableAttachedCursor(value)
  ) {
    return cursors;
  }
  const record = value as Partial<PersistedAttachedSessionCursor>;
  if (
    record.kind !== ATTACHED_SESSION_CURSOR_KIND ||
    record.provider !== descriptor.provider ||
    persisted.attachedSource?.kind !== source.kind ||
    record.sourceHandle !== descriptor.sourceHandle ||
    !sameSessionSourceAffinity(
      persisted.attachedSource?.affinity,
      descriptor.affinity,
    ) ||
    !validAttachedSessionCursor(record.cursor)
  ) {
    return cursors;
  }
  cursors.set(sourceCursorKey(source), {
    provider: source.provider,
    sourceKind: source.kind,
    sourceHandle: descriptor.sourceHandle,
    ...(descriptor.affinity
      ? { affinity: snapshotSessionSourceAffinity(descriptor.affinity) }
      : {}),
    cursor: record.cursor,
  });
  return cursors;
}

function sourceCursorKey(source: AttachedSessionSource): string {
  return JSON.stringify([source.provider, source.kind]);
}

function assertUniqueAttachedSessionSourceKinds(
  sources: readonly AttachedSessionSource[],
): void {
  const seen = new Set<string>();
  for (const source of sources) {
    const key = JSON.stringify([source.provider, source.kind]);
    if (seen.has(key)) {
      throw new Error(
        `Duplicate attached session source implementation: ${source.provider}/${source.kind}`,
      );
    }
    seen.add(key);
  }
}

function cursorMatchesSource(
  cursor: AttachedSessionCursorOwner | undefined,
  source: AttachedSessionSource,
  descriptor: AttachedSessionDescriptor,
): cursor is AttachedSessionCursorOwner {
  return (
    cursor?.provider === source.provider &&
    cursor.sourceKind === source.kind &&
    cursor.sourceHandle === descriptor.sourceHandle &&
    sameSessionSourceAffinity(cursor.affinity, descriptor.affinity)
  );
}

function attachedSessionAffinityConflicts(
  persisted: ProviderSession | undefined,
  descriptor: AttachedSessionDescriptor,
): boolean {
  const previous = persisted?.attachedSource?.affinity;
  return Boolean(
    persisted?.controlMode === 'read-only-attached' &&
      previous &&
      !sameSessionSourceAffinity(previous, descriptor.affinity),
  );
}

function sameSessionSourceAffinity(
  left: AttachedSessionDescriptor['affinity'],
  right: AttachedSessionDescriptor['affinity'],
): boolean {
  return left?.kind === right?.kind && left?.ref === right?.ref;
}

function validAttachedSessionCursor(
  cursor: unknown,
): cursor is AttachedSessionCursor {
  if (typeof cursor === 'number') {
    return Number.isSafeInteger(cursor) && cursor >= 0;
  }
  if (!cursor || typeof cursor !== 'object') return false;
  const value = cursor as Record<string, unknown>;
  return (
    Number.isSafeInteger(value.offset) &&
    (value.offset as number) >= 0 &&
    (value.eventIndex === undefined ||
      (Number.isSafeInteger(value.eventIndex) &&
        (value.eventIndex as number) >= 0)) &&
    (value.turnId === undefined ||
      (typeof value.turnId === 'string' && value.turnId.length <= 512)) &&
    (value.usageAggregationVersion === undefined ||
      value.usageAggregationVersion === 1) &&
    (value.usageDeferred === undefined ||
      typeof value.usageDeferred === 'boolean') &&
    validSourceCursorState(value.sourceState) &&
    validUsageAccumulator(value.usage) &&
    (value.turnId === undefined ||
      value.usage === undefined ||
      (value.usage as { turnId: string }).turnId === value.turnId)
  );
}

/** Bound opaque source codec state without teaching the follower provider formats. */
function validSourceCursorState(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  let values = 0;
  let bytes = 0;
  const visit = (entry: unknown, depth: number): boolean => {
    if (++values > 1024 || depth > 8) return false;
    if (entry === null || typeof entry === 'boolean') {
      bytes += 5;
      return true;
    }
    if (typeof entry === 'number') {
      bytes += 24;
      return Number.isFinite(entry);
    }
    if (typeof entry === 'string') {
      bytes += Buffer.byteLength(entry, 'utf8') * 6 + 2;
      return bytes <= 128 * 1024;
    }
    if (!entry || typeof entry !== 'object') return false;
    if (Array.isArray(entry)) {
      if (entry.length > 1024) return false;
      bytes += entry.length + 2;
      return entry.every((item) => visit(item, depth + 1));
    }
    if (
      Object.getPrototypeOf(entry) !== Object.prototype &&
      Object.getPrototypeOf(entry) !== null
    )
      return false;
    const keys = Object.keys(entry);
    if (keys.length > 128) return false;
    bytes += keys.length * 3 + 2;
    return keys.every(
      (key) =>
        key.length <= 128 &&
        visit(key, depth + 1) &&
        visit((entry as Record<string, unknown>)[key], depth + 1),
    );
  };
  return visit(value, 0) && bytes <= 128 * 1024;
}

function validUsageAccumulator(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.turnId !== 'string' || record.turnId.length > 512)
    return false;
  return (
    [
      'promptTokens',
      'completionTokens',
      'cacheReadTokens',
      'cacheWriteTokens',
      'cacheWriteTokens5m',
      'cacheWriteTokens1h',
    ].every(
      (key) =>
        record[key] === undefined ||
        (typeof record[key] === 'number' &&
          Number.isSafeInteger(record[key]) &&
          record[key] >= 0),
    ) &&
    (record.serviceTier === undefined ||
      (typeof record.serviceTier === 'string' &&
        record.serviceTier.length <= 512)) &&
    (record.serviceTierConflict === undefined ||
      typeof record.serviceTierConflict === 'boolean')
  );
}

/**
 * #3386 review F1: whether the operator lets Activity follow conversations
 * outside every project. Absent is off (`AppConfig.attachedSessionsOutsideProjects`;
 * `outside-conversations-choice.ts` writes down the older homes' choice);
 * an unreadable configuration is OFF for this poll, so a broken file never
 * widens what Station reads.
 */
export async function attachedSessionsOutsideProjectsEnabled(
  loadAppConfig: () => Promise<AppConfig>,
): Promise<boolean> {
  try {
    return (await loadAppConfig()).attachedSessionsOutsideProjects === true;
  } catch {
    return false;
  }
}

export function resolveAttachedSessionPollInterval(
  value = process.env.STATION_ATTACHED_SESSION_POLL_INTERVAL_MS,
): number {
  if (!value) return DEFAULT_POLL_INTERVAL_MS;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) return DEFAULT_POLL_INTERVAL_MS;
  return boundedPollInterval(parsed);
}

/**
 * archive#1462: the reverse map is deterministic and honest, never an
 * arbitrary winner.
 *
 * - `attributed` — exactly one project owns the longest canonical root that
 *   contains this cwd. An exact-path match always wins, because no containing
 *   root can be longer than the cwd itself.
 * - `ambiguous` — more than one project is configured at that same root.
 *   (Two containing roots of equal length are necessarily the *same* string,
 *   so a tie is always literally "N projects on one directory" rather than
 *   two neighbouring trees.) The candidates are named; no slug is invented.
 * - `unattributed` — no configured project contains this cwd (or the session
 *   reports no cwd at all). A cwd that no longer resolves on disk is NOT
 *   unattributed by itself: like a configured root, it falls back to its
 *   lexically-absolute form so a project on an unmounted volume still
 *   matches — see `canonicalPath`.
 *
 * Why an explicit ambiguous state rather than a tie-break: the resolved slug
 * is stamped into `session.started`/`session.configured` under a
 * content-addressed event id, so a wrong attribution is written once and
 * never re-derived on a later poll or a restart. A `readdir`-ordered winner
 * is therefore a permanent, silent lie about which project a session belongs
 * to. "Exact match, or an honest unavailable" is the same idiom archive#189
 * slice 4 settled on.
 */
type AttachedProjectAttribution =
  | {
      state: 'attributed';
      slug: string;
      cwd: string;
      workingDirectory: string;
    }
  | {
      state: 'ambiguous';
      cwd: string;
      workingDirectory: string;
      /** Every project configured at `workingDirectory`, sorted by slug. */
      candidates: string[];
    }
  | { state: 'unattributed' };

/**
 * #3386: the attribution a poll records, by folder first and then by
 * repository.
 *
 * 1. A project whose folder contains the cwd wins, exactly as
 *    {@link resolveAttachedProjectRoot} decides it, longest root and
 *    ambiguity included.
 * 2. Otherwise the cwd is matched by repository: when it is in a checkout of
 *    the same repository as a project's folder (the same common git
 *    directory, so any worktree of it), the cwd's place inside ITS worktree
 *    is compared with the project folder's place inside its own. A project
 *    on the repository root therefore claims every worktree of it, and a
 *    project on `packages/app` claims `packages/app` in every worktree. The
 *    longest such place wins, and a tie is the same honest ambiguity as in
 *    step 1 (two projects on two checkouts of one repository).
 *
 * Folder first, because a folder match is the stronger claim: it holds for a
 * project inside a nested repository, which the repository match would give
 * to the nested repository's own project instead.
 */
export async function resolveAttachedSessionProject(
  cwd: string,
  projects: AttachedProjectRoot[],
  repositories: RepositoryLookup,
  canonicalize: CanonicalizePath = canonicalPath,
): Promise<AttachedProjectAttribution> {
  const byFolder = resolveAttachedProjectRoot(cwd, projects, canonicalize);
  if (byFolder.state !== 'unattributed') return byFolder;
  const canonicalCwd = canonicalize(cwd);
  if (!canonicalCwd) return byFolder;
  const session = await repositories(canonicalCwd);
  if (!session) return byFolder;
  let workingDirectory: string | undefined;
  let place: string | undefined;
  let candidates: string[] = [];
  for (const project of projects) {
    if (!project.workingDirectory) continue;
    const root = canonicalize(project.workingDirectory);
    if (!root) continue;
    const repository = await repositories(root);
    if (
      repository?.commonDir !== session.commonDir ||
      !isWithinRepositoryPath(session.pathInWorktree, repository.pathInWorktree)
    )
      continue;
    if (
      place === undefined ||
      repository.pathInWorktree.length > place.length
    ) {
      place = repository.pathInWorktree;
      workingDirectory = root;
      candidates = [project.slug];
    } else if (
      repository.pathInWorktree === place &&
      !candidates.includes(project.slug)
    ) {
      candidates.push(project.slug);
    }
  }
  return attributionFrom(canonicalCwd, workingDirectory, candidates);
}

/** The Projects that keep chats out and their stored folders, to notice a change. */
function projectsKeepingOut(projects: readonly AttachedProjectRoot[]): string {
  return JSON.stringify(
    projects
      .filter((project) => project.copyEngineChats === false)
      .map((project) => [
        project.slug,
        // Resolved from nothing stored is not a change either.
        Object.hasOwn(project, 'storedWorkingDirectory')
          ? project.storedWorkingDirectory
          : project.workingDirectory,
      ])
      .sort(),
  );
}

/**
 * Whether the Project a chat belongs to keeps the chats of other tools out
 * (`ProjectConfig.copyEngineChats`). Of several Projects on one folder, one
 * "no" is enough. "Conversations outside projects" never brings such a chat
 * back: it belongs to a Project.
 */
function projectKeepsChatOut(
  attribution: AttachedProjectAttribution,
  keptOutSlugs: ReadonlySet<string>,
): boolean {
  if (attribution.state === 'attributed')
    return keptOutSlugs.has(attribution.slug);
  return (
    attribution.state === 'ambiguous' &&
    attribution.candidates.some((slug) => keptOutSlugs.has(slug))
  );
}

/**
 * Whether it is known for certain that a chat belongs to none of the Projects
 * that keep such chats out. Copying cannot be undone, so while one of them
 * exists, "not known yet" is not "outside": the chat waits for a poll that
 * gets an answer.
 *
 * - By folder: the chat's folder is in a Project's folder, and both were read.
 *   Such a match comes first (`resolveAttachedSessionProject`), so no
 *   repository can take the chat away from that Project.
 * - By repository: the chat's folder is there and in no repository at all, or
 *   its repository is known and so is that of every Project that keeps chats
 *   out. If one of those cannot be told, this could be a worktree of it.
 */
async function chatIsOutsideForCertain(
  cwd: string,
  projects: AttachedProjectRoot[],
  paths: AttachedPollPaths,
  repositories: PollRepositories,
): Promise<boolean> {
  const keptOutRoots = projects.flatMap((project) =>
    project.copyEngineChats === false && project.workingDirectory
      ? [project.workingDirectory]
      : [],
  );
  if (keptOutRoots.length === 0) return true;
  const canonicalCwd = cwd ? paths.canonical(cwd) : undefined;
  if (
    !canonicalCwd ||
    ![cwd, ...keptOutRoots].every((folder) => paths.answered(folder))
  )
    return false;
  if (
    resolveAttachedProjectRoot(cwd, projects, paths.canonical).state !==
    'unattributed'
  )
    return true;
  const chat = await repositories.answer(canonicalCwd);
  if (!chat.certain) return false;
  if (!chat.location) return true;
  const known = await Promise.all(
    keptOutRoots.map(async (folder) => {
      const root = paths.canonical(folder);
      return root !== undefined && (await repositories.answer(root)).certain;
    }),
  );
  return known.every(Boolean);
}

/**
 * #3406: read every folder a source's sessions will be matched by before
 * matching them one at a time: each session's real path, then the
 * repository of each session no project folder contains and of every
 * project. They are asked all at once, so the probe's child answers them
 * back to back rather than one IPC round trip per session; the matching
 * below then finds them in the poll's lookup.
 */
async function prepareSessionFolders(
  paths: AttachedPollPaths,
  repositories: RepositoryLookup,
  sessions: readonly { cwd: string }[],
  projects: AttachedProjectRoot[],
): Promise<void> {
  await paths.prepare(sessions.map((session) => session.cwd));
  const outside = sessions.filter(
    (session) =>
      resolveAttachedProjectRoot(session.cwd, projects, paths.canonical)
        .state === 'unattributed',
  );
  if (outside.length === 0) return;
  await Promise.all(
    [
      ...outside.map((session) => session.cwd),
      ...projects.map((project) => project.workingDirectory),
    ].map((folder) => {
      const canonical = folder ? paths.canonical(folder) : undefined;
      return canonical ? repositories(canonical) : undefined;
    }),
  );
}

function attributionFrom(
  cwd: string,
  workingDirectory: string | undefined,
  candidates: string[],
): AttachedProjectAttribution {
  if (workingDirectory === undefined || candidates.length === 0) {
    return { state: 'unattributed' };
  }
  if (candidates.length === 1) {
    return { state: 'attributed', slug: candidates[0]!, cwd, workingDirectory };
  }
  return {
    state: 'ambiguous',
    cwd,
    workingDirectory,
    candidates: [...candidates].sort(),
  };
}

/**
 * How a folder is made comparable: {@link canonicalPath} by default (a
 * synchronous `realpath`); the poll passes the answers its path probe read
 * off the main thread (#3406). Those keep the lexical fallback for a folder
 * that does not exist, and answer `undefined` for one that could not be read
 * this poll, so it matches nothing: an unread cwd is unattributed and an
 * unread Project root is skipped.
 */
type CanonicalizePath = (path: string) => string | undefined;

export function resolveAttachedProjectRoot(
  cwd: string,
  projects: AttachedProjectRoot[],
  canonicalize: CanonicalizePath = canonicalPath,
): AttachedProjectAttribution {
  const canonicalCwd = canonicalize(cwd);
  if (!canonicalCwd) return { state: 'unattributed' };
  let workingDirectory: string | undefined;
  let candidates: string[] = [];
  for (const project of projects) {
    if (!project.workingDirectory) continue;
    const root = canonicalize(project.workingDirectory);
    if (!root || !isContainedBy(canonicalCwd, root)) continue;
    if (
      workingDirectory === undefined ||
      root.length > workingDirectory.length
    ) {
      workingDirectory = root;
      candidates = [project.slug];
      continue;
    }
    if (root === workingDirectory && !candidates.includes(project.slug)) {
      candidates.push(project.slug);
    }
  }
  return attributionFrom(canonicalCwd, workingDirectory, candidates);
}

// An attached transcript is read from this host's own engine homes, so its
// session belongs to the local operator: both events record that principal as
// `metadata.userId`. A session with no recorded owner is readable by no
// caller, so without this owner an attached session could never be opened or
// continued. The operator's own devices read it through
// `personalConversationAccess`, exactly like any operator-owned chat; another
// person, a member of the Project whose folder it is included, never does.
//
// archive#1120 cross-reference: this envelope is published via
// `appendAndPublish()`, NOT via OrchestrationService.projectAndPublishEvent,
// so it does not pass that function's `sessionOwnerCache` invalidation.
// `appendAndPublish()` therefore invalidates the cached owner itself (the
// `invalidateSessionOwner` option), before the event reaches the bus.
function attachedSessionEnvelope(
  session: AttachedSessionDescriptor,
  attribution: AttachedProjectAttribution,
  fingerprint: string,
  latestEventAt: string | undefined,
  /** The last known attribution or the observed configuration anchoring recovery. */
  previousAttributionKey: string | undefined,
): CanonicalRuntimeEvent[] {
  const base = {
    provider: session.provider,
    threadId: session.threadId,
    // The session's own creation time for the FIRST envelope; for a later
    // correction, the newest event already on the thread. Never `now`: a
    // re-derived attribution is not fresh session activity and must not
    // bubble a dormant session up a recency-sorted list.
    createdAt:
      latestEventAt && latestEventAt > session.createdAt
        ? latestEventAt
        : session.createdAt,
  } as const;
  // archive#1462: an ambiguous attribution carries the named candidates and
  // deliberately no `projectSlug` — every consumer that reads a slug off this
  // metadata would otherwise read an unproven one. #3386: an unattributed
  // one says so explicitly, so the stored fingerprint survives a restart.
  const projectMetadata =
    attribution.state === 'attributed'
      ? { projectSlug: attribution.slug }
      : attribution.state === 'ambiguous'
        ? {
            projectAttribution: 'ambiguous' as const,
            projectCandidates: attribution.candidates,
          }
        : { projectAttribution: 'unattributed' as const };
  return [
    {
      ...base,
      eventId: envelopeEventId(
        session.sessionId,
        'started',
        previousAttributionKey,
        fingerprint,
      ),
      method: 'session.started',
      sessionId: session.threadId,
      initialState: 'created',
      metadata: {
        controlMode: 'read-only-attached',
        ...projectMetadata,
        attachedProvider: session.provider,
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      },
    },
    {
      ...base,
      eventId: envelopeEventId(
        session.sessionId,
        'configured',
        previousAttributionKey,
        fingerprint,
      ),
      method: 'session.configured',
      sessionId: session.threadId,
      cwd: session.cwd,
      metadata: {
        controlMode: 'read-only-attached',
        ...projectMetadata,
        attachedProvider: session.provider,
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      },
    },
  ] as CanonicalRuntimeEvent[];
}

/**
 * The owner record for an attached session whose persisted envelope predates
 * owner recording: an owner-only `session.configured` naming the local
 * operator. It expresses no project attribution, so the attribution the log
 * already carries stays the live one, and its id is fixed per thread, so a
 * restart or a second poll never appends it twice.
 */
function attachedSessionOwnerRecord(
  session: AttachedSessionDescriptor,
  latestEventAt: string | undefined,
): CanonicalRuntimeEvent {
  return {
    eventId: `attached-owner:${session.threadId}`,
    provider: session.provider,
    threadId: session.threadId,
    // Never `now`: recording an owner is not fresh session activity.
    createdAt:
      latestEventAt && latestEventAt > session.createdAt
        ? latestEventAt
        : session.createdAt,
    method: 'session.configured',
    sessionId: session.threadId,
    cwd: session.cwd,
    metadata: {
      controlMode: 'read-only-attached',
      attachedProvider: session.provider,
      userId: LOCAL_OPERATOR_PRINCIPAL_ID,
    },
  } as CanonicalRuntimeEvent;
}

/**
 * What the persisted log already says about this thread, read once per thread
 * per process. `storedAttribution` mirrors the read side's precedence
 * (`orchestration-session-state.ts`): the newest `session.configured`
 * expressing ANY attribution wins, and a slug on that event outranks an
 * ambiguity marker on the same event.
 *
 * archive#3495: it used to also COUNT every attributed configured event on the
 * thread, which is why it needed every one of them. The count is gone (see
 * {@link envelopeEventId}), so this stops at the first match and its input is
 * a bounded window. A full window with no claim leaves the predecessor
 * unknown. Its newest durable row anchors a recovery write without claiming
 * that the session never had an attribution.
 */
function persistedEnvelopeFacts(
  /**
   * `session.configured` events only, newest-first and BOUNDED — matching
   * {@link EventStore.listRecentConfiguredEventsByThread}.
   */
  configuredEventsNewestFirst: { id: string; payload: unknown }[],
  extras: { latestEventAt?: string } = {},
): {
  storedAttribution?: string;
  unresolvedAttributionAnchor?: string;
  latestEventAt?: string;
} {
  let storedAttribution: string | undefined;
  // Newest-first: the first configured event expressing an attribution is the
  // live one.
  for (const item of configuredEventsNewestFirst) {
    const payload = item?.payload as CanonicalRuntimeEvent | undefined;
    if (payload?.method !== 'session.configured') continue;
    const stored = metadataAttributionFingerprint(payload.metadata);
    if (!stored) continue;
    storedAttribution = stored;
    break;
  }
  const newestConfiguration = configuredEventsNewestFirst[0];
  const unresolvedAttributionAnchor =
    !storedAttribution &&
    newestConfiguration &&
    configuredEventsNewestFirst.length === ATTRIBUTION_LOOKBACK_EVENTS
      ? `unresolved-configured:${JSON.stringify(newestConfiguration.id)}`
      : undefined;
  return { storedAttribution, unresolvedAttributionAnchor, ...extras };
}

/**
 * How many of the thread's newest `session.configured` events the cold path
 * reads to find the attribution the log expresses (archive#3495).
 *
 * Only the newest one that expresses an attribution is used, so this is
 * headroom for configured events that express none (a Station-owned
 * `session.configured`, say) sitting on top of the one that does — not a
 * window that has to hold a history. The old read was the whole thread.
 */
const ATTRIBUTION_LOOKBACK_EVENTS = 64;

const FOLLOW_WORK_SLICE_MS = 16;
const APPEND_YIELD_EVERY = 32;
const FOLLOW_YIELD_EVERY = 32;

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/**
 * Mirrors what `attributionFingerprint` WRITES, deliberately without the
 * `ATTACHED_SESSION_PROJECT_SLUG_MAX_LENGTH` bound the READ side applies
 * (delta review, LOW — considered and declined).
 *
 * The bound belongs to display: `extractAttachedSessionAttribution` refuses
 * to surface an over-long slug. Applying it here instead would make this
 * disagree with the writer, so a session carrying such a slug would report
 * "nothing stored", differ from the freshly computed fingerprint on every
 * COLD START, and write another envelope pair — once per restart, forever
 * under the `generation` id this predates. archive#3495's transition-addressed
 * id bounds that particular leak at ONE pair (`undefined -> fingerprint` is a
 * fixed id), but agreeing with the writer is still the right rule: it keeps
 * the write suppressed rather than merely deduped. The residual
 * is that the read side then shows an older attribution or none, which is the
 * safe direction and predates this branch.
 */
function metadataAttributionFingerprint(
  metadata: Record<string, unknown> | undefined,
): string | undefined {
  const slug = metadata?.projectSlug;
  if (typeof slug === 'string' && slug) return `attributed\u0000${slug}`;
  if (metadata?.projectAttribution === 'unattributed') return 'unattributed';
  if (metadata?.projectAttribution !== 'ambiguous') return undefined;
  const raw = metadata?.projectCandidates;
  if (!Array.isArray(raw)) return undefined;
  const candidates = raw.filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  return candidates.length > 0
    ? `ambiguous\u0000${candidates.join('\u0000')}`
    : undefined;
}

/**
 * archive#1462 fix round: the attribution is part of the envelope's identity,
 * not just its payload.
 *
 * `appendEventIfAbsent` is an `INSERT OR IGNORE` keyed on `eventId`, so an id
 * derived from `sessionId + kind` alone froze whichever attribution was
 * written FIRST. Adding a second project to a directory then produced a
 * session the resolver and the metric both called ambiguous while the stored
 * envelope - and every surface reading it - still named the pre-existing
 * winner, permanently; removing the duplicate never cleared the ambiguity
 * either. That is archive#1462's actual harm surviving the fix meant to end it, and
 * it is why the error message's own remediation ("remove the duplicate
 * project") changed nothing.
 *
 * Folding the attribution into the id makes a corrected envelope a NEW event
 * that lands behind the stale one; `orchestration-session-state.ts` then
 * reads the NEWEST `session.configured` expressing any attribution, so the
 * correction wins. Both halves are required - a new id nobody reads, or a
 * newest-wins read with no new event to find, each leaves the stale value in
 * place.
 *
 * Deliberate consequence: sessions stamped BEFORE this branch are repaired
 * too - archive#1462 is about the arbitrary winners already written, not only the
 * ones this branch prevents. But ONLY those that need it. A pre-branch id was
 * derived without a fingerprint, so it never collides with a fingerprinted
 * one and `appendEventIfAbsent`'s INSERT OR IGNORE cannot protect that case;
 * left alone, the first poll after upgrade would re-stamp every followed
 * session whether or not its attribution changed. `follow()` therefore
 * compares against what the persisted log already expresses
 * (`persistedEnvelopeFacts`) and writes nothing when they agree.
 *
 * That mattered more than it looks. The extra pair is inert in the lifecycle
 * fold - `session.started` with `initialState: 'created'` and
 * `session.configured` are both transition-neutral attach facts
 * (`session-lifecycle-service.ts`, archive#1073) - but NOT in the read model: it
 * becomes `events.at(-1)`, and the envelope is dated `descriptor.createdAt`,
 * which for a Claude transcript is the FIRST record's timestamp. Every
 * attached session's `lastEventAt` - read as last activity by
 * `home-view-model.ts` - would have jumped back to its creation time, and
 * stayed there for any session whose transcript had stopped growing. Dating
 * the envelope `now` instead would have been the same lie pointing forwards:
 * re-deriving an attribution is not session activity. So a correction is
 * dated no earlier than the newest event already on the thread, and no later.
 */
/**
 * Whether every project a stored fingerprint names is still configured. The
 * stored "unattributed" names none, so it is trivially kept.
 */
function storedProjectsStillExist(
  stored: string,
  projectSlugs: ReadonlySet<string>,
): boolean {
  return storedProjectSlugs(stored).every((slug) => projectSlugs.has(slug));
}

/** The Projects an {@link attributionFingerprint} names. */
function storedProjectSlugs(stored: string | undefined): string[] {
  const [state, ...slugs] = stored?.split('\u0000') ?? [];
  return state === 'attributed' || state === 'ambiguous' ? slugs : [];
}

function attributionFingerprint(
  attribution: AttachedProjectAttribution,
): string {
  if (attribution.state === 'unattributed') return 'unattributed';
  return attribution.state === 'attributed'
    ? `attributed\u0000${attribution.slug}`
    : // `candidates` is already sorted, so the fingerprint is stable across
      // polls and independent of `listProjects()` ordering.
      `ambiguous\u0000${attribution.candidates.join('\u0000')}`;
}

/**
 * Delta-review H3: the id addresses the TRANSITION, not the attribution
 * value.
 *
 * Hashing `sessionId + kind + fingerprint` alone was content-addressed on the
 * value, so re-entering an attribution this thread had ever carried hashed
 * straight back to the existing row, `INSERT OR IGNORE` dropped the write,
 * and the newest-wins read stayed pinned to the intermediate state forever:
 *
 *   beta -> ambiguous[alpha,beta] -> beta      reads "ambiguous", permanently
 *
 * That third step is the remediation archive#1462's own error message prescribes,
 * applied to the realistic starting state (a session already attributed
 * before the duplicate appeared), so the branch fixed the harm only for
 * sessions whose destination attribution happened to be a first-time write.
 * It survived restart too — a fresh service recomputes the same colliding id.
 *
 * So the id addresses the TRANSITION — the attribution the log already
 * expresses, plus the one being written. Both halves are pure functions of the
 * persisted log, so two processes folding the same log derive the same id and
 * the write stays idempotent across restarts.
 *
 * ## archive#3495: what the transition must NOT be addressed by
 *
 * The predecessor used to be a `generation` COUNTER — how many attributions
 * the thread's log had recorded. That is a count the emit itself increments,
 * so every write changed the input to the next write's id, and
 * `appendEventIfAbsent`'s `INSERT OR IGNORE` could never suppress anything.
 * The "row growth stays bounded" this comment used to claim was a label
 * nothing derived, and the live store falsified it: ONE thread held 259,286
 * `session.started` rows across just 4 distinct `created_at` values, arriving
 * in bursts of ~4,000 events/sec while 4 `cwd` values cycled onto that single
 * threadId. That table reached 694 MB, and reading it is what wedged the
 * backend.
 *
 * Naming the PREVIOUS ATTRIBUTION instead makes the id a pure function of
 * (session, kind, from, to) — a finite set. At most one row pair per distinct
 * transition, so a cycle over k attributions costs at most k² pairs however
 * long it runs, and a steady attribution still costs nothing (that one is
 * `follow()`'s guard, not this id).
 * If the bounded configuration window supplies no prior claim, a distinct
 * recovery key includes its newest observed configuration ID. A repeated
 * recovery against the same window and destination addresses the same pair.
 *
 * **Deliberately traded away, and the trade is PERMANENT for a flapping
 * thread, not a delay:** a transition this thread has already made — same
 * `from`, same `to` — re-derives its existing id, so `INSERT OR IGNORE` drops
 * it and the newest-wins read keeps showing the previous destination.
 *
 * An earlier revision of this comment said that lasts "until the attribution
 * moves somewhere it has not been from here before". That is true only while
 * unvisited transitions remain. For a BOUNDED flapping set — which is exactly
 * the population that caused archive#3495's outage, 4 `cwd` values cycling
 * onto one threadId — the transitions are exhausted within seconds, and from
 * then on EVERY write is a repeat and every one is dropped. Measured by "a
 * cycle of attributions saturates instead of growing without bound": a
 * 3-attribution cycle closes at 7 pairs / 14 events, and at that point the
 * read reports `beta` while the live source says `alpha`. Thirty further laps
 * — ninety more attribution changes — do not move it. It never
 * self-corrects, however long the flapping runs or however many times the
 * process restarts. The saturation bound above is the accurate half of that
 * sentence; the temporariness was not, and the test now pins both halves.
 *
 * Every FIRST-TIME transition still lands, which covers archive#1462's remediation
 * (`beta -> ambiguous -> beta` is three distinct transitions) and every
 * ordinary operator correction; what no longer lands is a repeat lap of a
 * cycle.
 *
 * The counter was not the better alternative — it did not keep the read
 * correct either, and it grew the table until the process that serves the read
 * could no longer start. But a bounded-AND-newest-correct shape does exist
 * outside an append-only log, and was not chosen rather than not available:
 * `orchestration_session_projection_facts` already holds an `attribution` key
 * as a mutable last-write-wins pointer (`orchestration-session-state.ts`'s
 * `projectionFactKeysForEvent`, upserted by
 * `EventStore.projectSessionProjectionFacts`, folded into the read model by
 * `listSessionProjectionEvents`). Re-sequencing the suppressed row, or
 * re-pointing that fact at it, would both keep the newest read correct under
 * saturation. Neither is done here: archive#3495 is an outage fix, and
 * changing what the log means is a design change that belongs in its own
 * decision. What this branch chose is an IMMUTABLE LOG over a correct newest
 * read for a saturated flap — stated so the next reader can revisit the
 * choice rather than re-derive that no choice existed.
 */
function envelopeEventId(
  sessionId: string,
  kind: string,
  previousAttributionKey: string | undefined,
  fingerprint: string,
): string {
  return `attached:session:${createHash('sha256')
    .update(
      `${sessionId}\u0000${kind}\u0000${previousAttributionKey ?? ''}\u0000${fingerprint}`,
    )
    .digest('hex')}`;
}

function boundedPollInterval(value: number): number {
  return Math.max(MIN_POLL_INTERVAL_MS, Math.min(MAX_POLL_INTERVAL_MS, value));
}

/**
 * archive#1462 fix round: canonicalisation must never SILENTLY DROP a
 * configured project, because a dropped candidate removes one side of a tie
 * — turning a genuine ambiguity into a confident, wrong `attributed`. Three
 * ways the first cut did exactly that:
 *
 * - **A literal `~`.** `ProjectConfig.workingDirectory` is stored unexpanded
 *   by `project-service.ts`, and that is the norm for a project created
 *   through the UI. `realpathSync('~/dev/x')` throws `ENOENT`, so a
 *   tilde-stored project never reached the comparison at all. Every sibling
 *   consumer expands first (`orchestration-service.ts`'s
 *   `resolveStartSessionCwd`, `runtime-routes.ts`, `terminal-service.ts`);
 *   this one now matches them.
 * - **Case-variant spellings on a case-insensitive volume.** The JS
 *   `realpathSync` echoes back whatever case the operator typed, so
 *   `/Users/x/DEV/app` and `/Users/x/dev/app` stayed two distinct strings of
 *   EQUAL length — neither longer, neither equal — and the second was
 *   discarded by the tie-break. `realpathSync.native` asks the OS for the
 *   on-disk spelling, so both collapse to one root and the tie forms
 *   (verified on darwin: `.native` normalises, the JS implementation does
 *   not). On case-sensitive volumes it is an identity.
 * - **A root that does not resolve right now** — an unmounted volume, a
 *   deleted checkout. Dropping it hid a real second project on the same
 *   directory. It now falls back to the lexically-absolute path so it still
 *   participates as a candidate. Two residuals, and they point in OPPOSITE
 *   directions — the earlier claim here that the fallback only ever errs
 *   safely was wrong (delta review):
 *   - Usually safe: an unresolvable path cannot be case-normalised or
 *     symlink-resolved, so a stale root spelled in a different case than the
 *     live one still will not join the tie. That direction costs a candidate
 *     and renders `unattributed`, never a fabricated match.
 *   - NOT always safe: `resolve()` collapses `..` LEXICALLY, which a real
 *     `realpath` would not. A stored root `/a/b/../c` whose `/a/b` is a
 *     symlink to `/z` falls back to `/a/c`, while the directory it actually
 *     names is `/c`. Against a shorter competing root, that longer wrong
 *     path wins the tie-break and produces a confident `attributed` for a
 *     project that does not contain the cwd. It needs a `..` traversing a
 *     symlink inside a path that does not currently resolve, which is why
 *     this is documented rather than defended against: the alternative
 *     (refusing to resolve `..` at all) reintroduces the dropped-candidate
 *     bug this fallback exists to fix, for a strictly commoner input.
 */
function canonicalPath(path: string): string | undefined {
  if (!path) return undefined;
  const absolute = resolve(expandTilde(path));
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

function isContainedBy(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

function sourceLabel(source: AttachedSessionSource): string {
  return source.kind;
}

function rememberEvent(
  seen: Map<string, true>,
  eventId: string,
  limit: number,
): void {
  seen.delete(eventId);
  seen.set(eventId, true);
  while (seen.size > limit) {
    const oldest = seen.keys().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
}
