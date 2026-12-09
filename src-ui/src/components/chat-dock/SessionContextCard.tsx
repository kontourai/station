import type { WorktreeDiscardInspection } from '@kontourai/station-contracts/workspace-isolation';
import type { GitStatusResult } from '@kontourai/station-sdk';
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useId,
  useLayoutEffect,
  useState,
} from 'react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  formatDateTime,
  relativeTimeAgoFromIso,
} from '../../utils/relativeTime';
import type { WorkStatusTone } from '../../views/home/work-status';
import { Button } from '../Button';
import { SessionGoalControl } from '../chat/SessionGoalControl';
import { DisclosureToggle } from '../DisclosureToggle';
import { BranchGlyph, DiffGlyph, FolderGlyph } from '../icons/Glyph';
import { LoadingDots } from '../LoadingDots';
import { ConfirmModal } from '../modals/ConfirmModal';
import { useConversationPullRequestLinks } from '../pull-requests/useConversationPullRequestLinks';
import { Empty } from '../state';
import { SessionScheduledSection } from './SessionScheduledSection';
import { SESSION_CONTEXT_CARD_WIDTH } from './sessionContextCardModel';
import { useSessionWorktree } from './useSessionWorktree';
import './SessionContextCard.css';

/**
 * What the session context card shows. Every field is something the dock
 * already computes for its own chrome — the project and directory the
 * header's badge names, the git status behind its branch badge, the inbox
 * row's status line, the Background tasks count, the composer's pending
 * queue — and every action opens a surface that already exists. The card adds
 * no read of its own except the pull request links, which share the one
 * cache entry Chat details and the Coding pull requests panel read, the
 * Scheduled section, which shares the chat's agent-schedule entry, and the
 * Worktree row, which reads whether the chat holds a worktree of its own.
 */
export interface SessionContextCardProps {
  workspace: {
    projectName: string | null;
    directory: string | null;
    /**
     * `directory` is a folder Station created for this chat
     * (`OrchestrationSessionSummary.cwdManagedWorkspace`): the row names it
     * "Chat workspace" and keeps the path for the tooltip only.
     */
    managed?: boolean;
    /** Open in Coding, or the project page where there is no coding layout. */
    action?: { label: string; onSelect: () => void };
  } | null;
  gitStatus: GitStatusResult | null | undefined;
  /** The Active work Changed files panel; absent without a project. */
  onOpenChanges?: () => void;
  /** The inbox row's status line for this chat (the ladder), or none yet. */
  status: { text: string; tone: WorkStatusTone } | null;
  backgroundTasksRunning: number;
  backgroundTasksLimited?: boolean;
  onOpenBackgroundTasks?: () => void;
  /** The composer queue's own count ("N pending messages"). */
  pendingMessages: number;
  conversationId: string | null;
  /** Chat details, where the linked pull requests are managed. */
  onOpenChatDetails?: () => void;
  /**
   * Chat inventory, offered only once its host has registered: a host that
   * never arrives (no authority yet, a chunk that failed) leaves no footer,
   * rather than a "loading" label that may never resolve.
   */
  inventory?: {
    onOpen: (trigger: HTMLElement) => void;
  };
  /**
   * Where this chat came from (a delegating Task), as the dock words it. A
   * fact, not a command, so it is a row here rather than a disabled row of
   * the More menu.
   */
  origin?: string;
  /**
   * The chat's clipboard commands (Copy chat ID, session ID, folder path).
   * They live here, beside the facts they copy, rather than in the More menu.
   */
  copyActions?: readonly {
    key: string;
    label: string;
    onSelect: (trigger: HTMLElement) => void;
  }[];
  details?: {
    agentModel?: string;
    approvals?: string;
    startedAt?: string;
    usage?: ReactNode;
    runningWork?: ReactNode;
    goalSessionId?: string;
    switchAgent?: { onSelect: () => void; disabledReason?: string };
    reasoning?: { shown: boolean; onToggle: () => void };
    toolDetails?: { shown: boolean; onToggle: () => void };
    onOpenSettings?: () => void;
  };
}

/** A folder Station made for this chat, named instead of shown as its hash path. */
const MANAGED_WORKSPACE_LABEL = 'Chat workspace';

const directoryName = (path: string) =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path;

