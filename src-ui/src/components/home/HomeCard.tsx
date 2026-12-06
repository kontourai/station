import { type ReactNode, useId } from 'react';
import { IconButton } from '../IconButton';
import { CloseGlyph } from '../icons/Glyph';
import './HomeCard.css';
import './HomeSlotNarrow.css';

/**
 * The frame every card in Home's one slot wears: an icon, a title, the card's
 * own body, an optional action beside it, and a way to close it. Usage
 * sharing, the offer to import Codex prompts and the tip about apps differ
 * only in what they put inside.
 */
export function HomeCard({
  testId,
  title,
  icon,
  action,
  onDismiss,
  dismissLabel,
  dismissDisabled = false,
  iconTone,
  below,
  children,
}: {
  testId: string;
  title: string;
  icon: ReactNode;
  /** A button beside the body (the offer's Import…, the tip's Discover apps). */
  action?: ReactNode;
  onDismiss: () => void;
  /** Names what closing does, so two cards never share one control name. */
  dismissLabel: string;
  dismissDisabled?: boolean;
  /** `accent`: the glyph in a tinted square, as the tip about apps draws it. */
  iconTone?: 'accent';
  /** Full width under the header, for a card whose choices need the room. */
  below?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      className="home-card"
      aria-labelledby={titleId}
      data-testid={testId}
    >
      <span
        className={`home-card__icon${iconTone ? ` home-card__icon--${iconTone}` : ''}`}
        aria-hidden="true"
      >
        {icon}
      </span>
      <div className="home-card__main">
        <h2 className="home-card__title" id={titleId}>
          {title}
        </h2>
        {children}
      </div>
      {action && <div className="home-card__action">{action}</div>}
      <IconButton
        className="home-card__dismiss"
        aria-label={dismissLabel}
        disabled={dismissDisabled}
        onClick={onDismiss}
      >
        <CloseGlyph />
      </IconButton>
      {below && <div className="home-card__below">{below}</div>}
    </section>
  );
}
