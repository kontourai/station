import type { SemanticTone } from '@kontourai/ui/react';
import { Fragment, type ReactNode, useId } from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { StatusSummary } from '../StatusSummary';
import './ProposalCard.css';

interface ProposalFact {
  label: string;
  value: ReactNode;
  className?: string;
}

/**
 * The one frame for something an agent proposes in chat (an automation, an
 * appearance, a Task, device access): its title and status, then its facts,
 * then what the card says beyond them, then its actions. The first-release
 * Automation card set the shape; each proposal keeps its own data, approval
 * behavior and words, and only the frame is shared. On a phone the facts
 * stack, each label over its value.
 */
export function ProposalCard({
  kind,
  title,
  badge,
  label,
  className,
  facts,
  children,
  actions,
}: {
  /**
   * A line above the title naming what is proposed and where it stands
   * ("Task proposal · Accepted"), for a card that has always led with one.
   */
  kind?: ReactNode;
  title: ReactNode;
  badge?: { label: string; tone: SemanticTone } | null;
  /** The card's region name, when it is not the title. */
  label?: string;
  className?: string;
  facts?: readonly ProposalFact[];
  /** What the card says after its facts and before its actions. */
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const heading = useId();
  const compact = useIsMobile();
  return (
    <section
      className={className ? `proposal-card ${className}` : 'proposal-card'}
      data-compact={compact || undefined}
      {...(label ? { 'aria-label': label } : { 'aria-labelledby': heading })}
    >
      {kind ? <span className="proposal-card__kind">{kind}</span> : null}
      <StatusSummary headingId={heading} title={title} badge={badge} />
      {facts && facts.length > 0 && (
        <dl className="proposal-card__facts">
          {facts.map((fact) => (
            <Fragment key={fact.label}>
              <dt>{fact.label}</dt>
              <dd className={fact.className}>{fact.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {children}
      {actions}
    </section>
  );
}
