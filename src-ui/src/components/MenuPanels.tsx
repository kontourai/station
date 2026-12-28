import type React from 'react';
import { Fragment, useCallback, useId, useLayoutEffect, useState } from 'react';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import type { ContextMenuPoint } from '../hooks/useContextMenuGesture';
import {
  getFoldGeometry,
  subscribeFoldGeometry,
} from '../platform/fold/foldStore';
import type { ActionOverflowMenu, OverflowAction } from './ActionOverflowMenu';
import { AnchoredMenu } from './AnchoredMenu';
import type { ContextMenu } from './ContextMenu';
import { DisclosureToggle } from './DisclosureToggle';
import { CheckGlyph } from './icons/Glyph';
import { Keycap } from './Keycap';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from './ResponsiveDialogSurface';

/** Sorts destructive rows to the end; see `OverflowAction.tone`. */
const dangerLast = (
  a: Pick<OverflowAction, 'tone'>,
  b: Pick<OverflowAction, 'tone'>,
) => Number(a.tone === 'danger') - Number(b.tone === 'danger');

/** "⌘G" → "Meta+G", the `aria-keyshortcuts` spelling; "Ctrl+G" stays. */
function ariaShortcut(shortcut: string): string {
  return shortcut.replace('⌘', 'Meta+');
}

const MENU_GAP_PX = 6;
/** The closest the menu may sit to a viewport edge. */
const VIEWPORT_GUTTER_PX = 8;
/** `.menu-row`'s fine-pointer height: the estimate used before layout. */
const MENU_ROW_PX = 32;
/** `.menu-surface`'s `padding: var(--space-3)`, top and bottom. */
const MENU_PADDING_PX = 12;
/**
 * Room the menu is GUESSED to need, for the first paint only — the menu has
 * not been laid out when the trigger is pressed. `placeMenu` replaces the
 * guess with the measured height before that paint is shown, which is what
 * makes rows of other heights (a 44px touch row, a two-line reason row) land
 * on the correct side.
 */
const roomNeededPx = (rowCount: number) =>
  rowCount * MENU_ROW_PX + MENU_PADDING_PX + MENU_GAP_PX;

/** The first paint's position, from the trigger's rect and the guess above. */
function pressPosition(
  trigger: HTMLElement,
  rowCount: number,
): React.CSSProperties {
  const rect = trigger.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom;
  return below < roomNeededPx(rowCount)
    ? {
        bottom: `${window.innerHeight - rect.top + MENU_GAP_PX}px`,
        right: `${window.innerWidth - rect.right}px`,
      }
    : {
        top: `${rect.bottom + MENU_GAP_PX}px`,
        right: `${window.innerWidth - rect.right}px`,
      };
}

export function ContextMenuPanel({
  at,
  origin,
  returnFocus,
  label,
  actions,
  onClose,
}: React.ComponentProps<typeof ContextMenu>) {
  // Destructive rows last, behind a rule, wherever the caller listed them.
  const ordered = [...actions].sort(dangerLast);
  const id = useId();
  const groupId = (group: string) =>
    id + ordered.findIndex((action) => action.group === group);

  return (
    <AnchoredMenu
      anchor={origin}
      returnFocusTarget={returnFocus}
      at={at}
      label={label}
      onClose={onClose}
      className="menu-surface context-menu"
      backdropLabel="Close menu"
      backdropClassName="context-menu__backdrop"
    >
      {ordered.map((action, index) => (
        <Fragment key={action.key}>
          {index > 0 &&
            (action.separatorBefore ||
              dangerLast(action, ordered[index - 1]!) > 0 ||
              action.group !== ordered[index - 1]!.group) && (
              <hr className="action-overflow__separator" />
            )}
          {action.group && action.group !== ordered[index - 1]?.group && (
            <div
              id={groupId(action.group)}
              className="action-overflow__heading"
              role="presentation"
            >
              {action.group}
            </div>
          )}
          <button
            type="button"
            role="menuitem"
            className={`menu-row${action.tone === 'danger' ? ' action-overflow__row--danger' : ''}${action.disabledReason || action.unavailable ? ' action-overflow__row--explained' : ''}`}
            disabled={action.disabled && !action.disabledReason}
            aria-disabled={
              action.unavailable || !!action.disabledReason || undefined
            }
            aria-label={action.disabledReason ? action.label : undefined}
            aria-describedby={
              [
                action.group && groupId(action.group),
                action.disabledReason && `${id}-reason-${index}`,
              ]
                .filter(Boolean)
                .join(' ') || undefined
            }
            onClick={(event) => {
              event.stopPropagation();
              if (action.unavailable || action.disabled) return;
              onClose();
              action.onSelect();
            }}
          >
            {action.disabledReason ? (
              <span className="action-overflow__row-text">
                <span>{action.label}</span>
                <span
                  id={`${id}-reason-${index}`}
                  className="action-overflow__reason"
                >
                  {action.disabledReason}
                </span>
              </span>
            ) : (
              action.label
            )}
            {action.hint && (
              <span className="action-overflow__hint">{action.hint}</span>
            )}
          </button>
        </Fragment>
      ))}
    </AnchoredMenu>
  );
}

