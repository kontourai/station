import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import type { SemanticTone } from '@kontourai/ui/react';
import type { ReactNode } from 'react';
import { LockGlyph } from '../icons/Glyph';
import { pairedStationName, StationRunLabel } from '../StationRunLabel';
import { StatusChip } from '../StatusChip';
import './SessionDetail.css';

export function ReadOnlyTask() {
  return (
    <span className="peer-task-header__access">
      <LockGlyph />
      Read only
    </span>
  );
}

export function PeerTaskHeader({
  session,
  summary,
  view,
  title,
  badge,
  children,
  canReply,
  actions,
}: {
  session: OrchestrationSessionSummary;
  summary?: boolean;
  view: 'pending' | 'output' | 'conversation';
  title?: string;
  badge?: { label: string; tone: SemanticTone };
  children?: ReactNode;
  canReply?: boolean;
  actions?: ReactNode;
}) {
  const station = (
    <StationRunLabel
      label={pairedStationName(session.delegation?.environmentName)}
    />
  );
  const access = !canReply && view !== 'pending' && <ReadOnlyTask />;
  const status = badge && (
    <StatusChip role="status" tone={badge.tone}>
      {badge.label}
    </StatusChip>
  );
  // In Chats the title bar owns the name. Copy ID already lives in Details.
  if (summary) {
    return (
      <h3 className="peer-task-header__heading">
        Task
        {station}
        {status}
        {access}
        {children}
      </h3>
    );
  }
  const label = {
    pending: 'Task',
    output: 'Task output',
    conversation: 'Task conversation',
  }[view];
  return (
    <header className="sessions-detail__header peer-task-header" tabIndex={-1}>
      <div className="sessions-detail__identity">
        {title && <h2>{title}</h2>}
        <h3 className="peer-task-header__heading">
          <span>{label}</span>
          {access}
          {station}
        </h3>
        {children}
      </div>
      {status}
      {actions}
    </header>
  );
}
