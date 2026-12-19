import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import type { SemanticTone } from '@kontourai/ui/react';
import type { ReactNode } from 'react';
import { pairedStationName } from '../../utils/pairedStationName';
import { LockGlyph } from '../icons/Glyph';
import { StationRunLabel } from '../StationRunLabel';
import { StatusChip } from '../StatusChip';
import './SessionDetail.css';

/** The sender's record stays read only even when the receiver can show the transcript. */
export function PeerTaskHeader({
  session,
  view,
  title,
  badge,
  children,
  actions,
}: {
  session: OrchestrationSessionSummary;
  view: 'pending' | 'output' | 'conversation';
  title?: string;
  badge?: { label: string; tone: SemanticTone };
  children?: ReactNode;
  actions?: ReactNode;
}) {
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
          <span className="peer-task-header__access">
            <LockGlyph />
            Read only
          </span>
          <StationRunLabel
            label={pairedStationName(session.delegation?.environmentName)}
          />
        </h3>
        {children}
      </div>
      {badge && (
        <StatusChip role="status" tone={badge.tone}>
          {badge.label}
        </StatusChip>
      )}
      {actions}
    </header>
  );
}