type OverflowProps = Pick<
  React.ComponentProps<typeof ActionOverflowMenu>,
  | 'actions'
  | 'label'
  | 'menuLabel'
  | 'sheetTitle'
  | 'sheetClassName'
  | 'reserveGlyphColumn'
  | 'matchTriggerWidth'
  | 'showIndicators'
>;

export function OverflowPanel({
  actions,
  lead,
  at,
  sheet,
  ownRef,
  menuRef,
  setOpen,
  label,
  menuLabel = label,
  sheetTitle,
  sheetClassName,
  reserveGlyphColumn,
  matchTriggerWidth,
  showIndicators,
}: OverflowProps & {
  lead: readonly OverflowAction[];
  at?: ContextMenuPoint;
  sheet: boolean;
  ownRef: React.RefObject<HTMLButtonElement | null>;
  menuRef: React.RefObject<HTMLDivElement | null>;
  setOpen: (open: boolean) => void;
}) {
  const coarse = useCoarsePointer();
  const reasonIdPrefix = useId();
  const [unfolded, setUnfolded] = useState<string | null>(null);
  const [position, setPosition] = useState<React.CSSProperties>(() =>
    at || !ownRef.current
      ? {}
      : pressPosition(ownRef.current, actions.length + lead.length),
  );
  /**
   * Put the menu where it fits, from MEASURED geometry.
   *
   * Vertical: below the trigger when its full height fits there, otherwise on
   * whichever side has more room. Either way the menu's height is capped to
   * that side's room and it scrolls inside, so its top edge can never leave
   * the viewport — a seven-row menu flipped above a trigger 150px down used
   * to run off the top.
   *
   * Horizontal: right edge on the trigger's right edge, which suits the dock
   * and a detail header. A row that starts at the left of a card or a phone
   * screen has less room there than the menu is wide; then it is anchored to
   * the trigger's left edge, and pulled back in if that overruns the right.
   *
   * Run before paint on open, and again on scroll and resize while open: the
   * menu is `position: fixed`, so without that it stays put while the row it
   * belongs to scrolls away underneath it. If the trigger has scrolled out of
   * the viewport altogether the menu closes: a menu pinned to an edge with
   * nothing visibly attached to it belongs to nothing.
   */
  const placeMenu = useCallback(() => {
    const menu = menuRef.current;
    const trigger = ownRef.current;
    if (!menu || !trigger) return;
    const anchor = trigger.getBoundingClientRect();
    if (matchTriggerWidth) menu.style.minWidth = `${anchor.width}px`;
    const box = menu.getBoundingClientRect();
    // jsdom lays nothing out; keep the press-time position rather than
    // "correcting" it from a 0x0 box.
    if (box.width === 0 && box.height === 0) return;
    if (
      anchor.bottom < 0 ||
      anchor.top > window.innerHeight ||
      anchor.right < 0 ||
      anchor.left > window.innerWidth
    ) {
      setOpen(false);
      return;
    }
    // `scrollHeight` is the content's height even while `max-height` clips it.
    const natural = menu.scrollHeight + (box.height - menu.clientHeight);
    const fold = getFoldGeometry();
    const styles = getComputedStyle(document.documentElement);
    const inset = (side: string) =>
      Number.parseFloat(styles.getPropertyValue(`--safe-${side}`)) || 0;
    let top = inset('top');
    let bottom = window.innerHeight - inset('bottom');
    if (fold?.posture === 'folded' && fold.axis === 'horizontal') {
      const { y, height } = fold.hinge;
      if (anchor.top + anchor.height / 2 < y + height / 2) bottom = y;
      else top = y + height;
    }
    const roomBelow = bottom - anchor.bottom - MENU_GAP_PX - VIEWPORT_GUTTER_PX;
    const roomAbove = anchor.top - top - MENU_GAP_PX - VIEWPORT_GUTTER_PX;
    const openUp = natural > roomBelow && roomAbove > roomBelow;
    const next: React.CSSProperties = openUp
      ? {
          bottom: `${window.innerHeight - anchor.top + MENU_GAP_PX}px`,
          maxHeight: `${Math.max(roomAbove, MENU_ROW_PX)}px`,
        }
      : {
          top: `${anchor.bottom + MENU_GAP_PX}px`,
          maxHeight: `${Math.max(roomBelow, MENU_ROW_PX)}px`,
        };
    if (matchTriggerWidth) next.minWidth = anchor.width;
    let start = inset('left') + VIEWPORT_GUTTER_PX;
    let end = window.innerWidth - inset('right') - VIEWPORT_GUTTER_PX;
    if (fold?.posture === 'folded' && fold.axis === 'vertical') {
      const { x, width } = fold.hinge;
      if (anchor.left + anchor.width / 2 < x + width / 2)
        end = Math.min(end, x - VIEWPORT_GUTTER_PX);
      else start = Math.max(start, x + width + VIEWPORT_GUTTER_PX);
    }
    if (
      start > VIEWPORT_GUTTER_PX ||
      end < window.innerWidth - VIEWPORT_GUTTER_PX ||
      box.width > end - start
    ) {
      next.minWidth = 0;
      next.maxWidth = Math.max(0, end - start);
    }
    if (anchor.right - box.width >= start && anchor.right <= end) {
      next.right = `${window.innerWidth - anchor.right}px`;
    } else {
      next.left = Math.max(start, Math.min(anchor.left, end - box.width));
    }
    setPosition((current) =>
      JSON.stringify(current) === JSON.stringify(next) ? current : next,
    );
  }, [matchTriggerWidth, menuRef, ownRef, setOpen]);

  /**
   * Rows come and go under an open menu (a card takes some, another chat
   * finishes). The menu is placed again rather than closed: closing took the
   * row away from a press already aimed at it. A menu lists a folded group's
   * rows, so they count.
   */
  const rowCount = actions.reduce(
    (count, row) => count + (row.folded?.length ?? 1),
    lead.length,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed row count invalidates the measured menu height.
  useLayoutEffect(() => {
    if (sheet || at) return;
    placeMenu();
    // One placement per frame however many scroll events arrive in it.
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        placeMenu();
      });
    };
    const onScroll = (event: Event) => {
      // The menu scrolling INSIDE itself (it is height-capped) moves nothing
      // it is anchored to.
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      schedule();
    };
    const unsubscribe = subscribeFoldGeometry(schedule);
    window.addEventListener('resize', schedule);
    // Capture: the scroller is usually an ancestor pane, not the window, and
    // scroll does not bubble.
    window.addEventListener('scroll', onScroll, true);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      unsubscribe();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [sheet, at, placeMenu, rowCount]);

  // Destructive rows last, behind a separator — see `OverflowAction.tone`.
  // A menu lists a folded group's rows under its name; only a sheet folds.
  const listed = sheet
    ? actions
    : actions.flatMap((action) =>
        action.folded
          ? action.folded.map((row, index) =>
              index === 0
                ? { ...row, heading: action.label, separatorBefore: true }
                : row,
            )
          : [action],
      );
  const ordered = [...lead, ...listed].sort(dangerLast);
  const hasGlyphColumn =
    reserveGlyphColumn ||
    actions.some(
      (action) => action.glyph || action.folded?.some((row) => row.glyph),
    );
  const drawRow = (action: OverflowAction, ruled: boolean): React.ReactNode => {
    // A group of one is a second press for nothing: the row stands for it.
    if (action.folded?.length === 1) return drawRow(action.folded[0]!, ruled);
    if (action.folded) {
      const expanded = unfolded === action.key;
      const rowsId = `${reasonIdPrefix}${action.key}-rows`;
      return (
        <Fragment key={action.key}>
          {ruled && <hr className="action-overflow__separator" />}
          <DisclosureToggle
            role="menuitem"
            className="menu-row action-overflow__group"
            expanded={expanded}
            controls={expanded ? rowsId : undefined}
            onToggle={(event) => {
              event.stopPropagation();
              setUnfolded(expanded ? null : action.key);
            }}
          >
            {action.label}
          </DisclosureToggle>
          {expanded && (
            // biome-ignore lint/a11y/useSemanticElements: a fieldset is a form group; these are a menu's rows.
            <div
              id={rowsId}
              role="group"
              aria-label={action.label}
              className="action-overflow__group-rows"
            >
              {action.folded.map((row) => drawRow(row, false))}
            </div>
          )}
        </Fragment>
      );
    }
    const explained = Boolean(action.disabled && action.disabledReason);
    const reasonId = `${reasonIdPrefix}${action.key}-reason`;
    const menuItemRole = action.exclusive
      ? 'menuitemradio'
      : 'menuitemcheckbox';
    const menuItemState =
      action.checked === undefined
        ? { role: 'menuitem' }
        : { role: menuItemRole, 'aria-checked': action.checked };
    const select = (run: () => void) => {
      if (explained) return;
      setOpen(false);
      run();
    };
    return (
      <Fragment key={action.key}>
        {ruled && <hr className="action-overflow__separator" />}
        {action.heading && (
          <div className="action-overflow__heading" role="presentation">
            {action.heading}
          </div>
        )}
        {action.choices ? (
          <fieldset
            className="menu-row action-overflow__choices"
            aria-label={action.label}
          >
            <span className="menu-row__glyph" aria-hidden="true">
              {action.glyph}
            </span>
            <span>{action.label}</span>
            <div className="action-overflow__choice-buttons">
              {action.choices.map((choice) => (
                <button
                  key={choice.key}
                  type="button"
                  role="menuitemradio"
                  aria-label={choice.label}
                  title={choice.label}
                  aria-checked={choice.checked}
                  onClick={(event) => {
                    event.stopPropagation();
                    select(choice.onSelect);
                  }}
                >
                  {choice.glyph}
                </button>
              ))}
            </div>
          </fieldset>
        ) : (
          <button
            type="button"
            className={`menu-row${action.tone === 'danger' ? ' action-overflow__row--danger' : ''}${explained ? ' action-overflow__row--explained' : ''}`}
            disabled={action.disabled && !explained}
            aria-disabled={explained || undefined}
            aria-label={explained ? action.label : undefined}
            aria-describedby={explained ? reasonId : undefined}
            {...menuItemState}
            aria-haspopup={action.haspopup}
            aria-expanded={
              action.expanded ?? (action.haspopup ? false : undefined)
            }
            aria-keyshortcuts={
              action.shortcut && !sheet
                ? (action.ariaKeyShortcuts ?? ariaShortcut(action.shortcut))
                : undefined
            }
            onClick={(event) => {
              event.stopPropagation();
              const trigger = ownRef.current;
              if (trigger) select(() => action.onSelect(trigger));
            }}
          >
            {hasGlyphColumn && (
              <span className="menu-row__glyph" aria-hidden="true">
                {action.glyph}
              </span>
            )}
            {explained ? (
              <span className="action-overflow__row-text">
                <span>{action.label}</span>
                <span id={reasonId} className="action-overflow__reason">
                  {action.disabledReason}
                </span>
              </span>
            ) : (
              action.label
            )}
            {action.hint && (
              <span className="action-overflow__hint" aria-hidden="true">
                {action.hint}
              </span>
            )}
            {action.shortcut && !coarse && !sheet && (
              <span className="action-overflow__shortcut" aria-hidden="true">
                <Keycap>{action.shortcut}</Keycap>
              </span>
            )}
            {showIndicators && action.checked !== undefined && (
              <span
                className={
                  action.toggle
                    ? 'action-overflow__switch'
                    : 'action-overflow__check'
                }
                data-checked={action.checked}
                aria-hidden="true"
              >
                {!action.toggle && action.checked && <CheckGlyph />}
              </span>
            )}
          </button>
        )}
      </Fragment>
    );
  };
  // Destructive rows sit behind a rule; so does a row that asks for one.
  const rows = ordered.map((action, index) =>
    drawRow(
      action,
      index > 0 &&
        Boolean(
          action.separatorBefore || dangerLast(action, ordered[index - 1]!) > 0,
        ),
    ),
  );

  return (
    <>
      {sheet ? (
        <ResponsiveDialogSurface
          layer="popover"
          ariaLabel={menuLabel}
          onClose={() => setOpen(false)}
          historyMode="entry"
          returnFocusTarget={ownRef.current}
          overlayClassName="composer-popover-overlay composer-popover-overlay--end"
          panelClassName={`composer-popover-panel action-overflow__sheet ${sheetClassName ?? ''}`.trim()}
        >
          <ResponsiveDialogHeader
            title={sheetTitle ?? menuLabel}
            closeLabel="Close actions menu"
            onClose={() => setOpen(false)}
          />
          <div
            className="action-overflow__sheet-rows"
            role="menu"
            aria-label={menuLabel}
          >
            {rows}
          </div>
        </ResponsiveDialogSurface>
      ) : null}
      <AnchoredMenu
        open={!sheet}
        anchorRef={ownRef}
        at={at}
        panelRef={menuRef}
        className="menu-surface dock-placement-menu chat-dock__more-menu"
        label={label}
        style={{ overflowY: 'auto', ...position }}
        backdropLabel={`Close ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
        backdropClassName="chat-dock__more-backdrop"
        onClose={() => setOpen(false)}
      >
        {rows}
      </AnchoredMenu>
    </>
  );
}