function Row({
  label,
  icon,
  children,
  onSelect,
  actionHint,
}: {
  label: string;
  icon?: ReactNode;
  children: ReactNode;
  onSelect?: () => void;
  /**
   * Where a button row goes, said to a screen reader after the words it shows.
   * The row is named by those words and not by a label of its own, so the name
   * always carries what is on screen (Label in Name); the spaces keep the
   * words apart in that name.
   */
  actionHint?: string;
}) {
  const body = (
    <>
      <span className="session-context-card__label">
        {icon}
        {label}
      </span>{' '}
      <span className="session-context-card__value">{children}</span>
      {onSelect && actionHint ? (
        <>
          {' '}
          <span className="sr-only">{actionHint}</span>
        </>
      ) : null}
    </>
  );
  return (
    <li className="session-context-card__row">
      {onSelect ? (
        <button
          type="button"
          className="session-context-card__action"
          onClick={onSelect}
        >
          {body}
        </button>
      ) : (
        <div className="session-context-card__static">{body}</div>
      )}
    </li>
  );
}

function PullRequestsRow({
  conversationId,
  onOpenChatDetails,
}: {
  conversationId: string;
  onOpenChatDetails?: () => void;
}) {
  const { links } = useConversationPullRequestLinks(conversationId);
  const observed = links.data?.links ?? [];
  // Nothing linked says nothing: a row appears over real links or a failed
  // read (a named gap), never over silence or a read in flight.
  if (!links.error && observed.length === 0) return null;
  return (
    <Row
      label="Pull requests"
      onSelect={onOpenChatDetails}
      actionHint="Open chat details"
    >
      {links.error ? (
        <span className="session-context-card__gap">
          Pull requests unavailable
        </span>
      ) : (
        <ul className="session-context-card__prs">
          {observed.slice(0, 3).map((link) => (
            <li
              key={`${link.source}:${link.host}/${link.repository.owner}/${link.repository.name}#${link.ref}`}
            >
              <span className="session-context-card__pr-ref">#{link.ref}</span>
              <bdi className="session-context-card__pr-title">
                {link.status.state === 'current'
                  ? link.status.title
                  : link.status.reason}
              </bdi>
              {link.status.state === 'current' ? (
                <span className="session-context-card__pr-state">
                  {link.status.pullRequestState.toLowerCase()}
                </span>
              ) : null}
            </li>
          ))}
          {observed.length > 3 ? (
            <li className="session-context-card__more">
              +{observed.length - 3} more
            </li>
          ) : null}
        </ul>
      )}
    </Row>
  );
}

/**
 * Why Station refused a discard, by the refusal's code. The generic words
 * for a failed request ("Try again in a moment") hide the one thing the
 * person can do about each of these.
 */
const FOLDER_AT_PATH =
  'A folder is still at this worktree’s path. Unless you use it for something else, delete it, then discard again.';
const DISCARD_REFUSAL_COPY: Readonly<Record<string, string>> = {
  'removal-failed':
    'Station could not remove the folder. Check that it is not in use, read-only or locked in Git, then discard again.',
  'folder-left-behind': FOLDER_AT_PATH,
  'worktree-replaced': FOLDER_AT_PATH,
  'worktree-path-not-a-directory':
    'Something that is not a folder is at this worktree’s path. Remove it, then discard again.',
  'settlement-pending':
    'Another discard of this worktree is still running. Wait a moment, then discard again.',
  'session-running': 'A turn is running here. Wait for it to finish.',
  'uncommitted-changes':
    'The folder has changes that were not here a moment ago. Close this and open Discard again to see them.',
  'branch-moved':
    'The branch gained a commit a moment ago. Close this and open Discard again to see it.',
  'branch-checked-out-elsewhere':
    'Its branch is checked out in another folder. Switch that folder to another branch first.',
};

function discardFailure(error: unknown): string {
  const { code, message } = (error ?? {}) as {
    code?: unknown;
    message?: unknown;
  };
  // Git fails a removal in three ways with three remedies, and only the
  // server knows which: its sentence is the one to show.
  if (code === 'removal-failed' && typeof message === 'string' && message)
    return message;
  return (
    (typeof code === 'string' ? DISCARD_REFUSAL_COPY[code] : undefined) ??
    userFacingErrorMessage(error)
  );
}

