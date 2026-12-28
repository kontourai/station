import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { Fragment } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { orchestrationLifecycleLabel } from '../../utils/session-state';
import { sessionKindLabel } from '../../utils/sessionDisplay';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { sessionWorkStatus } from '../../views/sessions/sessions-lane-model';
import { Button } from '../Button';
import { sessionStateTone } from '../kontour/station-tones';
import { StatusChip } from '../StatusChip';
import { PeerTaskHeader } from './PeerTaskHeader';
import {
  type SessionDetailMenuAction,
  SessionDetailMoreMenu,
} from './SessionDetailMoreMenu';

/**
 * The session detail page's identity block: kind, title, one status badge,
 * a plain meta line (agent · model · project · where it started · when), and
 * the page's actions — Open in chat (a Station-owned conversation the chat
 * can reopen) and the metadata menu. Conversation controls live in the body.
 *
 * The raw thread id is not header content any more: it lives in the ⋯ menu
 * (copy) and in Details. The compact-viewport CSS contract
 * (`.sessions-detail--viewport-compact .sessions-detail__eyebrow` etc. in
 * SessionDetail.css) depends on these class names staying put here.
 */
export function SessionDetailHeader({
  session,
  agents,
  title,
  meta,
  isStopped,
  connected,
  connectionLabel,
  currentActivity,
  taskSummary,
  canReply,
  onOpenInChat,
  chatBlocked,
  menuActions,
}: {
  session: OrchestrationSessionSummary;
  agents: AgentData[];
  title: string;
  /** Already-derived meta clauses; empty ones are dropped here. */
  meta: Array<string | null | undefined>;
  /**
   * `isSessionLifecycleStateAtRest` semantics — the session is not doing
   * work. The connection note is gated on this, not terminality
   * (archive#3244): a failed session is retryable, but "failed AND Stop" is
   * the contradiction archive#1170 removed.
   */
  isStopped: boolean;
  connected: boolean;
  connectionLabel?: string;
  currentActivity?: string;
  taskSummary?: boolean;
  canReply?: boolean;
  /** Present only when this session reopens as a real chat. */
  onOpenInChat?: () => void;
  /** Why it does not, when its agent is what is missing. */
  chatBlocked?: { reason: string; onSetUp?: () => void };
  menuActions: readonly SessionDetailMenuAction[];
}) {
  const state = orchestrationLifecycleLabel(session);
  // The badge's word is the status ladder's (the same one the Activity row
  // and the inbox row for this session print); its tone follows the fold.
  const statusWord = sessionWorkStatus(session, agents, Date.now()).word;
  const activity = !isStopped && (
    <span className="sessions-detail__live-indicator" role="status">
      {connectionLabel ?? (connected ? 'Live' : 'Connecting…')}
      {currentActivity && <> · {currentActivity}</>}
    </span>
  );
  if (session.delegation?.environmentKind === 'peer') {
    return (
      <PeerTaskHeader
        session={session}
        summary={taskSummary}
        view="conversation"
        canReply={canReply}
        title={title}
        badge={{ label: statusWord, tone: sessionStateTone(state) }}
        actions={<SessionDetailMoreMenu actions={menuActions} />}
      >
        {activity}
      </PeerTaskHeader>
    );
  }
  const clauses = meta.filter((clause): clause is string =>
    Boolean(clause?.trim()),
  );
  return (
    <header className="sessions-detail__header" tabIndex={-1}>
      <div className="sessions-detail__identity">
        <p className="sessions-detail__eyebrow">{sessionKindLabel(session)}</p>
        <h2>{title}</h2>
        <div className="sessions-detail__status-line">
          <StatusChip
            tone={sessionStateTone(state)}
            className={`sessions-detail__status${statusWord === WORK_STATUS_WORDS.idle ? ' sessions-detail__status--idle' : ''}`}
          >
            {statusWord}
          </StatusChip>
          {activity}
        </div>
        {clauses.length > 0 && (
          <details className="sessions-detail__metadata">
            <summary>Session info</summary>
            <p className="sessions-detail__meta-line">
              {clauses.map((clause, index) => (
                <Fragment key={`${index}:${clause}`}>
                  {index > 0 && ' · '}
                  <span>{clause}</span>
                </Fragment>
              ))}
            </p>
          </details>
        )}
      </div>
      <div className="sessions-detail__actions">
        {onOpenInChat && (
          <Button variant="primary" onClick={onOpenInChat}>
            Open in chat
          </Button>
        )}
        {chatBlocked && (
          <p className="sessions-detail__blocked">
            {chatBlocked.reason}{' '}
            {chatBlocked.onSetUp && (
              <Button
                variant="ghost"
                tone="link"
                size="sm"
                onClick={chatBlocked.onSetUp}
              >
                Set it up
              </Button>
            )}
          </p>
        )}
        <SessionDetailMoreMenu actions={menuActions} />
      </div>
    </header>
  );
}
