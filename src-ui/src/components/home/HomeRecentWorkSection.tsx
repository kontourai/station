import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { useGitLocationByThreadId } from '../../hooks/useGitLocationByThreadId';
import { useProjectAccents } from '../../hooks/useProjectAccents';
import { useProjectIcons } from '../../hooks/useProjectIcons';
import { useProjectNames } from '../../hooks/useProjectNames';
import { useRowFocusPreservation } from '../../hooks/useRowFocusPreservation';
import type { SessionIconAgent } from '../../utils/sessionDisplay';
import {
  olderDraftsLabel,
  splitDraftsByAge,
} from '../../views/home/draft-lane';
import {
  foldRepeatedTasks,
  formatWakeTime,
  type HomeLaneItem,
  LIVE_LANE_LABELS,
  type LiveLaneId,
  workAttentionCount,
} from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import { workStatus } from '../../views/home/work-status';
import { Button } from '../Button';
import { useInboxDismissActions } from '../chat-dock/inbox-dismissals';
import { inboxResolutionId } from '../chat-dock/mobile-inbox-selection';
import { useConversationWorkState } from '../chat-dock/useConversationWorkState';
import { DisclosureToggle } from '../DisclosureToggle';
import { ReturnGlyph } from '../icons/Glyph';
import { ReadStatusNote } from '../inbox-row/ReadStatusNote';
import { RowArrivalScope } from '../inbox-row/RowArrival';
import { WorkGroupLabel } from '../inbox-row/WorkGroupLabel';
import { LazyBoundary } from '../LazyBoundary';
import { HideableHeldReadNote } from '../notifications/HideableHeldReadNote';
import { useWarningVisibility } from '../notifications/hidden-warnings';
import {
  type ListRefresh,
  ListRefreshActions,
  ListRefreshStatus,
} from '../refresh/ListRefresh';
import { type UpdatingSource, useUpdating } from '../refresh/updatingSource';
import { Empty, ErrorState, SkeletonList } from '../state';
import { type HomeRowContext, renderHomeWorkRow } from './HomeWorkRow';

const loadHomeRepeatedTasks = () =>
  import('./HomeRepeatedTasks').then((module) => ({
    default: module.HomeRepeatedTasks,
  }));

const SETTLED_PAGE_SIZE = 5;
/** Rows a lane shows before "Show more". */
const LANE_PREVIEW_ROWS = 3;

/** Shows a lane's other rows, and moves focus off the button that leaves. */
function revealRows(button: HTMLElement, show: (all: boolean) => void) {
  const list = button.previousElementSibling;
  flushSync(() => show(true));
  list?.children[LANE_PREVIEW_ROWS]
    ?.querySelector<HTMLElement>('button, a')
    ?.focus();
}

/** One heading per live lane (`workStatus`) — the pulse counts reveal them. */
const LIVE_LANES: readonly {
  id: LiveLaneId;
  label: string;
  headingId: string;
}[] = [
  {
    id: 'needsYou',
    label: LIVE_LANE_LABELS.needsYou,
    headingId: 'home-needs-you-heading',
  },
  {
    id: 'running',
    label: LIVE_LANE_LABELS.running,
    headingId: 'home-running-heading',
  },
  { id: 'idle', label: LIVE_LANE_LABELS.idle, headingId: 'home-idle-heading' },
];
const FINISHED_HEADING_ID = 'home-recently-finished-heading';
const SNOOZED_HEADING_ID = 'home-snoozed-shelf-heading';

/** The remote work read failed; local work stays on screen. */
export interface HomeRemoteReadError {
  description?: string;
  retry?: () => void;
  /**
   * What the failure is, for hiding it until it changes: the retained
   * answer's time and the classified failure. Absent for a refusal, whose
   * notice is the way to get access and cannot be hidden.
   */
  facts?: readonly unknown[];
}

/**
 * What the remote work read has answered. A refetch resets a read with no
 * answer to pending and clears its error, so only a success confirms a
 * recovery; until then a hidden choice is kept.
 */
export interface HomeRemoteReadState {
  /** A successful answer is held (its unavailable environments are current). */
  answered: boolean;
  /** The latest answer succeeded. */
  succeeded: boolean;
}

