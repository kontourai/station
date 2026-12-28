import type { ReactNode } from 'react';
import type { ContextMenuGestureHandlers } from '../hooks/useContextMenuGesture';
import { InlineLink } from './InlineLink';
import { ArrowRightGlyph } from './icons/Glyph';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from './state/AttachedNotice';
import './PageRow.css';

interface PageRowProps {
  as?: 'li' | 'div';
  label?: ReactNode;
  title?: ReactNode;
  id?: string;
  'aria-describedby'?: string;
  'data-catalog-id'?: string;
  description?: ReactNode;
  status?: ReactNode;
  statusPlacement?: 'aside' | 'label';
  control?: ReactNode;
  /**
   * How the last change to this row's control ended (a `WriteOutcome` chip):
   * before the control, and on its own line on a phone.
   */
  outcome?: ReactNode;
  /**
   * What happened to this row's own action. Pass `null` while there is nothing
   * to say; the row is no taller for it. It takes over the description's line,
   * and without a description it lies over the gap below the control.
   */
  notice?: AttachedNoticeMessage | null;
  /** Of the notice's text, for the control it is about. */
  noticeId?: string;
  /**
   * What the row's own button opens: under the row at its full width, so the
   * button that was pressed stays where it is.
   */
  opened?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** A mark before the title (an icon tile), kept on the title's line. */
  icon?: ReactNode;
  /** A short label after the title (a `Tag`), kept on the title's line. */
  tag?: ReactNode;
  /**
   * Makes the whole row a link to this address. The title becomes the link and
   * is stretched over the row; the aside sits above it, so a control in it
   * keeps its own click. A row with no `control` shows a trailing chevron.
   */
  to?: string;
  onNavigate?: () => void;
  /**
   * Makes the whole row a button that runs this, for a choice that does not
   * leave the page. It is the same row as `to`: the title is the control and is
   * stretched over the content when a separate action is present.
   */
  onSelect?: () => void;
  /** The row's own menu (`useItemContextMenu`). */
  gesture?: ContextMenuGestureHandlers;
}

/** A domain-neutral label/description/status/control alignment primitive. */
export function PageRow({
  as: Row = 'div',
  label,
  title,
  id,
  'aria-describedby': describedBy,
  'data-catalog-id': catalogId,
  description,
  status,
  statusPlacement = 'aside',
  control,
  outcome,
  notice,
  noticeId,
  opened,
  children,
  className,
  icon,
  tag,
  to,
  onNavigate,
  onSelect,
  gesture,
}: PageRowProps) {
  const heading = title ?? label;
  const linked = Boolean(to || onSelect);
  const rich = Boolean(icon || tag || linked);
  const classes = [
    'page-row',
    linked && 'page-row--linked',
    notice !== undefined && 'page-row--notice',
    onSelect && control && 'page-row--separate-action',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  const chevron = linked && !control;
  const statusElement = status && (
    <div className="page-row__status">{status}</div>
  );
  const words = to ? (
    <InlineLink
      to={to}
      itemLink={Boolean(gesture)}
      className="page-row__link"
      aria-describedby={describedBy}
      onNavigate={onNavigate}
    >
      {heading}
    </InlineLink>
  ) : onSelect ? (
    <button
      type="button"
      className="inline-link page-row__link"
      aria-describedby={describedBy}
      onClick={onSelect}
    >
      {heading}
    </button>
  ) : (
    heading
  );
  const name = (
    <>
      {words}
      {tag}
    </>
  );
  const asideStatus = statusPlacement === 'aside' && statusElement;
  return (
    <Row
      id={id}
      data-catalog-id={catalogId}
      tabIndex={catalogId ? -1 : undefined}
      className={classes}
      // A `⋯` among its controls answers a right-click on the row.
      data-row-menu={gesture ? undefined : ''}
      {...gesture}
    >
      <div className="page-row__content">
        <div className="page-row__heading">
          <div
            className={`page-row__label${rich ? ' page-row__label--rich' : ''}`}
          >
            {icon ? (
              <>
                <span className="page-row__icon">{icon}</span>
                <div className="page-row__title">{name}</div>
              </>
            ) : (
              name
            )}
          </div>
          {statusPlacement === 'label' && statusElement}
        </div>
        {description &&
          (notice === undefined ? (
            <div className="page-row__description">{description}</div>
          ) : (
            <AttachedNotice notice={notice} id={noticeId}>
              <div className="page-row__description">{description}</div>
            </AttachedNotice>
          ))}
        {children}
      </div>
      {(asideStatus || control || outcome || chevron) && (
        <div className="page-row__aside">
          {asideStatus}
          {outcome && <div className="page-row__outcome">{outcome}</div>}
          {control && <div className="page-row__control">{control}</div>}
          {chevron && (
            <span className="page-row__chevron" aria-hidden="true">
              <ArrowRightGlyph />
            </span>
          )}
        </div>
      )}
      {!description && notice !== undefined && (
        <AttachedNotice place="over" notice={notice} id={noticeId} />
      )}
      {opened && <div className="page-row__opened">{opened}</div>}
    </Row>
  );
}
