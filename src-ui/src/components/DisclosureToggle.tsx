import type { MouseEvent, ReactNode } from 'react';
import { ArrowDownGlyph } from './icons/Glyph';
import './DisclosureToggle.css';

/**
 * THE one disclosure affordance for a folded section of a list (#3239):
 * a caret on the left of the label that rotates, on a
 * quiet button carrying `aria-expanded`. The dock's "+ Snoozed · 3", Home's
 * native `<details>` triangle for Drafts and its custom "+ Snoozed" button,
 * and the sidebar's "+"/"−" text glyphs were four spellings of one control.
 *
 * Only the affordance is shared: what the section contains, where its
 * expanded state lives (component state, a device setting) and which
 * heading id it carries stay with the host.
 */
export function DisclosureToggle({
  'aria-label': ariaLabel,
  expanded,
  onToggle,
  children,
  id,
  className,
  controls,
  role,
}: {
  'aria-label'?: string;
  expanded: boolean;
  onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
  /** The label: the section's name, with its count where the host shows one. */
  children: ReactNode;
  id?: string;
  className?: string;
  /** The id of the region this toggles, when the host renders one. */
  controls?: string;
  /** Inside a `menu`, where every child is a menu item. */
  role?: 'menuitem';
}) {
  return (
    <button
      type="button"
      role={role}
      id={id}
      className={
        className ? `disclosure-toggle ${className}` : 'disclosure-toggle'
      }
      aria-label={ariaLabel}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
    >
      <ArrowDownGlyph className="disclosure-toggle__caret" />
      <span className="disclosure-toggle__label">{children}</span>
    </button>
  );
}