interface HomeRecentWorkSectionProps {
  /** The section's element id, the page's skip target. */
  id?: string;
  /**
   * The lanes, derived ONCE by the host and shared with everything that
   * counts them. Deriving them a second time here would give the counts
   * their own `useHomeWorkLanes` instance with its own snooze snapshot, so
   * snoozing a row could leave "Snoozed 0" printed above a shelf holding one.
   */
  lanes: HomeWorkLanes;
  /** Whether the host has any work at all — see `HomeWorkContent`. */
  workItems: HomeWorkItem[];
  /** Status facts by item id, derived by the host beside `workItems`. */
  workFacts?: WorkFactsById;
  workLoading: boolean;
  workDegraded: boolean;
  workError: boolean;
  /** Rows held from an earlier answer: when it came, and whether a refresh failed over it. */
  workHeld?: {
    since: number;
    failed: boolean;
    failedReads?: readonly unknown[];
  };
  agents: readonly SessionIconAgent[];
  remoteReadError?: HomeRemoteReadError;
  /** Absent: no answer is known, so no hidden choice is forgotten. */
  remoteRead?: HomeRemoteReadState;
  remoteUnavailable: { environmentId: string; environmentName: string }[];
  remoteAuthenticationRequired: { environmentName: string }[];
  onOpen: (task: HomeWorkItem) => void;
  onRetry: () => void;
  refresh?: ListRefresh;
  updating?: boolean | UpdatingSource;
}

interface HomeWorkController {
  lanes: HomeWorkLanes;
  shelfExpanded: boolean;
  settledVisibleCount: number;
  toggleShelf: () => void;
  showMoreSettled: () => void;
  expandedFamilies: ReadonlySet<string>;
  setExpandedFamilies: React.Dispatch<
    React.SetStateAction<ReadonlySet<string>>
  >;
  detailsFor: string | null;
  setDetailsFor: (id: string | null) => void;
}

function useHomeWorkController(lanes: HomeWorkLanes): HomeWorkController {
  const [expandedFamilies, setExpandedFamilies] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [shelfExpanded, setShelfExpanded] = useState(false);
  const [settledVisibleCount, setSettledVisibleCount] =
    useState(LANE_PREVIEW_ROWS);
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  // A sheet belongs to a row that is on screen. A row that leaves the
  // rendered lanes (snoozed, discarded, paged out) clears it, so the sheet
  // cannot reopen unprompted if the row returns.
  const detailsRowRendered =
    detailsFor !== null &&
    [
      ...lanes.needsYou,
      ...lanes.running,
      ...lanes.idle,
      ...lanes.recentlyFinished,
      ...(lanes.external ?? []),
      ...(lanes.drafts ?? []),
      ...lanes.settled.slice(0, settledVisibleCount),
      ...(lanes.done ?? []),
    ].some(
      (item) =>
        item.id === detailsFor ||
        lanes.childrenById
          ?.get(item.id)
          ?.some((child) => child.id === detailsFor),
    );
  useEffect(() => {
    if (detailsFor !== null && !detailsRowRendered) setDetailsFor(null);
  }, [detailsFor, detailsRowRendered]);
  return {
    expandedFamilies,
    setExpandedFamilies,
    detailsFor,
    setDetailsFor,
    lanes,
    shelfExpanded,
    settledVisibleCount,
    toggleShelf: () => setShelfExpanded((value) => !value),
    showMoreSettled: () =>
      setSettledVisibleCount((count) => count + SETTLED_PAGE_SIZE),
  };
}

/** What every row of the lanes reads, from one controller. */
function useHomeRowContext(
  controller: HomeWorkController,
  workFacts?: WorkFactsById,
): HomeRowContext {
  // Decided once for every row: hover chrome on a fine pointer, the 44px
  // touch chrome on a coarse one (B5).
  const coarsePointer = useCoarsePointer();
  // The same row facts the dock's inbox reads, from the same derivations.
  const gitLocationByThreadId = useGitLocationByThreadId();
  const projectAccentBySlug = useProjectAccents();
  const projectNames = useProjectNames();
  const projectIconBySlug = useProjectIcons();
  return {
    // The lanes' own clock (it already ticks), never a `Date.now()` per row
    // render.
    now: controller.lanes.now,
    workFacts,
    childrenById: controller.lanes.childrenById,
    isWoken: controller.lanes.isWoken,
    expandedFamilies: controller.expandedFamilies,
    setExpandedFamilies: controller.setExpandedFamilies,
    detailsFor: controller.detailsFor,
    setDetailsFor: controller.setDetailsFor,
    chrome: coarsePointer ? 'touch' : 'hover',
    gitLocationByThreadId,
    projectAccentBySlug,
    projectIconBySlug,
    projectNames,
  };
}

