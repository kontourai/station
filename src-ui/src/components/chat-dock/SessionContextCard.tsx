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
  type CSSProperties,
  memo,
  type ReactNode,
  type Ref,
  useId,
  useLayoutEffect,
  useMemo,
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
import type { WorkStatusTone } from '../../views/home/work-status';
import { Button } from '../Button';
import { SessionGoalControl } from '../chat/SessionGoalControl';
import { DisclosureToggle } from '../DisclosureToggle';
import { BranchGlyph, DiffGlyph, FolderGlyph } from '../icons/Glyph';
import { useConversationPullRequestLinks } from '../pull-requests/useConversationPullRequestLinks';
import { Empty } from '../state';
import { BranchesLeft } from './BranchesLeft';
import { SessionScheduledSection } from './SessionScheduledSection';
import { SESSION_CONTEXT_CARD_WIDTH } from './sessionContextCardModel';
import { WorktreeDiscardControl } from './WorktreeDiscardControl';
import '../InlineLink.css';
import './SessionContextCard.css';
import { branchHeading, branchLabel } from '../../utils/branchLabel';
import { worktreePreservationLabel } from '../../utils/worktree-preservation';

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
    /** Open in Chats (or a plugin layout's entry), else the project page. */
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
  chatAgent?: { name: string; engine?: string };
  worktreeFacts?: SessionWorktreeSettlementRead;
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
  /** Opens the chat `origin` names, when it names one this reader can open. */
  onOpenOrigin?: () => void;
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
    agentModel?: string;
    approvals?: string;
    startedAt?: string;
    usage?: ReactNode;
    runningWork?: ReactNode;
    goalSessionId?: string;
    switchAgent?: { onSelect: () => void; disabledReason?: string };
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
  chatAgent,
  worktreeFacts,
  onOpenChatDetails,
  inventory,
  origin,
  onOpenOrigin,
  copyActions,
  wrap = (action) => action(),
  inventoryTrigger,
  inventoryButtonRef,
  stationTools,
  details,
}: SessionContextCardProps & {
  wrap?: (action: () => void) => void;
  /**
   * The element the inventory returns focus to. The sheet's own button
   * unmounts as the sheet closes, so the sheet names its chip instead.
   */
  inventoryTrigger?: HTMLElement | null;
  inventoryButtonRef?: Ref<HTMLButtonElement>;
}) {
  const switchReasonId = useId();
  const changed = gitStatus?.isRepo ? gitStatus.changes.length : 0;
  const startedAt = details?.startedAt;
  const settlement = worktreeFacts?.settlement;
  const discarded =
    settlement?.state === 'settled' && settlement.outcome === 'discarded';
  const discardedAt = discarded ? settlement.settledAt : undefined;
  const now = useCoarseNow(undefined, {
    enabled: Boolean(startedAt || settlement?.settledAt),
  });
  const discardedAgo = relativeTimeAgoFromIso(discardedAt, now);
  const relativeStart = relativeTimeAgoFromIso(startedAt, now);
  const run = (action?: () => void) =>
    action ? () => wrap(action) : undefined;
  const setupRows = (
    <>
      {discarded ? (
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
      ) : workspace && (workspace.projectName || workspace.directory) ? (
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
          onSelect={details ? undefined : run(onOpenChanges)}
          actionHint={details ? undefined : 'Open changed files'}
        >
          <span className="session-context-card__primary">
            {branchLabel(gitStatus)}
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
          <SessionGoalControl sessionId={details.goalSessionId} />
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
        <Row label="From" onSelect={run(onOpenOrigin)} actionHint="Open chat">
          <span
            className={
              onOpenOrigin ? 'inline-link' : 'session-context-card__primary'
            }
          >
            {origin}
          </span>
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
      {inventory || copyActions?.length ? (
        <div className="session-context-card__footer">
          {inventory ? (
            <button
              type="button"
              className="session-context-card__link"
              aria-haspopup="dialog"
              ref={inventoryButtonRef}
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
  inventoryButtonRef?: Ref<HTMLButtonElement>;
  /**
   * Leaving: kept mounted for one motion beat (`SESSION_CONTEXT_EXIT`)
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
