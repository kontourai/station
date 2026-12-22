import type { GitReadLocation } from '@kontourai/station-sdk';
import type { ReactNode } from 'react';
import type { SessionIconAgent } from '../../utils/sessionDisplay';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { useObservedWorkStatus } from '../../views/home/useObservedWorkStatus';
import type { WorkFacts, WorkFactsById } from '../../views/home/work-facts';
import { InboxRow, type InboxRowProps } from '../chat-dock/ChatDockInboxRows';
import { rowProjectMarks } from '../inbox-row/row-project-marks';
import { WorkItemFamily } from '../inbox-row/WorkItemFamily';
import { LazyBoundary, LazyBoundaryPlacementProvider } from '../LazyBoundary';
import type { FinishedChatActions } from './useFinishedChatActions';
import './HomeWorkRow.css';

const loadSessionPlanProgress = () =>
  import('../TaskPlanProgress').then(({ SessionPlanProgress }) => ({
    default: SessionPlanProgress,
  }));

interface HomeWorkRowProps {
  task: HomeLaneItem;
  isWoken: boolean;
  /**
   * The agent catalog, used only to resolve this row's icon. An agent this
   * Station does not have renders no icon (`inboxRowIconAgent`).
   */
  agents: readonly SessionIconAgent[];
  onOpen: (task: HomeLaneItem) => void;
  /** Present on the live lanes: the row's snooze control, which opens the
   *  shared duration choice and reports the chosen wake time. */
  onSnooze?: (task: HomeLaneItem, wakeAt: number) => void;
  /**
   * #2312: offer "Discard draft" (a server delete) when the row is a Draft
   * the server can name. Set by the Drafts section only.
   */
  discardDraft?: boolean;
  /** `slim` for the settled tail; every other lane renders the full card. */
  size?: 'card' | 'slim';
  /** What this row leads with in place of a title it shares (`InboxRow.headline`). */
  headline?: InboxRowProps['headline'];
  /** The lanes' own clock and the status facts derived beside the items. */
  context: HomeRowContext;
}

