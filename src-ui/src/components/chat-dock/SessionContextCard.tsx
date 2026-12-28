import {
  type ChatStationTools,
  chatStationToolsDelivery,
  stationToolsReasonMessage,
} from '@kontourai/station-contracts/chat-station-tools';
import {
  pullRequestListWording,
  pullRequestWording,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { GitStatusResult } from '@kontourai/station-sdk';
import type { SessionWorktreeSettlementRead } from '@kontourai/station-sdk/worktree-settlement';
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { agentPagePath } from '../../app-shell/agent-routes';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import {
  formatDateTime,
  relativeTimeAgoFromIso,
} from '../../utils/relativeTime';
import { Button } from '../Button';
import { SessionGoalControl } from '../chat/SessionGoalControl';
import { DisclosureToggle } from '../DisclosureToggle';
import {
  ArchiveGlyph,
  ArrowRightGlyph,
  BranchGlyph,
  DiffGlyph,
  FolderGlyph,
  InboxGlyph,
  PlayGlyph,
} from '../icons/Glyph';
import { useConversationPullRequestLinks } from '../pull-requests/useConversationPullRequestLinks';
import { Empty } from '../state';
import { BranchesLeft } from './BranchesLeft';
import type { ChatDetailsIntent } from './chatDetailsIntent';
import { SessionScheduledSection } from './SessionScheduledSection';
import { WorktreeDiscardControl } from './WorktreeDiscardControl';
import './SessionContextCard.css';
import { branchHeading, branchLabel } from '../../utils/branchLabel';
import { worktreePreservationLabel } from '../../utils/worktree-preservation';
import type { WorkStatusTone } from '../../views/home/work-status';

/**
 * What the session context card shows. Every field is something the dock
 * already computes for its own chrome — the project and directory the
 * header's badge names, the git status behind its branch badge and the
 * Background tasks count — and every action opens a surface that already
 * exists. The card adds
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
     * (`OrchestrationSessionSummary.cwdManagedWorkspace`): the row says so and
     * keeps the path for the tooltip only.
     */
    managed?: boolean;
    /** Open in Chats (or a plugin layout's entry), else the project page. */
    action?: { label: string; onSelect: () => void };
  } | null;
  gitStatus: GitStatusResult | null | undefined;
  /** The Active work Changed files panel; absent without a project. */
  onOpenChanges?: () => void;
  backgroundTasksRunning: number;
  /**
   * Finished background tasks still listed for the chat: with any, the line
   * stays so a phone can open the finished list (#2510).
   */
  backgroundTasksFinished?: number;
  backgroundTasksLimited?: boolean;
  onOpenBackgroundTasks?: () => void;
  conversationId: string | null;
  chatAgent?: { name: string; engine?: string };
  worktreeFacts?: SessionWorktreeSettlementRead;
  /** Chat details, where the linked pull requests are managed. */
  onOpenChatDetails?: () => void;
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
  /**
   * #6067: the Station tools this chat's Session has
   * (`OrchestrationSessionSummary.stationTools`), offered only while the
   * Station tools in chats preview is on. `key` is a `StationToolsInput` as
   * JSON, so a caller's memoised props survive every session read; `onOpen`
   * opens the Agent's Tools tab, where its Station tools row is.
   */
  stationTools?: {
    key: string;
    onOpen: (path: string) => void;
  };
  details?: {
    redesigned?: boolean;
    canMutate?: boolean;
    target?: { intent: ChatDetailsIntent; revision: number };
    setup?: ReactNode;
    work?: ReactNode;
    agentModel?: string;
    approvals?: string;
    activeAt?: string;
    /**
     * Only for a chat that shows its state nowhere else on the screen (a
     * delegated chat read over its parent, coordinator 2026-12-28): the
     * list's word for it. Every other chat leaves its state to the list and
     * the message box (owner, 2026-12-23).
     */
    status?: { text: string; tone: WorkStatusTone };
    usage?: ReactNode;
    /** More of Usage: the bound account's week and the chat's engine history. */
    usageMore?: ReactNode;
    /** Above the sections: what runs the chat, what it is doing, its checkout. */
    now?: ReactNode;
    /** Top of Work: linked changes, lineage and delegated work. */
    overview?: ReactNode;
    /** A folded section's main figure, so nobody opens it to learn if it matters. */
    summaries?: Partial<Record<'setup' | 'usage' | 'work', ReactNode>>;
    /** Whether the chat's menus carry the copy actions (Chat workspace). */
    /** Chat inventory's row opens Work, where the inventory lives. */
    onOpenWork?: () => void;
    /** Details' show, hide and reorder control, after its last section. */
    customize?: ReactNode;
    runningWork?: ReactNode;
    goalSessionId?: string;
    switchAgent?: { onSelect: () => void; disabledReason?: string };
    onOpenSettings?: () => void;
  };
}