/**
 * The Needs you lane on its own, for the top of Home. `label` names the rows
 * left when the newest one already leads the page as Continue.
 */
export function HomeNeedsYou({
  lanes,
  label,
  agents,
  workFacts,
  onOpen,
}: Pick<
  HomeRecentWorkSectionProps,
  'lanes' | 'agents' | 'workFacts' | 'onOpen'
> & { label: string }) {
  const controller = useHomeWorkController(lanes);
  const context = useHomeRowContext(controller, workFacts);
  const ref = useRef<HTMLDivElement>(null);
  useRowFocusPreservation(ref, '.chat-dock-inbox__item');
  return (
    <div ref={ref} tabIndex={-1} className="home-dash__needs">
      <HomeLiveLane
        lane={{ ...LIVE_LANES[0], label }}
        controller={controller}
        agents={agents}
        context={context}
        onOpen={onOpen}
      />
    </div>
  );
}

export function HomeRecentWorkSection(props: HomeRecentWorkSectionProps) {
  const controller = useHomeWorkController(props.lanes);
  const sectionRef = useRef<HTMLElement>(null);
  // A row whose lane changes (or whose lane empties) remounts elsewhere;
  // keep a keyboard user's focus on it. `tabIndex={-1}` is the last-resort
  // fallback target when the row itself is gone.
  useRowFocusPreservation(sectionRef, '.chat-dock-inbox__item');
  return (
    <section
      ref={sectionRef}
      id={props.id}
      className="home-view__recent"
      aria-labelledby="recent-work-heading"
      tabIndex={-1}
    >
      <div className="home-view__section-heading">
        <h2 id="recent-work-heading">Recent work</h2>
        {props.refresh && (
          <ListRefreshStatus
            compact="phone"
            activity="Refreshing recent work…"
            phase={props.refresh.phase}
            updating={props.workLoading ? false : props.updating}
          />
        )}
        {props.refresh && (
          <ListRefreshActions
            direct
            label="Recent work actions"
            refreshLabel="Refresh recent work"
            refresh={props.refresh}
          />
        )}
      </div>
      <RemoteReadFailure
        error={props.remoteReadError}
        succeeded={props.remoteRead?.succeeded === true}
      />
      <RemoteUnavailableNote
        environments={props.remoteUnavailable}
        answered={props.remoteRead?.answered === true}
      />
      <RemoteAuthenticationRequiredNote
        environments={props.remoteAuthenticationRequired}
      />
      <ReadStatusNote items={props.workItems} />
      {props.workHeld && (
        <HideableHeldReadNote
          since={props.workHeld.since}
          failed={props.workHeld.failed}
          warning={{
            id: 'home-work',
            label: 'Recent work could not be refreshed',
            facts: props.workHeld.failedReads ?? [],
          }}
          retrying={props.updating}
          onRefresh={props.onRetry}
        />
      )}
      <RowArrivalScope>
        <HomeWorkContent {...props} controller={controller} />
      </RowArrivalScope>
    </section>
  );
}

function RemoteAuthenticationRequiredNote({
  environments,
}: {
  environments: { environmentName: string }[];
}) {
  if (environments.length === 0) return null;
  const subject =
    environments.length === 1
      ? environments[0].environmentName
      : `${environments.length} remote environments`;
  return (
    <p className="home-view__remote-note" role="status">
      {subject} requires a peer credential before remote work can be read. Add
      or replace its pairing credential, then refresh.
    </p>
  );
}

function RemoteReadFailure({
  error,
  succeeded,
}: {
  error?: HomeRemoteReadError;
  succeeded: boolean;
}) {
  const { hidden, onHide } = useWarningVisibility(
    'home-remote-work',
    !error
      ? succeeded
        ? null
        : undefined
      : error.facts && {
          label: 'Remote work could not be read',
          fingerprint: JSON.stringify(error.facts),
        },
  );
  if (!error || hidden) return null;
  return (
    <ErrorState
      variant="compact"
      title="Remote work unavailable"
      description={error.description}
      action={
        (error.retry || onHide) && (
          <>
            {error.retry && (
              <Button variant="secondary" onClick={error.retry}>
                Retry remote work
              </Button>
            )}
            {onHide && (
              <Button variant="ghost" size="sm" onClick={onHide}>
                Hide until it changes
              </Button>
            )}
          </>
        )
      }
    />
  );
}