/** What became of a chat's worktree, in the row's own words. */
const WORKTREE_OUTCOME = {
  discarded: 'Discarded',
  kept: 'Merged into its base',
  released: 'In a pull request',
  'cleaned-up-without-decision': 'Removed when its Session ended',
} as const;

/**
 * What a discard loses, and whether it can go ahead. `unfinished` is an
 * earlier discard that did not complete: its folder may already be gone, and
 * confirming again completes it.
 */
function discardLosses(
  inspection: WorktreeDiscardInspection | undefined,
  unfinished: boolean,
): { lines: string[]; blocked: boolean } {
  if (!inspection) return { lines: [], blocked: true };
  // Station deletes no folder Git will not vouch for: the person does.
  if (inspection.state === 'left-behind')
    return {
      lines: [
        'Part of the folder is still on disk, and Git no longer lists it as this chat’s worktree.',
        'Unless you use that folder for something else, delete it, then discard again.',
      ],
      blocked: true,
    };
  if (inspection.state === 'missing')
    return unfinished
      ? {
          lines: [
            'The folder is already gone. Discarding finishes the removal.',
          ],
          blocked: false,
        }
      : { lines: ['The folder or its branch is already gone.'], blocked: true };
  if (inspection.state === 'unreadable')
    return { lines: [inspection.detail], blocked: true };
  if (inspection.turnRunning)
    return {
      lines: ['A turn is running here. Wait for it to finish.'],
      blocked: true,
    };
  if (inspection.branchCheckedOutElsewhere)
    return {
      lines: [
        'Its branch is checked out in another folder. Switch that folder to another branch first.',
      ],
      blocked: true,
    };
  const lines = [
    ...(inspection.uncommittedChanges
      ? ['Changes that are not committed']
      : []),
    ...(inspection.commitsNotOnBase === true
      ? [`Commits that are not on ${inspection.baseBranch}`]
      : inspection.commitsNotOnBase === null
        ? ['Commits on this branch, which has no base branch to compare with']
        : []),
    ...(inspection.ignoredFiles > 0
      ? [
          `${inspection.ignoredFiles} ${inspection.ignoredFiles === 1 ? 'file' : 'files'} Git ignores, such as build output and local settings`,
        ]
      : []),
  ];
  return {
    lines:
      lines.length > 0
        ? lines
        : [
            `Nothing is lost: ${inspection.baseBranch ? `every commit is on ${inspection.baseBranch}` : 'the branch has no commits of its own'}, and the folder holds nothing else.`,
          ],
    blocked: false,
  };
}

/**
 * The worktree Station made for this chat (#5990): kept until a person
 * discards it, here. Shown only for a chat that holds one. The dialog is not
 * run through the rows' `wrap`: it opens over the sheet, which stays.
 */
