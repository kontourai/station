import { Skeleton } from '@kontourai/ui/react';
import './Skeleton.css';

// The single-block placeholder is the shared @kontourai/ui primitive; re-export
// it so existing Station imports keep working.
export { Skeleton, type SkeletonProps } from '@kontourai/ui/react';

export interface SkeletonListProps {
  count?: number;
  withIcon?: boolean;
  label?: string;
  /**
   * The list is its own status region (default). A container that is already
   * a persistent status region and names the wait itself passes `false`, so
   * one wait is not two nested regions.
   */
  announce?: boolean;
  /**
   * Only the leading mark of each row, centred: the placeholder for a
   * collapsed icon rail, where the text half of a row has no room.
   */
  iconOnly?: boolean;
  /**
   * One line per row at a navigation row's height (the sidebar's Projects),
   * so the list does not shrink by half when its rows arrive.
   */
  compact?: boolean;
}

export interface SkeletonBlockProps {
  /** Number of stacked block placeholders. */
  count?: number;
  label?: string;
  className?: string;
}

/**
 * Stacked block placeholders for a region that is not a list — a page body, a
 * settings section, a stat panel.
 *
 * `SkeletonList` mirrors a row rhythm; this mirrors a prose/card region, and
 * the two together are the whole loading vocabulary (SHELL-13 counted eleven
 * treatments in the shipped app, nine of them one-off strings). A view that
 * needs to say "waiting" reaches for one of these, never for a new sentence:
 * a bespoke "Loading X..." string is untranslatable, unstyled, holds no
 * layout, and — measured across the 28 routes — never agrees with its
 * neighbours on casing, ellipsis or noun.
 */
export function SkeletonBlock({
  count = 3,
  label = 'Loading',
  className,
}: SkeletonBlockProps) {
  return (
    <div
      className={`skeleton-block${className ? ` ${className}` : ''}`}
      role="status"
      aria-busy="true"
      aria-label={label}
    >
      <span className="skeleton-status-label" aria-hidden="true">
        {label}
      </span>
      {Array.from({ length: count }, (_, i) => (
        // Static placeholder blocks: index keys are correct (order never changes).
        <Skeleton variant="block" key={i} />
      ))}
    </div>
  );
}

/**
 * Placeholder rows that mirror SplitPaneLayout's list items, so the list panel
 * keeps its shape while items load (used by 10+ views via SplitPaneLayout).
 * Station-specific layout on top of the shared <Skeleton>.
 */
export function SkeletonList({
  count = 6,
  withIcon = true,
  label = 'Loading',
  announce = true,
  iconOnly = false,
  compact = false,
}: SkeletonListProps) {
  return (
    <div
      className="skeleton-list"
      data-icon-only={iconOnly || undefined}
      data-compact={compact || undefined}
      {...(announce
        ? { role: 'status', 'aria-busy': 'true' as const, 'aria-label': label }
        : {})}
    >
      <span className="skeleton-status-label" aria-hidden="true">
        {label}
      </span>
      {Array.from({ length: count }, (_, i) => (
        // Static placeholder rows: index keys are correct (order never changes).
        <div className="skeleton-list__item" key={i}>
          {withIcon && (
            <Skeleton variant="circle" className="skeleton-list__icon" />
          )}
          {!iconOnly && (
            <div className="skeleton-list__text">
              <Skeleton variant="line" className="skeleton-list__name" />
              {!compact && (
                <Skeleton variant="line" className="skeleton-list__sub" />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