function RemoteUnavailableNote({
  environments,
  answered,
}: {
  environments: { environmentId: string; environmentName: string }[];
  answered: boolean;
}) {
  const { hidden, onHide } = useWarningVisibility(
    'home-remote-unavailable',
    // The list comes from the last successful answer; with none held it is
    // unknown, not empty.
    !answered
      ? undefined
      : environments.length === 0
        ? null
        : {
            label: 'Remote environments are unavailable',
            // The environments, not their names: a rename is the same fact.
            fingerprint: JSON.stringify(
              environments.map(({ environmentId }) => environmentId).sort(),
            ),
          },
  );
  if (environments.length === 0 || hidden) return null;
  const message =
    environments.length === 1
      ? `${environments[0].environmentName} is unavailable right now — showing local work only for it.`
      : `${environments.length} remote environments are unavailable right now — showing local work only for them.`;
  return (
    <div className="home-view__remote-note">
      <span role="status">{message}</span>
      {onHide && (
        <>
          {' '}
          <Button variant="ghost" tone="link" size="sm" onClick={onHide}>
            Hide until it changes
          </Button>
        </>
      )}
    </div>
  );
}

function HomeWorkContent({
  workItems,
  workLoading,
  workDegraded,
  workError,
  remoteReadError,
  remoteUnavailable,
  remoteAuthenticationRequired,
  workFacts,
  agents,
  onOpen,
  onRetry,
  updating,
  controller,
}: HomeRecentWorkSectionProps & { controller: HomeWorkController }) {
  const context = useHomeRowContext(controller, workFacts);
  if (workLoading && !workDegraded) {
    return (
      <SkeletonList count={3} withIcon={false} label="Loading recent work" />
    );
  }
  if (workDegraded && workItems.length === 0) {
    return <RecentWorkDegraded onRetry={onRetry} retrying={updating} />;
  }
  if (workError && workItems.length === 0) {
    return <RecentWorkError onRetry={onRetry} retrying={updating} />;
  }
  if (workItems.length === 0) {
    const remoteIncomplete =
      remoteReadError ||
      remoteUnavailable.length > 0 ||
      remoteAuthenticationRequired.length > 0;
    return remoteIncomplete ? null : <RecentWorkEmpty />;
  }
  return (
    <HomeWorkLanesContent
      controller={controller}
      agents={agents}
      context={context}
      onOpen={onOpen}
    />
  );
}

// Both read in the family's voice: a title and the ghost Retry, which carries
// its own spinner and the 44px phone target. The title says it all.
function RecentWorkDegraded({
  onRetry,
  retrying,
}: {
  onRetry: () => void;
  retrying?: boolean | UpdatingSource;
}) {
  const busy = useUpdating(retrying);
  return (
    <ErrorState
      variant="compact"
      title="Recent work is taking longer than expected"
      onRetry={onRetry}
      retrying={busy}
    />
  );
}

function RecentWorkError({
  onRetry,
  retrying,
}: {
  onRetry: () => void;
  retrying?: boolean | UpdatingSource;
}) {
  const busy = useUpdating(retrying);
  return (
    <ErrorState
      variant="compact"
      title="Couldn't load recent work"
      onRetry={onRetry}
      retrying={busy}
    />
  );
}

/**
 * #1536 C2 / V6: one line, no second door. The start form above this
 * section is the action; the empty state only says there is nothing yet.
 */
function RecentWorkEmpty() {
  return <Empty variant="compact" label="Nothing here yet" />;
}