function WorktreeRow({ conversationId }: { conversationId: string }) {
  const [deciding, setDeciding] = useState(false);
  const { facts, inspection, discard, forget } = useSessionWorktree(
    conversationId,
    { inspecting: deciding },
  );
  const now = useCoarseNow(undefined, {
    enabled: Boolean(facts.data?.settlement?.settledAt),
  });
  const worktree = facts.data?.worktree;
  if (!worktree) return null;
  const settlement = facts.data?.settlement;
  // Only a settled record is a decision. A pending one is a discard that
  // did not finish (a file in the folder was open elsewhere): still open.
  const settled = settlement?.state === 'settled' ? settlement : undefined;
  const unfinished = settlement?.state === 'pending';
  const settledAgo = relativeTimeAgoFromIso(settled?.settledAt, now);
  const read = inspection.data?.inspection;
  const losses = discardLosses(read, unfinished);
  const present = read?.state === 'present' ? read : undefined;
  const close = () => {
    setDeciding(false);
    forget();
  };
  return (
    <Row label="Worktree">
      {settled ? (
        <span className="session-context-card__secondary">
          {WORKTREE_OUTCOME[settled.outcome]}
          {settledAgo ? ` · ${settledAgo}` : ''}
        </span>
      ) : (
        <span className="session-context-card__worktree">
          <span className="session-context-card__secondary">
            {unfinished ? 'Discard did not finish' : 'Kept for this chat'}
          </span>
          <Button
            variant="ghost"
            aria-label="Discard worktree"
            onClick={() => setDeciding(true)}
          >
            Discard
          </Button>
        </span>
      )}
      <ConfirmModal
        isOpen={deciding}
        variant="danger"
        title="Discard this chat’s worktree?"
        message="Station removes this chat’s folder and branch. The chat cannot continue afterwards."
        details={
          inspection.isPending ? (
            <LoadingDots />
          ) : inspection.isError ? (
            <p className="editor-error">
              {userFacingErrorMessage(inspection.error)}
            </p>
          ) : (
            <>
              <ul className="session-context-card__losses">
                {losses.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {read?.state === 'left-behind' ? (
                <p className="session-context-card__left-behind">
                  <bdi dir="ltr">{worktree.path}</bdi>
                </p>
              ) : null}
            </>
          )
        }
        confirmLabel={
          present?.uncommittedChanges
            ? 'Discard worktree and changes'
            : 'Discard worktree'
        }
        confirmDisabled={losses.blocked}
        pending={discard.isPending}
        error={discard.error ? discardFailure(discard.error) : null}
        onCancel={close}
        onConfirm={() =>
          discard.mutate(
            present
              ? {
                  expectedHead: present.head,
                  acceptUncommittedLoss: present.uncommittedChanges,
                }
              : // An unfinished discard whose folder is gone: it is completed
                // as it was first asked for.
                {},
            { onSuccess: close },
          )
        }
      />
    </Row>
  );
}

/**
 * The rows, shared by the inline card and the sheet. `wrap` runs before a
 * row's action: the sheet closes itself first, so the surface the row opens
 * is not under a scrim.
 */
const detailSectionLabels = {
  setup: 'Setup',
  usage: 'Usage',
  work: 'Work',
} as const;

function DetailsSection({
  section,
  children,
}: {
  section: keyof typeof detailSectionLabels;
  children: ReactNode;
}) {
  const id = useId();
  const { chatDetailsCollapsed } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const expanded = !chatDetailsCollapsed[section];

  return (
    <section
      aria-labelledby={`${id}-toggle`}
      data-chat-details-section={section}
    >
      <h3 className="session-context-card__section">
        <DisclosureToggle
          id={`${id}-toggle`}
          className="session-context-card__section-toggle"
          expanded={expanded}
          controls={id}
          onToggle={() =>
            setDeviceSetting('chatDetailsCollapsed', {
              ...chatDetailsCollapsed,
              [section]: expanded,
            })
          }
        >
          {detailSectionLabels[section]}
        </DisclosureToggle>
      </h3>
      <div id={id} hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}

export function SessionContextRows({
  workspace,
  gitStatus,
  onOpenChanges,
  status,
  backgroundTasksRunning,
  backgroundTasksLimited,
  onOpenBackgroundTasks,
  pendingMessages,
  conversationId,
  onOpenChatDetails,
  inventory,
  origin,
  copyActions,
  wrap = (action) => action(),
  inventoryTrigger,
  details,
}: SessionContextCardProps & {
  wrap?: (action: () => void) => void;
  /**
   * The element the inventory returns focus to. The sheet's own button
   * unmounts as the sheet closes, so the sheet names its chip instead.
   */
  inventoryTrigger?: HTMLElement | null;
}) {
  const switchReasonId = useId();
  const changed = gitStatus?.isRepo ? gitStatus.changes.length : 0;
  const startedAt = details?.startedAt;
  const now = useCoarseNow(undefined, { enabled: Boolean(startedAt) });
  const relativeStart = relativeTimeAgoFromIso(startedAt, now);
  const run = (action?: () => void) =>
    action ? () => wrap(action) : undefined;
  const setupRows = (
    <>
      {workspace && (workspace.projectName || workspace.directory) ? (
        <Row
          label="Workspace"
          icon={<FolderGlyph className="session-context-card__glyph" />}
          onSelect={run(workspace.action?.onSelect)}
          actionHint={workspace.action?.label}
        >
          <span
            className="session-context-card__primary"
            title={
              workspace.managed && !workspace.projectName
                ? (workspace.directory ?? undefined)
                : undefined
            }
          >
            {workspace.projectName ??
              (workspace.managed
                ? MANAGED_WORKSPACE_LABEL
                : directoryName(workspace.directory as string))}
          </span>
          {workspace.directory && workspace.managed ? (
            workspace.projectName ? (
              <span
                className="session-context-card__secondary"
                title={workspace.directory}
              >
                {MANAGED_WORKSPACE_LABEL}
              </span>
            ) : null
          ) : workspace.directory ? (
            <span
              className="session-context-card__secondary session-context-card__path"
              title={workspace.directory}
            >
              <bdi dir="ltr">{workspace.directory}</bdi>
            </span>
          ) : null}
          {workspace.action ? (
            <span className="session-context-card__hint" aria-hidden="true">
              {workspace.action.label}
            </span>
          ) : null}
        </Row>
      ) : null}
      {gitStatus?.isRepo ? (
        <Row
          label="Branch"
          icon={<BranchGlyph className="session-context-card__glyph" />}
          onSelect={details ? undefined : run(onOpenChanges)}
          actionHint={details ? undefined : 'Open changed files'}
        >
          <span className="session-context-card__primary">
            {gitStatus.branch}
          </span>
          <span className="session-context-card__secondary">
            {!details &&
              (changed === 0
                ? 'Working tree is clean'
                : `${changed} changed file${changed === 1 ? '' : 's'}`)}
            {gitStatus.ahead > 0 ? ` · ${gitStatus.ahead} ahead` : ''}
            {gitStatus.behind > 0 ? ` · ${gitStatus.behind} behind` : ''}
          </span>
        </Row>
      ) : null}
      {conversationId && <WorktreeRow conversationId={conversationId} />}
      {details?.agentModel && (
        <Row label="Agent and model">
          <span className="session-context-card__primary">
            {details.agentModel}
          </span>
        </Row>
      )}
      {details?.approvals && <Row label="Approvals">{details.approvals}</Row>}
      {details?.switchAgent && (
        <li>
          <Button
            variant="ghost"
            aria-haspopup="dialog"
            disabled={Boolean(details.switchAgent.disabledReason)}
            aria-describedby={
              details.switchAgent.disabledReason ? switchReasonId : undefined
            }
            onClick={run(details.switchAgent.onSelect)}
          >
            Switch agent…
          </Button>
          {details.switchAgent.disabledReason && (
            <p id={switchReasonId} className="session-context-card__secondary">
              {details.switchAgent.disabledReason}
            </p>
          )}
        </li>
      )}
      {details?.goalSessionId && (
        <li>
          <SessionGoalControl sessionId={details.goalSessionId} />
        </li>
      )}
      {details?.reasoning && (
        <li>
          <Button
            variant="ghost"
            aria-pressed={details.reasoning.shown}
            onClick={details.reasoning.onToggle}
          >
            Show reasoning
          </Button>
        </li>
      )}
      {details?.toolDetails && (
        <li>
          <Button
            variant="ghost"
            aria-pressed={details.toolDetails.shown}
            onClick={details.toolDetails.onToggle}
          >
            Show tool details
          </Button>
        </li>
      )}
      {details?.onOpenSettings && (
        <li>
          <Button variant="ghost" onClick={run(details.onOpenSettings)}>
            More in Settings
          </Button>
        </li>
      )}
    </>
  );
  const workRows = (
    <>
      {details && changed > 0 && (
        <li>
          <button
            type="button"
            className="session-context-card__link"
            onClick={run(onOpenChanges)}
          >
            <DiffGlyph className="session-context-card__glyph" /> {changed}{' '}
            changed {changed === 1 ? 'file' : 'files'}
          </button>
        </li>
      )}
      {(
        details
          ? backgroundTasksRunning > 0 || pendingMessages > 0
          : status || onOpenBackgroundTasks
      ) ? (
        <Row
          label="Activity"
          onSelect={run(onOpenBackgroundTasks)}
          actionHint="Open background tasks"
        >
          {status && !details ? (
            <span
              className="session-context-card__status"
              data-tone={status.tone}
            >
              {status.text}
            </span>
          ) : null}
          {(!details || backgroundTasksRunning > 0) && (
            <span className="session-context-card__secondary">
              {backgroundTasksRunning > 0
                ? `Background tasks — ${backgroundTasksRunning} running${backgroundTasksLimited ? ' shown' : ''}`
                : 'No background tasks running'}
            </span>
          )}
          {pendingMessages > 0 ? (
            <span className="session-context-card__secondary">
              {pendingMessages} pending message
              {pendingMessages === 1 ? '' : 's'}
            </span>
          ) : null}
        </Row>
      ) : null}
      {details?.runningWork && <li>{details.runningWork}</li>}
      {origin ? (
        <Row label="From">
          <span className="session-context-card__primary">{origin}</span>
        </Row>
      ) : null}
      {conversationId ? (
        <PullRequestsRow
          conversationId={conversationId}
          onOpenChatDetails={run(onOpenChatDetails)}
        />
      ) : null}
    </>
  );
  const workFooter = (
    <>
      {conversationId ? (
        <SessionScheduledSection conversationId={conversationId} wrap={wrap} />
      ) : null}
      {inventory || copyActions?.length ? (
        <div className="session-context-card__footer">
          {inventory ? (
            <button
              type="button"
              className="session-context-card__link"
              aria-haspopup="dialog"
              data-kind={details ? 'copy' : undefined}
              onClick={(event) => {
                const trigger = inventoryTrigger ?? event.currentTarget;
                wrap(() => inventory.onOpen(trigger));
              }}
            >
              Chat inventory
            </button>
          ) : null}
          {copyActions?.map((action) => (
            <button
              key={action.key}
              type="button"
              className="session-context-card__link"
              data-kind="copy"
              onClick={(event) => {
                const trigger = inventoryTrigger ?? event.currentTarget;
                wrap(() => action.onSelect(trigger));
              }}
            >
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );

  if (!details) {
    return (
      <>
        <ul className="session-context-card__rows">
          {setupRows}
          {workRows}
        </ul>
        {workFooter}
      </>
    );
  }

  return (
    <>
      <div className="session-context-card__summary">
        {status && (
          <span
            className="session-context-card__status"
            data-tone={status.tone}
          >
            {status.text}
          </span>
        )}
        {relativeStart && (
          <>
            {status && <span aria-hidden="true">·</span>}
            <time dateTime={startedAt} title={formatDateTime(startedAt)}>
              {relativeStart}
            </time>
          </>
        )}
      </div>
      <DetailsSection section="setup">
        <ul className="session-context-card__rows">{setupRows}</ul>
      </DetailsSection>
      <DetailsSection section="usage">
        {details.usage ? (
          <div className="session-context-card__usage">{details.usage}</div>
        ) : (
          <Empty variant="compact" label="Usage unavailable" />
        )}
      </DetailsSection>
      <DetailsSection section="work">
        <ul className="session-context-card__rows">{workRows}</ul>
        {workFooter}
      </DetailsSection>
    </>
  );
}

/**
 * The inline card: a column at the dock's right edge when the dock has room.
 * `onPresentChange` reports that it is actually on screen: the header keeps
 * the facts the card repeats until then, so a chunk still loading (or one
 * that failed to load) never leaves them shown nowhere.
 */
function SessionContextCardImpl({
  onPresentChange,
  exiting = false,
  ...props
}: SessionContextCardProps & {
  onPresentChange?: (present: boolean) => void;
  /**
   * Leaving: kept mounted for one motion beat (`SESSION_CONTEXT_EXIT_MS`)
   * while it fades in place, so it does not vanish mid-sentence; inert
   * while it does, because it is already gone as far as the user is
   * concerned.
   */
  exiting?: boolean;
}) {
  useLayoutEffect(() => {
    onPresentChange?.(true);
    return () => onPresentChange?.(false);
  }, [onPresentChange]);
  return (
    <aside
      className={`session-context-card${exiting ? ' session-context-card--exiting' : ''}`}
      aria-label="This chat"
      aria-hidden={exiting || undefined}
      inert={exiting || undefined}
      style={
        {
          width: SESSION_CONTEXT_CARD_WIDTH,
          '--session-context-card-width': `${SESSION_CONTEXT_CARD_WIDTH}px`,
        } as CSSProperties
      }
    >
      <h2 className="session-context-card__title">This chat</h2>
      <SessionContextRows {...props} />
    </aside>
  );
}

/** Memoised: the dock re-renders on every resize frame and stream event. */
export const SessionContextCard = memo(SessionContextCardImpl);