export interface HomeRowContext {
  now: number;
  childrenById?: ReadonlyMap<string, readonly HomeLaneItem[]>;
  workFacts?: WorkFactsById;
  expandedFamilies?: ReadonlySet<string>;
  setExpandedFamilies?: (
    update: (previous: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
  isWoken?: (id: string) => boolean;
  /** The item whose Details sheet is open; owned by the section so a row
   *  that changes lane keeps its sheet. */
  detailsFor: string | null;
  setDetailsFor: (id: string | null) => void;
  /**
   * Which chrome the rows render (B5, C8): `hover` on a fine pointer, where
   * the hover card and the snooze control appear over the time slot on
   * hover or focus, exactly as in the dock; `touch` on a coarse pointer,
   * where the row keeps its always-visible 44px Details and one action.
   * Decided once by the section from `useCoarsePointer`.
   */
  chrome: 'hover' | 'touch';
  /**
   * The rows' hover-card git sections, by thread id — the dock's own
   * derivation (`useGitLocationByThreadId`), so a row names the same branch
   * on Home as in the inbox.
   */
  gitLocationByThreadId?: ReadonlyMap<string, GitReadLocation>;
  /** The sidebar's project colours (`useProjectAccents`), by slug. */
  projectAccentBySlug?: ReadonlyMap<string, string>;
  /** The projects' icons (`useProjectIcons`), by slug. */
  projectNames?: ReadonlyMap<string, string>;
  projectIconBySlug?: ReadonlyMap<string, string>;
  /** What a finished chat's row offers (`useFinishedChatActions`). */
  finishedChatActions?: (task: HomeWorkItem) => FinishedChatActions | undefined;
}

/** The discard itself is the button's own server command; Home has no tab
 *  bookkeeping or focus move to add after it. */
const afterDraftDiscarded = () => {};

/**
 * Home's work row is the shared inbox row (#3043), in the chrome its
 * pointer calls for. A Home row used to show the (i) and clock on every row
 * on every pointer — twenty icons on a ten-row page.
 */
export function renderHomeWorkRow({
  task,
  isWoken,
  agents,
  onOpen,
  onSnooze,
  discardDraft = false,
  size = 'card',
  headline,
  context,
}: HomeWorkRowProps) {
  const taskRootId = task.id;
  return (
    <li key={task.stableId}>
      <WorkItemFamily
        root={task}
        members={context.childrenById?.get(task.id)}
        now={context.now}
        expanded={context.expandedFamilies?.has(task.id)}
        onExpandedChange={
          context.setExpandedFamilies
            ? (open) =>
                context.setExpandedFamilies!((previous) => {
                  const next = new Set(previous);
                  if (open) next.add(task.id);
                  else next.delete(task.id);
                  return next;
                })
            : undefined
        }
        onMembersHidden={() => {
          if (
            context.childrenById
              ?.get(task.id)
              ?.some((child) => child.id === context.detailsFor)
          )
            context.setDetailsFor(null);
        }}
        renderRow={(task) => (
          <HomeWorkRowWithPlan
            item={task}
            size={size}
            now={context.now}
            facts={context.workFacts?.get(task.id)}
          >
            <InboxRow
              item={task}
              projectName={
                task.projectSlug
                  ? context.projectNames?.get(task.projectSlug)
                  : undefined
              }
              rowKey={task.stableId}
              isCurrent={false}
              isSnoozed={false}
              now={context.now}
              facts={context.workFacts?.get(task.id)}
              // The folded root's own headline, never its work chats'.
              headline={task.id === taskRootId ? headline : undefined}
              detailsOpen={context.detailsFor === task.id}
              onDetailsOpenChange={(open) =>
                context.setDetailsFor(open ? task.id : null)
              }
              size={size}
              compact={context.chrome === 'touch'}
              chrome={context.chrome}
              agents={agents}
              isWoken={
                context.isWoken?.(task.id) ??
                (task.id === taskRootId && isWoken)
              }
              // Resolved exactly as `InboxGroupList` resolves the dock's rows.
              gitLocation={context.gitLocationByThreadId?.get(
                task.orchestrationThreadId ?? task.chatSessionId ?? '',
              )}
              {...rowProjectMarks(
                task,
                context.projectAccentBySlug,
                context.projectIconBySlug,
              )}
              onActivate={() => onOpen(task)}
              onSnoozeWake={
                onSnooze
                  ? (_item, wakeAt) => {
                      // Home's live lanes hold nothing snoozed, so `null` (unsnooze)
                      // never arrives here; the shelf below wakes rows.
                      if (wakeAt !== null) onSnooze(task, wakeAt);
                    }
                  : undefined
              }
              onDraftDiscarded={discardDraft ? afterDraftDiscarded : undefined}
              {...context.finishedChatActions?.(task)}
            />
          </HomeWorkRowWithPlan>
        )}
      />
    </li>
  );
}

/**
 * #4695: a full-size Home row for a local Session also shows the agent's
 * reported plan under the shared row. The settled tail's one-line rows and
 * rows from another Station do not read it.
 */
function HomeWorkRowWithPlan({
  item,
  size,
  now,
  facts,
  children,
}: {
  item: HomeLaneItem;
  size: 'card' | 'slim';
  now: number;
  facts?: WorkFacts;
  children: ReactNode;
}) {
  const sessionId =
    size === 'card' && item.kind !== 'remote-session'
      ? item.orchestrationThreadId
      : undefined;
  if (!sessionId) return children;
  return (
    <div className="home-work-row">
      {children}
      <HomeWorkRowPlan
        item={item}
        sessionId={sessionId}
        now={now}
        facts={facts}
      />
    </div>
  );
}

/** The plan line, read as the status ladder files the row (the same status
 *  the shared row's status line shows). */
function HomeWorkRowPlan({
  item,
  sessionId,
  now,
  facts,
}: {
  item: HomeLaneItem;
  sessionId: string;
  now: number;
  facts?: WorkFacts;
}) {
  const status = useObservedWorkStatus(item, now, facts);
  if (status.lane === 'drafts') return null;
  return (
    <LazyBoundaryPlacementProvider value="row">
      <LazyBoundary
        load={loadSessionPlanProgress}
        shareAcrossMounts
        surface={{ id: 'session-plan', label: 'agent plan' }}
        pending={null}
        componentProps={{ sessionId, status, className: 'home-work-row__plan' }}
      />
    </LazyBoundaryPlacementProvider>
  );
}