function HomeWorkLanesContent({
  controller,
  agents,
  context,
  onOpen,
}: {
  controller: HomeWorkController;
  agents: readonly SessionIconAgent[];
  context: HomeRowContext;
  onOpen: (task: HomeWorkItem) => void;
}) {
  return (
    <>
      {LIVE_LANES.map((lane) => (
        <HomeLiveLane
          key={lane.id}
          lane={lane}
          controller={controller}
          agents={agents}
          context={context}
          onOpen={onOpen}
        />
      ))}
      <HomeRecentlyFinishedLane
        lanes={controller.lanes}
        agents={agents}
        context={context}
        onOpen={onOpen}
      />
      {controller.lanes.external?.length ? (
        <HomeFoldedLane
          label="From other apps"
          count={controller.lanes.external.length}
          headingId="home-external-heading"
        >
          <ul className="home-view__task-list">
            {controller.lanes.external.map((task) =>
              renderHomeWorkRow({
                task,
                isWoken: false,
                agents,
                onOpen,
                context,
              }),
            )}
          </ul>
        </HomeFoldedLane>
      ) : null}
      {controller.lanes.drafts?.length ? (
        <HomeDraftsSection
          drafts={controller.lanes.drafts}
          agents={agents}
          context={context}
          onOpen={onOpen}
        />
      ) : null}
      <HomeSnoozedShelf controller={controller} />
      {controller.lanes.done?.length ? (
        <HomeDoneLane
          done={controller.lanes.done}
          agents={agents}
          context={context}
          onOpen={onOpen}
        />
      ) : null}
      <HomeSettledTail
        controller={controller}
        agents={agents}
        context={context}
        onOpen={onOpen}
      />
    </>
  );
}

/**
 * A lane folded by default (Drafts, From other apps), behind the shared
 * disclosure toggle; the Snoozed shelf and the dock's folded sections use
 * the same one (C13).
 */
function HomeFoldedLane({
  label,
  count,
  headingId,
  children,
}: {
  label: string;
  count: number;
  headingId: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="home-view__settled-tail" aria-labelledby={headingId}>
      <DisclosureToggle
        id={headingId}
        className="home-view__section-toggle"
        expanded={open}
        onToggle={() => setOpen((value) => !value)}
      >
        <WorkGroupLabel label={label} count={count} />
      </DisclosureToggle>
      {open && children}
    </section>
  );
}

/**
 * #2312: Drafts, each discardable (a server delete). Drafts untouched for a
 * day fold under their own "N older drafts" disclosure — presentation only;
 * nothing ages out of existence.
 */
function HomeDraftsSection({
  drafts,
  agents,
  context,
  onOpen,
}: {
  drafts: readonly HomeLaneItem[];
  agents: readonly SessionIconAgent[];
  context: HomeRowContext;
  onOpen: (task: HomeWorkItem) => void;
}) {
  const { recent, older } = splitDraftsByAge(drafts, Date.now());
  const [olderOpen, setOlderOpen] = useState(false);
  const row = (task: HomeLaneItem) =>
    renderHomeWorkRow({
      task,
      isWoken: false,
      agents,
      onOpen,
      discardDraft: true,
      context,
    });
  return (
    <HomeFoldedLane
      label="Drafts"
      count={drafts.length}
      headingId="home-drafts-heading"
    >
      <ul className="home-view__task-list">{recent.map(row)}</ul>
      {older.length > 0 && (
        <div className="home-view__older-drafts">
          <DisclosureToggle
            className="home-view__section-toggle"
            expanded={olderOpen}
            onToggle={() => setOlderOpen((value) => !value)}
          >
            {olderDraftsLabel(older.length)}
          </DisclosureToggle>
          {olderOpen && (
            <ul className="home-view__task-list">{older.map(row)}</ul>
          )}
        </div>
      )}
    </HomeFoldedLane>
  );
}

