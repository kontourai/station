import { linkedPullRequestDescription } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import type { ReactNode } from 'react';
import type { IdentityMarks as WorkIdentity } from '../../utils/identity-marks';
import { clockTime, relativeTime } from '../../utils/relativeTime';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFacts } from '../../views/home/work-facts';
import { type WorkStatus, workStatusText } from '../../views/home/work-status';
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
} from './InboxRowStatus';
import type { InboxRowChip } from './inbox-row-chips';
import { WorkRunDuration } from './WorkRunDuration';
import './ChatRowCorners.css';

// Keep opt-in issue and browser reads out of Home's initial bundle.
const loadInventoryMarks = () => import('./ChatRowInventoryMarks');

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
  station?: string;
  peerTask: boolean;
  facts?: WorkFacts;
  chips: readonly InboxRowChip[];
  durationId: string;
  reasonId: string;
}) {
  const quietSince = status.rung === 'quiet' ? status.since : undefined;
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
  const showRecency = item.updatedAt > 0 && status.lane !== 'running';
  const contextualChips = chips.filter((chip) => chip.kind !== 'remote');
  return (
    <>
      <span className="chat-row__header">
        {project}
        <span className="chat-row__timing" id={statusId}>
          <span
            className="inbox-row__status"
            data-tone={status.tone}
            data-testid="inbox-row-status"
            title={workStatusText(status)}
          >
            <InboxRowStatusGlyph
              status={status}
              compact
              animate={status.tone === 'active'}
            />
            <span className="sr-only">{status.word}</span>
          </span>
          {status.turnStartedAt !== undefined || quietSince !== undefined ? (
            <WorkRunDuration
              startedAt={status.turnStartedAt}
              quietSince={quietSince}
              className="chat-row__elapsed"
              descriptionId={durationId}
              highlightQuiet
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
            <ChatRowRecency at={item.terminalAt ?? item.updatedAt} now={now} />
          ) : null}
        </span>
      </span>
      {title}
      {(station || branch || failure || contextualChips.length > 0) && (
        <span className="chat-row__differences">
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
              {failure}
            </span>
          )}
          <InboxRowChips chips={contextualChips} />
        </span>
      )}
      {status.reason && status.reason !== failure && (
        <span className="sr-only" id={reasonId} aria-hidden="true">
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
  identity,
  status,
  phone,
  canOpenPullRequest,
}: {
  details: DeviceSettings['chatRowDetails'];
  item: HomeWorkItem;
  facts?: WorkFacts;
  identity: WorkIdentity;
  status: WorkStatus;
  phone: boolean;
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
      {details.engine && identity.marks.length > 0 && (
        <span
          role="img"
          aria-label={identity.engineNames.join(', ') || item.agentLabel}
        >
          <IdentityMarks
            identity={identity}
            size={phone ? 18 : 16}
            fallbackTitle={item.agentLabel}
          />
        </span>
      )}
    </span>
  );
}