/** Said of a chat without a project (chat list, wave 2). */
export const NO_PROJECT_LABEL = 'No project';
/** Said of a folder Station made for this chat, instead of its hash path. */
export const OWN_FOLDER_LABEL = 'Private folder';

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
  const list = pullRequestListWording(observed);
  return (
    <Row
      label={list.heading}
      onSelect={onOpenChatDetails}
      actionHint="Open chat details"
    >
      {links.error ? (
        <span className="session-context-card__gap">
          {list.heading} unavailable
        </span>
      ) : (
        <ul className="session-context-card__prs">
          {observed.slice(0, 3).map((link) => (
            <li
              key={`${link.source}:${link.host}/${link.repository.owner}/${link.repository.name}#${link.ref}`}
            >
              <span className="session-context-card__pr-ref">
                {pullRequestWording(link).reference}
              </span>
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
 * #6067: what Station tools this chat has, as its Session recorded them at
 * the start: the count, with the list folded under it, or that it has none
 * and why. One link goes to the Agent, where they are changed.
 */
/** What a chat's Station tools row is drawn from (`stationTools.key`). */
export interface StationToolsInput {
  fact: ChatStationTools;
  /** The Agent's engine, or the chat's engine connection, by name. */
  engine?: string | null;
  /** The Session's engine, named when `engine` is absent. */
  provider?: string;
  /** A host chat's Agent, whose Tools tab the row links to. */
  agent?: string;
}

function StationToolsRow({
  stationTools,
  run,
}: {
  stationTools: NonNullable<SessionContextCardProps['stationTools']>;
  run: (action?: () => void) => (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { fact, engine, provider, agent } = useMemo(
    () => JSON.parse(stationTools.key) as StationToolsInput,
    [stationTools.key],
  );
  const engineName =
    engine ?? (provider ? engineDisplayLabel(provider) : null) ?? 'This engine';
  const onOpenAgent = agent
    ? () => stationTools.onOpen(agentPagePath(agent, 'tools'))
    : undefined;
  const count = fact.tools.length;
  return (
    <li className="session-context-card__row" data-station-tools>
      <div className="session-context-card__static">
        <span className="session-context-card__label">Station tools</span>{' '}
        <span className="session-context-card__value">
          {fact.reason ? (
            <>
              <span className="session-context-card__primary">
                Not in this chat
              </span>
              <span className="session-context-card__secondary">
                {stationToolsReasonMessage(fact.reason, engineName)}
              </span>
            </>
          ) : (
            <>
              <DisclosureToggle
                className="session-context-card__station-tools-toggle"
                expanded={open}
                controls={listId}
                onToggle={() => setOpen((shown) => !shown)}
              >
                {count} {count === 1 ? 'tool' : 'tools'}
              </DisclosureToggle>
              <div
                id={listId}
                className="session-context-card__station-tools"
                hidden={!open}
              >
                {fact.route ? (
                  <span className="session-context-card__secondary">
                    {chatStationToolsDelivery(fact.route, engineName)}
                  </span>
                ) : null}
                <ul>
                  {fact.tools.map((name) => (
                    <li key={name}>
                      <code>{name}</code>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
          {onOpenAgent ? (
            <button
              type="button"
              className="session-context-card__link session-context-card__station-tools-link"
              onClick={run(onOpenAgent)}
            >
              Agent’s tools
            </button>
          ) : null}
        </span>
      </div>
    </li>
  );
}

/** What became of a chat's worktree, in the row's own words. */
const WORKTREE_OUTCOME = {
  kept: 'Merged into its base',
  released: 'In a pull request',
  'cleaned-up-without-decision': 'Removed when its Session ended',
} as const;

/**
 * The worktree Station made for this chat (#5990): kept until a person
 * discards it, here. Shown only for a chat that holds one. The dialog is not
 * run through the rows' `wrap`: it opens over the sheet, which stays.
 */
function WorktreeRow({
  conversationId,
  facts,
  now,
}: {
  conversationId: string;
  facts: SessionWorktreeSettlementRead;
  now: number;
}) {
  const { worktree, settlement, preserved } = facts;
  const settled = settlement?.state === 'settled' ? settlement : undefined;
  if (!worktree || settled?.outcome === 'discarded') return null;
  const unfinished = settlement?.state === 'pending';
  const settledAgo = relativeTimeAgoFromIso(settled?.settledAt, now);
  return (
    <Row label="Worktree">
      {settled ? (
        <span className="session-context-card__worktree">
          <span className="session-context-card__secondary">
            {WORKTREE_OUTCOME[settled.outcome]}
            {settledAgo ? ` · ${settledAgo}` : ''}
          </span>
          {settled.evidence.branchesLeft && (
            <BranchesLeft
              conversationId={conversationId}
              branches={settled.evidence.branchesLeft}
              more={settled.evidence.moreBranchesLeft}
            />
          )}
        </span>
      ) : (
        <span className="session-context-card__worktree">
          <span className="session-context-card__secondary">
            {unfinished
              ? 'Discard did not finish'
              : preserved
                ? worktreePreservationLabel(preserved)
                : 'Kept for this chat'}
          </span>
          <WorktreeDiscardControl
            conversationId={conversationId}
            path={worktree.path}
          />
        </span>
      )}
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
  target,
  foldedByDefault = false,
  summary,
}: {
  section: keyof typeof detailSectionLabels;
  target?: NonNullable<SessionContextCardProps['details']>['target'];
  children: ReactNode;
  /** Details opens short: a section someone has not chosen starts folded. */
  foldedByDefault?: boolean;
  /** Shown beside a folded section's name. */
  summary?: ReactNode;
}) {
  const id = useId();
  const { chatDetailsCollapsed } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const collapsed = chatDetailsCollapsed[section] ?? foldedByDefault;
  const targetId =
    target?.intent.section === section ? target.revision : undefined;
  const ref = useRef<HTMLDivElement>(null);
  const [dismissedIntent, setDismissedIntent] = useState<number>();
  const [opened, setOpened] = useState(!collapsed);
  const forced = targetId !== undefined && dismissedIntent !== targetId;
  const expanded = forced || !collapsed;
  if (expanded && !opened) setOpened(true);
  const anchor = target?.intent.anchor;
  useLayoutEffect(() => {
    if (!forced || !ref.current) return;
    const element =
      anchor === 'tool-servers'
        ? ref.current.querySelector('[data-chat-details-anchor="tool-servers"]')
        : anchor === 'goal'
          ? ref.current.querySelector('[data-chat-details-anchor="goal"]')
          : null;
    (element ?? ref.current).scrollIntoView?.({ block: 'nearest' });
  }, [anchor, forced]);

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
          onToggle={() => {
            setDismissedIntent(targetId);
            setDeviceSetting('chatDetailsCollapsed', {
              ...chatDetailsCollapsed,
              [section]: expanded,
            });
          }}
        >
          {detailSectionLabels[section]}
        </DisclosureToggle>
        {!expanded && summary && (
          <span className="session-context-card__section-summary">
            {summary}
          </span>
        )}
      </h3>
      <div
        id={id}
        ref={ref}
        hidden={!expanded}
        className="session-context-card__section-body"
      >
        {(expanded || opened) && children}
      </div>
    </section>
  );
}

export function SessionContextRows({
  workspace,
  gitStatus,
  onOpenChanges,
  backgroundTasksRunning,
  backgroundTasksFinished = 0,
  backgroundTasksLimited,
  onOpenBackgroundTasks,
  conversationId,
  chatAgent,
  worktreeFacts,
  onOpenChatDetails,
  origin,
  copyActions,
  wrap = (action) => action(),
  returnFocusTarget,
  stationTools,
  details,
}: SessionContextCardProps & {
  wrap?: (action: () => void) => void;
  returnFocusTarget?: HTMLElement | null;
}) {
  const switchReasonId = useId();
  const changed = gitStatus?.isRepo ? gitStatus.changes.length : 0;
  const activeAt = details?.activeAt;
  const settlement = worktreeFacts?.settlement;
  const discarded =
    settlement?.state === 'settled' && settlement.outcome === 'discarded';
  const discardedAt = discarded ? settlement.settledAt : undefined;
  const now = useCoarseNow(undefined, {
    enabled: Boolean(activeAt || settlement?.settledAt),
  });
  const discardedAgo = relativeTimeAgoFromIso(discardedAt, now);
  const activeAgo = relativeTimeAgoFromIso(activeAt, now);
  // Only where no top block names the engine and model: a delegate's Details.
  const ownLine = details?.now ? undefined : details?.agentModel;
  const run = (action?: () => void) =>
    action ? () => wrap(action) : undefined;
  // What a discard settled to: Setup's Workspace row in either Details.
  const discardedRow = discarded ? (
    <Row
      label="Workspace"
      icon={<FolderGlyph className="session-context-card__glyph" />}
    >
      <span className="session-context-card__primary">
        {settlement.evidence.branchKept === 'checked-out-elsewhere'
          ? 'Discarded. Its branch was kept because another folder has it checked out.'
          : settlement.evidence.branchKept === 'rebase-in-progress'
            ? 'Discarded. Its branch was kept for a rebase in progress.'
            : settlement.evidence.branchKept === 'bisect-in-progress'
              ? 'Discarded. Its branch was kept for a bisect in progress.'
              : settlement.evidence.branchKept === 'recreated'
                ? 'Discarded. Its branch was recreated and kept.'
                : settlement.evidence.branchKept === 'moved'
                  ? 'Discarded. Its branch changed and was kept.'
                  : settlement.evidence.leftFolder
                    ? 'Discarded. The folder at its path was left as it was.'
                    : 'Worktree discarded'}
      </span>
      {discardedAt && discardedAgo ? (
        <time
          className="session-context-card__secondary"
          dateTime={discardedAt}
          title={formatDateTime(discardedAt)}
        >
          {discardedAgo}
        </time>
      ) : null}
    </Row>
  ) : null;
  // "2 running · 3 finished", "3 finished", or nothing to say.
  const tasksSummary =
    [
      backgroundTasksRunning > 0 &&
        `${backgroundTasksRunning} running${backgroundTasksLimited ? ' shown' : ''}`,
      backgroundTasksFinished > 0 && `${backgroundTasksFinished} finished`,
    ]
      .filter(Boolean)
      .join(' · ') || undefined;
  const setupRows = (
    <>
      {discardedRow ??
        (workspace && (workspace.projectName || workspace.directory) ? (
          <Row
            label="Workspace"
            icon={<FolderGlyph className="session-context-card__glyph" />}
            onSelect={run(workspace.action?.onSelect)}
            actionHint={workspace.action?.label}
          >
            <span className="session-context-card__primary">
              {workspace.projectName ??
                (workspace.managed
                  ? NO_PROJECT_LABEL
                  : directoryName(workspace.directory as string))}
            </span>
            {workspace.directory && workspace.managed ? (
              <span
                className="session-context-card__secondary"
                title={workspace.directory}
              >
                {OWN_FOLDER_LABEL}
              </span>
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
        ) : null)}
      {gitStatus?.isRepo === false && gitStatus.folderMissing ? (
        <Row
          label="Branch"
          icon={<BranchGlyph className="session-context-card__glyph" />}
        >
          <span className="session-context-card__primary">
            This chat’s folder is gone
          </span>
        </Row>
      ) : null}
      {gitStatus?.isRepo ? (
        <Row
          label={branchHeading(gitStatus)}
          icon={<BranchGlyph className="session-context-card__glyph" />}
          onSelect={details?.redesigned ? undefined : run(onOpenChanges)}
          actionHint={details?.redesigned ? undefined : 'Open changed files'}
        >
          <span className="session-context-card__primary">
            {branchLabel(gitStatus)}
          </span>
          <span className="session-context-card__secondary">
            {/* Said only when there is something to say (owner,
                2026-12-23): a clean tree adds no words. */}
            {!details?.redesigned &&
              changed > 0 &&
              `${changed} changed file${changed === 1 ? '' : 's'}`}
            {gitStatus.ahead > 0 ? ` · ${gitStatus.ahead} ahead` : ''}
            {gitStatus.behind > 0 ? ` · ${gitStatus.behind} behind` : ''}
          </span>
        </Row>
      ) : null}
      {conversationId && worktreeFacts && !discarded ? (
        <WorktreeRow
          conversationId={conversationId}
          facts={worktreeFacts}
          now={now}
        />
      ) : null}
      {details?.agentModel && (
        <Row label="Agent and model">
          <span className="session-context-card__primary">
            {details.agentModel}
          </span>
        </Row>
      )}
      {details?.approvals && <Row label="Approvals">{details.approvals}</Row>}
      {stationTools ? (
        <StationToolsRow stationTools={stationTools} run={run} />
      ) : null}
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
          <SessionGoalControl
            sessionId={details.goalSessionId}
            canMutate={details.canMutate === true}
          />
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
      {/* Only while something runs, so it always opens something; the
          chat's state and pending messages are the list's and the message
          box's (owner, 2026-12-23). */}
      {tasksSummary ? (
        <Row
          label="Activity"
          onSelect={run(onOpenBackgroundTasks)}
          actionHint="Open background tasks"
        >
          <span className="session-context-card__secondary">
            {`Background tasks — ${tasksSummary}`}
          </span>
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
        <SessionScheduledSection
          conversationId={conversationId}
          chatAgent={chatAgent}
          wrap={wrap}
        />
      ) : null}
    </>
  );
  const copyFooter = (
    <>
      {copyActions?.length ? (
        <div className="session-context-card__footer">
          {copyActions?.map((action) => (
            <button
              key={action.key}
              type="button"
              className="session-context-card__link"
              data-kind="copy"
              onClick={(event) => {
                const trigger = returnFocusTarget ?? event.currentTarget;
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
        {copyFooter}
      </>
    );
  }

  return (
    <>
      {/* The chat's state is the list's and the message box's to show
          (owner, 2026-12-23); Details says when it was last active, the
          same time its row shows. A delegate's Details has no top block,
          so its summary names what runs it first. */}
      {(activeAgo || ownLine || details.status) && (
        <div className="session-context-card__summary">
          {ownLine && <span>{ownLine}</span>}
          {details.status && (
            <span
              className="session-context-card__status"
              data-tone={details.status.tone}
            >
              {details.status.text}
            </span>
          )}
          {activeAgo && (
            <time dateTime={activeAt} title={formatDateTime(activeAt)}>
              {activeAgo}
            </time>
          )}
        </div>
      )}
      {details.now}
      {details.redesigned && (
        // What main's card listed first stays one look away, one line
        // each: background tasks, where the chat came from and its
        // inventory. A row that opens something carries a chevron.
        <div className="session-context-card__lines">
          {/* Only while tasks run or are listed as finished, so it always
              opens something; the pending messages are the message box's
              (owner, 2026-12-23). */}
          {tasksSummary && (
            <DetailsLine
              icon={<PlayGlyph />}
              label="Background tasks"
              value={tasksSummary}
              onSelect={run(onOpenBackgroundTasks)}
            />
          )}
          {origin ? (
            <DetailsLine icon={<InboxGlyph />} label="From" value={origin} />
          ) : null}
          {details.onOpenWork && (
            <DetailsLine
              icon={<ArchiveGlyph />}
              label="Chat inventory"
              onSelect={run(details.onOpenWork)}
            />
          )}
        </div>
      )}
      <DetailsSection
        section="setup"
        target={details.target}
        foldedByDefault={details.redesigned}
        summary={details.summaries?.setup}
      >
        {details.setup ? (
          <>
            {details.setup}
            {stationTools ? (
              <ul className="session-context-card__rows">
                <StationToolsRow stationTools={stationTools} run={run} />
              </ul>
            ) : null}
            {discardedRow ? (
              <ul className="session-context-card__rows">{discardedRow}</ul>
            ) : (
              conversationId &&
              worktreeFacts && (
                <ul className="session-context-card__rows">
                  <WorktreeRow
                    conversationId={conversationId}
                    facts={worktreeFacts}
                    now={now}
                  />
                </ul>
              )
            )}
          </>
        ) : (
          <ul className="session-context-card__rows">{setupRows}</ul>
        )}
      </DetailsSection>
      <DetailsSection
        section="usage"
        target={details.target}
        foldedByDefault={details.redesigned}
        summary={details.summaries?.usage}
      >
        {details.usage ? (
          <div className="session-context-card__usage">{details.usage}</div>
        ) : (
          <Empty variant="compact" label="Usage unavailable" />
        )}
        {details.usageMore}
      </DetailsSection>
      <DetailsSection
        section="work"
        target={details.target}
        foldedByDefault={details.redesigned}
        summary={details.summaries?.work}
      >
        {details.overview}
        {(!details.redesigned || !details.work) && (
          <ul className="session-context-card__rows">{workRows}</ul>
        )}
        {details.work}
        {details.redesigned && details.work && details.runningWork}
        {workFooter}
      </DetailsSection>
      {details.customize}
      {/* Copy chat ID and Copy folder path are the chat menu's, for
          everyone (owner, 2026-12-23): Details carries no copy footer. */}
    </>
  );
}

/** One line of Details' top: icon, label, value, and a chevron if it opens. */
function DetailsLine({
  icon,
  label,
  value,
  onSelect,
}: {
  icon: ReactNode;
  label: string;
  value?: string;
  onSelect?: () => void;
}) {
  const body = (
    <>
      <span className="session-context-card__line-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="session-context-card__line-label">{label}</span>
      {value && (
        <span className="session-context-card__line-value">{value}</span>
      )}
      {onSelect && (
        <ArrowRightGlyph className="session-context-card__line-chevron" />
      )}
    </>
  );
  return onSelect ? (
    <button
      type="button"
      className="session-context-card__line"
      // Read as one phrase ("Background tasks — 2 running"), not run together.
      aria-label={value ? `${label} — ${value}` : undefined}
      onClick={onSelect}
    >
      {body}
    </button>
  ) : (
    <div className="session-context-card__line">{body}</div>
  );
}