function HomeLiveLane({
  lane,
  controller,
  agents,
  context,
  onOpen,
}: {
  lane: (typeof LIVE_LANES)[number];
  controller: HomeWorkController;
  agents: readonly SessionIconAgent[];
  context: HomeRowContext;
  onOpen: (task: HomeWorkItem) => void;
}) {
  const items = controller.lanes[lane.id];
  const [showAll, setShowAll] = useState(false);
  // Empty live lanes render nothing, like Just finished: three "(0)"
  // headings would be noise.
  if (items.length === 0) return null;
  const row = (
    task: HomeLaneItem,
    headline?: Parameters<typeof renderHomeWorkRow>[0]['headline'],
  ) =>
    renderHomeWorkRow({
      task,
      isWoken: controller.lanes.isWoken(task.id),
      agents,
      onOpen,
      onSnooze: (task, wakeAt) => controller.lanes.snooze(task.id, wakeAt),
      // Idle work reads as one line; what is moving or waiting keeps its card.
      size: lane.id === 'idle' ? 'slim' : 'card',
      headline,
      context,
    });
  // A Task whose work chat needs the person keeps its own row: a fold is
  // shut until opened, and an open request is never behind one.
  const folds = foldRepeatedTasks(items, (task) =>
    Boolean(
      controller.lanes.childrenById
        .get(task.id)
        ?.some((member) => workStatus(member, context.now).lane === 'needsYou'),
    ),
  );
  const visible = showAll ? folds : folds.slice(0, LANE_PREVIEW_ROWS);
  const count =
    lane.id === 'needsYou'
      ? workAttentionCount(items, context.now, controller.lanes.childrenById)
      : items.length;
  return (
    <section aria-labelledby={lane.headingId}>
      {/* `tabIndex={-1}`: the lane's count reveals this lane, and a reveal
          that only scrolls leaves a keyboard reader's focus parked where it
          was. */}
      <h3 id={lane.headingId} className="home-view__group-label" tabIndex={-1}>
        <WorkGroupLabel
          label={lane.label}
          // The work listed here (Tasks and chats, with their folded
          // members) that waits on the person. Not the bell's number: that
          // is the Notifications list's pending items (`pendingCount`).
          count={count}
        />
      </h3>
      <ul className="home-view__task-list">
        {visible.map((fold) =>
          fold.items.length === 1 ? (
            row(fold.items[0])
          ) : (
            <LazyBoundary
              key={fold.key}
              load={loadHomeRepeatedTasks}
              pending={
                <li
                  className={`home-view__repeated home-view__repeated--${context.chrome}`}
                >
                  <span className="home-view__repeated-title">
                    {fold.items[0].title}
                  </span>
                </li>
              }
              componentProps={{
                tasks: fold.items,
                workFacts: context.workFacts,
                now: context.now,
                chrome: context.chrome,
                expanded: controller.expandedFamilies.has(fold.key),
                onToggle: () => {
                  // Closing unmounts the rows, and with them an open sheet.
                  if (
                    fold.items.some(
                      (task) =>
                        task.id === controller.detailsFor ||
                        controller.lanes.childrenById
                          .get(task.id)
                          ?.some((child) => child.id === controller.detailsFor),
                    )
                  )
                    controller.setDetailsFor(null);
                  controller.setExpandedFamilies((previous) => {
                    const next = new Set(previous);
                    if (!next.delete(fold.key)) next.add(fold.key);
                    return next;
                  });
                },
                renderRow: row,
              }}
            />
          ),
        )}
      </ul>
      {visible.length < folds.length && (
        <button
          type="button"
          className="home-view__show-more"
          onClick={(event) => revealRows(event.currentTarget, setShowAll)}
        >
          {lane.id === 'needsYou'
            ? `Show all ${count}`
            : `Show ${folds.length - visible.length} more`}
        </button>
      )}
    </section>
  );
}

