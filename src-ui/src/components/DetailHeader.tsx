/**
 * DetailHeader — Shared sticky header for detail panels and full-page views.
 * Enforces consistent hierarchy: identity left, contextual actions right.
 *
 * Heading level is owned by the skeleton, not by the calling view
 * (archive#2931, `docs/design/shell-skeletons.md` §2.1). Inside a
 * `SplitPaneLayout` detail slot the shell already renders the collection title
 * at page level, so this header's title is the ITEM title and renders one level
 * down; everywhere else it is the page's own subject and renders at page level.
 * A view cannot override this — that is the point.
 */
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDetailFooterSlot } from './DetailFooterSlot';
import { useSubjectHeadingLevel } from './detail-pane-context';
import './DetailHeader.css';

interface DetailHeaderProps {
  title: string;
  subtitle?: string;
  badge?: { label: string; variant?: 'success' | 'warning' | 'info' | 'muted' };
  statusDot?: 'connected' | 'disconnected';
  icon?: React.ReactNode;
  /** A leading navigation control for detail routes with a return path. */
  navigation?: React.ReactNode;
  /** Inline identity/status content rendered beside the item title. */
  titleAccessory?: React.ReactNode;
  children?: React.ReactNode; // Action buttons go here
  /**
   * Mobile-only sticky action slot. DetailHeader owns detail chrome, so views
   * do not fork page-local sticky bars for the same editor interaction. It
   * renders in the shell's footer slot (`DetailFooterSlot`), outside the route
   * outlet the bar is fixed over, so that outlet can end at the bar.
   */
  mobileFooter?: React.ReactNode;
  /**
   * `inset` is the header of a record shown inside a card: no band, no
   * sticky position and no side padding, so its title shares the card's own
   * left edge with what sits under it.
   */
  variant?: 'page' | 'inset';
}

export function DetailHeader({
  title,
  subtitle,
  badge,
  statusDot,
  icon,
  navigation,
  titleAccessory,
  children,
  mobileFooter,
  variant = 'page',
}: DetailHeaderProps) {
  const Title = useSubjectHeadingLevel() === 'item' ? 'h3' : 'h2';
  return (
    <>
      <header
        className={[
          'detail-header',
          navigation && 'detail-header--navigable',
          variant === 'inset' && 'detail-header--inset',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <div className="detail-header__left">
          {navigation && (
            <div className="detail-header__navigation">{navigation}</div>
          )}
          {icon && <div className="detail-header__icon">{icon}</div>}
          <div className="detail-header__identity">
            <div className="detail-header__title-row">
              <Title className="detail-header__title">{title}</Title>
              {titleAccessory}
              {badge && (
                <span
                  className={`detail-header__badge detail-header__badge--${badge.variant || 'muted'}`}
                >
                  {badge.label}
                </span>
              )}
              {statusDot && (
                <span className={`status-dot status-dot--${statusDot}`} />
              )}
            </div>
            {subtitle && <p className="detail-header__subtitle">{subtitle}</p>}
          </div>
        </div>
        {children && <div className="detail-header__actions">{children}</div>}
      </header>
      {mobileFooter && (
        <DetailFooterActions>{mobileFooter}</DetailFooterActions>
      )}
    </>
  );
}

const FOOTER_HEIGHT = '--detail-header-mobile-footer-height';

export function DetailFooterActions({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const slot = useDetailFooterSlot();
  const bar = useRef<HTMLDivElement>(null);
  const shown = Boolean(slot && children);
  // A bar that wraps is taller than one row of buttons. Publish its height, so
  // the page above still ends where the bar begins.
  useLayoutEffect(() => {
    const element = bar.current;
    if (!shown || !element || typeof ResizeObserver === 'undefined') return;
    const { style } = document.documentElement;
    const observer = new ResizeObserver(() =>
      style.setProperty(FOOTER_HEIGHT, `${element.offsetHeight}px`),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      style.removeProperty(FOOTER_HEIGHT);
    };
  }, [shown]);
  return slot && children
    ? createPortal(
        <div
          ref={bar}
          className={['detail-header__mobile-footer', className]
            .filter(Boolean)
            .join(' ')}
        >
          {children}
        </div>,
        slot,
      )
    : null;
}
