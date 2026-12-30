import { linkedPullRequestDescription } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import { failureCause } from '@kontourai/station-contracts/session-attention';
import type { ReactNode } from 'react';
import type { IdentityMarks as WorkIdentity } from '../../utils/identity-marks';
import { clockTime, relativeTime, wakeTime } from '../../utils/relativeTime';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { memoryOf } from '../../views/home/remembered-state';
import type { WorkFacts } from '../../views/home/work-facts';
import {
  shortWorkWord,
  type WorkStatus,
  workStatusText,
} from '../../views/home/work-status';
import { LazyInboxLinkedPullRequest } from '../chat-dock/LazyInboxLinkedPullRequest';
import { BranchGlyph, PeopleGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { LinkedPullRequestMark } from '../pull-requests/LinkedPullRequestMark';
import { StationRunLabel } from '../StationRunLabel';
import { IdentityMarks } from './IdentityMarks';
import {
  InboxRowChips,
  InboxRowDuration,
  InboxRowStatusGlyph,
  REASON_TEST_IDS,
} from './InboxRowStatus';
import type { InboxRowChip } from './inbox-row-chips';
import { WorkRunDuration } from './WorkRunDuration';
import './ChatRowCorners.css';

// Keep opt-in issue and browser reads out of Home's initial bundle.
const loadInventoryMarks = () => import('./ChatRowInventoryMarks');

/** A Task's row says how it stands, not that it is a Task. */
const taskWord = (word: string) => word.replace(/^Task · /, '');

/** Who works in it, by name: the agent, and the engine where that differs. */
function chatRowAgentNames(
  item: Pick<HomeWorkItem, 'kind' | 'agentLabel'>,
  identity: WorkIdentity,
): string {
  // A Task nobody is assigned to carries “Task” as its agent's name.
  const agent =
    item.kind === 'task' && item.agentLabel === 'Task' ? '' : item.agentLabel;
  return [...new Set([agent, ...identity.engineNames])]
    .filter(Boolean)
    .join(', ');
}

export function ChatRowAgent({
  item,
  identity,
}: {
  item: HomeWorkItem;
  identity: WorkIdentity;
}) {
  return identity.marks.length > 0 ? (
    <span role="img" aria-label={chatRowAgentNames(item, identity)}>
      <IdentityMarks
        identity={identity}
        size={16}
        fallbackTitle={item.agentLabel}
      />
    </span>
  ) : null;
}

// The compact clock stays visible. Speak its meaning once so a past
// update cannot be mistaken for the elapsed time of a running turn.
export function ChatRowRecency({
  at,
  now,
  className,
}: {
  at: number;
  now: number;
  className?: string;
}) {
  return (
    <>
      <span aria-hidden="true" className={className}>
        {relativeTime(at, now)}
      </span>
      <span className="sr-only">{relativeTime(at, now, 'explicit')}</span>
    </>
  );
}

export function ChatRowCorners({
  item,
  status,
  statusId,
  now,
  project,
  title,
  agent,
  heading,
  questions = 0,
  snoozedUntil,
  station,
  peerTask,
  facts,
  chips,
  durationId,
  reasonId,
}: {
  item: HomeWorkItem;
  status: WorkStatus;
  statusId: string;
  now: number;
  project: ReactNode;
  title: ReactNode;
  /** Who works in it, at the end of the row's first line. */
  agent?: ReactNode;
  /** The section's heading; its own word is not written again. */
  heading?: string;
  /** What this chat and the chats folded into it ask the person. */
  questions?: number;
  /** Put off until then, on the snoozed shelf. */
  snoozedUntil?: number;
  station?: string;
  peerTask: boolean;
  facts?: WorkFacts;
  chips: readonly InboxRowChip[];
  durationId: string;
  reasonId: string;
}) {
  const quietSince = status.rung === 'quiet' ? status.since : undefined;
  const word =
    questions > 1 ? `${questions} questions` : shortWorkWord(item, status);
  const asksLater =
    snoozedUntil !== undefined &&
    (status.rung === 'approval' ||
      status.rung === 'answer' ||
      status.rung === 'waiting');
  // It asks something as well: that is the state, and this stands beside it.
  const notSentToo =
    Boolean(facts?.notSent) && (status.rung !== 'notSent' || questions > 1);
  const workspace = facts?.observedWorkspace;
  const comparisonBranch = workspace?.diffStat?.baseRef.replace(
    /^(?:refs\/heads\/|(?:refs\/remotes\/)?origin\/)/,
    '',
  );
  const branch =
    comparisonBranch && workspace?.branch !== comparisonBranch
      ? workspace?.branch
      : undefined;
  const failure =
    status.rung === 'failed' || status.rung === 'stopped'
      ? (status.detail ?? status.reason)
      : undefined;
  // Also for sub-agents at work with no turn open here (#6137).
  const showRecency =
    item.updatedAt > 0 &&
    (status.lane !== 'running' || (status.childWorkCount ?? 0) > 0);
  const contextualChips = chips.filter((chip) => chip.kind !== 'remote');
  return (
    <>
      {/* First in reading order: a chat is known by its name. The styles put
          the Project, the state, the time and the agent's mark above it. */}
      <span className="chat-row__name">{title}</span>{' '}
      <span className="chat-row__header">
        {agent && <span className="chat-row__agent">{agent}</span>} {project}{' '}
        <span className="chat-row__timing" id={statusId}>
          {memoryOf(item) !== 'unknown' && (
            <span
              className="inbox-row__status"
              data-tone={status.tone}
              data-idle={
                status.word.endsWith(WORK_STATUS_WORDS.idle) || undefined
              }
              data-testid="inbox-row-status"
              title={taskWord(workStatusText(status))}
            >
              <InboxRowStatusGlyph
                status={status}
                compact
                animate={status.tone === 'active'}
              />
              {/* A turning ring says it is at work; everything else says how it
                stands in a word, unless the heading above says it. Beside an
                unsent message the word is always there: a mark is easy to miss. */}
              <span
                className={
                  status.tone === 'active' || (word === heading && !notSentToo)
                    ? 'inbox-row__word sr-only'
                    : 'inbox-row__word'
                }
              >
                {word}
              </span>
            </span>
          )}{' '}
          {quietSince !== undefined && (
            <span className="chat-row__quiet" aria-hidden="true">
              ·{' '}
            </span>
          )}
          {status.turnStartedAt !== undefined || quietSince !== undefined ? (
            <WorkRunDuration
              startedAt={status.turnStartedAt}
              quietSince={quietSince}
              className={
                quietSince === undefined
                  ? 'inbox-row__elapsed'
                  : 'inbox-row__elapsed chat-row__quiet'
              }
              descriptionId={durationId}
              afterWord
            />
          ) : status.since !== undefined ? (
            <InboxRowDuration
              since={status.since}
              now={now}
              durationId={durationId}
              standalone
            />
          ) : status.rung === 'scheduled' && item.nextWakeUpAt ? (
            <span>
              Check at {clockTime(Date.parse(item.nextWakeUpAt), now)}
            </span>
          ) : showRecency ? (
            <ChatRowRecency
              at={item.terminalAt ?? item.updatedAt}
              now={now}
              className="inbox-row__time"
            />
          ) : null}
        </span>
      </span>{' '}
      {(station ||
        branch ||
        failure ||
        asksLater ||
        notSentToo ||
        contextualChips.length > 0) && (
        <span className="chat-row__differences">
          {asksLater && (
            <span className="chat-row__fact">
              Asks you something · until {wakeTime(snoozedUntil, now)}
            </span>
          )}
          {notSentToo && (
            <span className="chat-row__failure">
              {WORK_STATUS_WORDS.notSent}
            </span>
          )}
          {station && (
            <StationRunLabel
              peerTask={peerTask}
              className="chat-row__fact"
              label={station}
            />
          )}
          {branch && (
            <span className="chat-row__fact" title={branch}>
              <BranchGlyph />
              <bdi>{branch}</bdi>
            </span>
          )}
          {failure && (
            <span
              className="chat-row__failure"
              data-testid="inbox-row-failure-reason"
              title={failure}
            >
              {failureCause(failure)}
            </span>
          )}
          <InboxRowChips chips={contextualChips} />
        </span>
      )}
      {status.reason && status.reason !== failure && (
        <span
          className="sr-only"
          id={reasonId}
          aria-hidden="true"
          data-testid={failure ? undefined : REASON_TEST_IDS[status.rung]}
        >
          {status.reason}
        </span>
      )}
    </>
  );
}

export function ChatRowFacts({
  details,
  item,
  facts,
  status,
  canOpenPullRequest,
}: {
  details: DeviceSettings['chatRowDetails'];
  item: HomeWorkItem;
  facts?: WorkFacts;
  status: WorkStatus;
  canOpenPullRequest: boolean;
}) {
  const children = details.subagents ? status.childWorkCount : undefined;
  const links = details.pullRequests ? facts?.pullRequests : undefined;
  const primary = links?.[0];
  const pullRequestLabel = primary && linkedPullRequestDescription(primary);
  const browserProject = details.browserTabs ? item.projectSlug : undefined;
  const threadId =
    facts?.hostDetails !== false &&
    !facts?.station &&
    !item.environmentId &&
    item.delegationEnvironmentKind !== 'peer' &&
    item.kind !== 'remote-session'
      ? item.orchestrationThreadId
      : undefined;
  return (
    <span className="chat-row__right">
      {!!children && (
        <span
          className="chat-row__fact"
          role="img"
          aria-label={`${children} ${children === 1 ? 'subagent' : 'subagents'}`}
        >
          <PeopleGlyph /> {children}
        </span>
      )}
      {primary &&
        links &&
        (canOpenPullRequest ? (
          <LazyInboxLinkedPullRequest
            links={links}
            projectSlug={item.projectSlug}
            forceVisual
          />
        ) : (
          <span
            className="chat-row__fact"
            role="img"
            aria-label={pullRequestLabel}
            title={pullRequestLabel}
          >
            <LinkedPullRequestMark link={primary} extra={links.length - 1} />
          </span>
        ))}
      {threadId && (details.issues || browserProject) && (
        <LazyBoundary
          load={loadInventoryMarks}
          pending={null}
          unavailable={() => null}
          shareAcrossMounts
          componentProps={{
            threadId,
            issues: details.issues,
            browser: browserProject
              ? {
                  projectSlug: browserProject,
                  threadIds: [
                    threadId,
                    item.conversationId,
                    ...(item.orchestrationThreadIds ?? []),
                  ],
                }
              : undefined,
          }}
        />
      )}
    </span>
  );
}