function HomeRecentlyFinishedLane({
  lanes,
  agents,
  context,
  onOpen,
}: {
  lanes: HomeWorkLanes;
  agents: readonly SessionIconAgent[];
  context: HomeRowContext;
  onOpen: (task: HomeWorkItem) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const { recentlyFinished } = lanes;
  if (recentlyFinished.length === 0) return null;
  const visible = showAll
    ? recentlyFinished
    : recentlyFinished.slice(0, LANE_PREVIEW_ROWS);
  return (
    <section
      className="home-view__settled-tail"
      aria-labelledby={FINISHED_HEADING_ID}
    >
      <h3
        id={FINISHED_HEADING_ID}
        className="home-view__group-label"
        tabIndex={-1}
      >
        <WorkGroupLabel label="Just finished" count={recentlyFinished.length} />
      </h3>
      <ul className="home-view__task-list">
        {visible.map((task) =>
          renderHomeWorkRow({
            task,
            isWoken: false,
            agents,
            onOpen,
            size: 'slim',
            context,
          }),
        )}
      </ul>
      {visible.length < recentlyFinished.length && (
        <button
          type="button"
          className="home-view__show-more"
          onClick={(event) => revealRows(event.currentTarget, setShowAll)}
        >
          Show {recentlyFinished.length - visible.length} more
        </button>
      )}
    </section>
  );
}

/** Chats marked done, folded: each opens as before, and its menu reopens it. */
function HomeDoneLane({
  done,
  agents,
  context,
  onOpen,
}: {
  done: HomeLaneItem[];
  agents: readonly SessionIconAgent[];
  context: HomeRowContext;
  onOpen: (task: HomeWorkItem) => void;
}) {
  const { settled, supported } = useConversationWorkState();
  const { restore, settle, notice } = useInboxDismissActions(
    done,
    context.workFacts,
  );
  // Reopen undoes whichever record marked the chat done, or both.
  const reopen = (task: HomeLaneItem) => {
    const id = inboxResolutionId(
      task,
      context.workFacts?.get(task.id),
      supported,
    );
    if (id !== undefined && Object.hasOwn(settled, id)) settle(id, false);
    restore(task);
  };
  return (
    <>
      <HomeFoldedLane
        label="Marked done"
        count={done.length}
        headingId="home-done-heading"
      >
        <ul className="home-view__task-list">
          {done.map((task) =>
            renderHomeWorkRow({
              task,
              isWoken: false,
              agents,
              onOpen,
              onReopen: reopen,
              size: 'slim',
              context,
            }),
          )}
        </ul>
      </HomeFoldedLane>
      {notice}
    </>
  );
}

function HomeSnoozedShelf({ controller }: { controller: HomeWorkController }) {
  const { lanes } = controller;
  if (lanes.snoozed.length === 0) return null;
  return (
    <section
      className="home-view__snoozed-shelf"
      aria-labelledby={SNOOZED_HEADING_ID}
    >
      <DisclosureToggle
        id={SNOOZED_HEADING_ID}
        className="home-view__section-toggle"
        expanded={controller.shelfExpanded}
        onToggle={controller.toggleShelf}
      >
        <WorkGroupLabel label="Snoozed" count={lanes.snoozed.length} />
      </DisclosureToggle>
      {controller.shelfExpanded && <HomeSnoozedRows controller={controller} />}
    </section>
  );
}

function HomeSnoozedRows({ controller }: { controller: HomeWorkController }) {
  const { lanes } = controller;
  return (
    <ul className="home-view__snoozed-list">
      {lanes.snoozed.map((task) => (
        <li key={task.stableId}>
          <span className="home-view__task-copy">
            <strong>{task.title}</strong>
            <small>
              Wakes{' '}
              {formatWakeTime(
                lanes.snoozedUntil.get(task.id) ?? lanes.now,
                lanes.now,
              )}
            </small>
          </span>
          <button
            type="button"
            className="home-view__row-action"
            aria-label={`Wake ${task.title}`}
            onClick={() => lanes.wake(task.id)}
          >
            <ReturnGlyph />
            Wake
          </button>
        </li>
      ))}
    </ul>
  );
}

function HomeSettledTail({
  controller,
  agents,
  context,
  onOpen,
}: {
  controller: HomeWorkController;
  agents: readonly SessionIconAgent[];
  context: HomeRowContext;
  onOpen: (task: HomeWorkItem) => void;
}) {
  const { settled } = controller.lanes;
  if (settled.length === 0) return null;
  const visible = settled.slice(0, controller.settledVisibleCount);
  // One flat list, newest first (the lane's own order), as on Activity and
  // in the dock: each row's time ("3h", "2d", "Sep 12") already says when, so
  // dated sub-headings ("Today", "Yesterday", ...) would be a second set of
  // names for one lane (#3239).
  return (
    <section
      className="home-view__settled-tail"
      aria-labelledby="home-settled-tail-heading"
    >
      <h3 id="home-settled-tail-heading" className="home-view__group-label">
        <WorkGroupLabel label="Earlier in Station" />
      </h3>
      <ul className="home-view__task-list">
        {visible.map((task) =>
          renderHomeWorkRow({
            task,
            isWoken: false,
            agents,
            onOpen,
            size: 'slim',
            context,
          }),
        )}
      </ul>
      {controller.settledVisibleCount < settled.length && (
        <button
          type="button"
          className="home-view__show-more"
          onClick={controller.showMoreSettled}
        >
          Show {Math.min(SETTLED_PAGE_SIZE, settled.length - visible.length)}{' '}
          more
        </button>
      )}
    </section>
  );
}
