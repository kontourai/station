import type React from 'react';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import type { ContextMenuPoint } from '../hooks/useContextMenuGesture';
import {
  isTouchContextMenu,
  onInnerLink,
  wantsNativeContextMenu,
} from '../lib/native-context-menu';
import {
  getFoldGeometry,
  subscribeFoldGeometry,
} from '../platform/fold/foldStore';
import { AnchoredMenu } from './AnchoredMenu';
import { dangerLast } from './ContextMenu';
import { Count } from './Count';
import { useDialogHistoryHost } from './DialogHistoryHost';
import { DisclosureToggle } from './DisclosureToggle';
import { registerDialogHistory } from './dialog-history';
import { ArrowDownGlyph, CheckGlyph } from './icons/Glyph';
import { MenuLoad } from './MenuLoad';
import { warmMenus } from './menu-loader';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from './ResponsiveDialogSurface';
// The dismiss backdrop's button reset lives with the header's portalled menus,
// which is the same shape this one is: a full-viewport hit target that must not
// inherit the global button chrome.
import './header/HeaderMenu.css';
import './ActionOverflowMenu.css';
import { Keycap } from './Keycap';

/**
 * One row of an overflow menu.
 *
 * `onSelect` is handed the MENU'S TRIGGER, not the row: a row that opens an
 * anchored surface (the Background tasks sheet, the session inventory) needs an
 * element that survives the menu closing, and the trigger is the only one in
 * this subtree that does. It is also where `SessionInventoryHost` stamps its
 * `focusFullBasis` handle, so a second activation reaches the same host rather
 * than opening a second one.
 */
export interface OverflowAction {
  key: string;
  label: string;
  /** Present for a toggle row; absent for a one-shot command. */
  checked?: boolean;
  toggle?: boolean;
  hint?: string;
  /**
   * A named group of rows, with `label` as its name. A sheet folds the group
   * behind a disclosure, one open at a time, so its first screen stays short
   * (a group of one row is drawn as that row); a menu has no second level and
   * lists the rows under the name as a heading.
   * The group's own `onSelect` is never called.
   */
  folded?: readonly OverflowAction[];
  choices?: readonly {
    key: string;
    label: string;
    glyph: React.ReactNode;
    checked: boolean;
    onSelect: () => void;
  }[];
  /**
   * A checked row that is one of a set, where choosing it unchooses the
   * others (a merge method): `menuitemradio` rather than `menuitemcheckbox`.
   * Only read when `checked` is given.
   */
  exclusive?: boolean;
  /** Draw a separator above this row: the commands after a set of choices. */
  separatorBefore?: boolean;
  /** Name the run of rows that starts here, in a heading above this row. */
  heading?: string;
  /** For a row that opens a surface of its own. */
  haspopup?: 'dialog';
  /**
   * For a row that shows or hides something that stays on the page — a
   * surface (`haspopup`) or a disclosed section ("Share devices…"). Emitted
   * as `aria-expanded` whenever it is given, with or without `haspopup`.
   */
  expanded?: boolean;
  /** Drawn in the row's 16px glyph slot. */
  glyph?: React.ReactNode;
  /**
   * A row whose command cannot be carried out yet — the session inventory
   * before its lazily loaded host has registered. Refusing is the point: a row
   * that looks pressable and does nothing is worse than one that says it is not
   * ready. `disabled` (not `aria-disabled`) so roving focus skips it too, since
   * `useMenuFocus`'s focusable query excludes a disabled button.
   */
  disabled?: boolean;
  /**
   * Why a disabled row cannot be used, shown under its label. A greyed-out row
   * with no explanation sends the reader looking for a cause the menu already
   * knows. It is the row's DESCRIPTION (`aria-describedby`), not part of its
   * accessible name: callers and tests address a row by its label.
   *
   * A row with a reason is `aria-disabled`, NOT `disabled`: it stays in the
   * arrow-key order so a keyboard or screen-reader user can land on it and
   * hear why, and it refuses activation. A disabled row with NO reason has
   * nothing to say, so it keeps the native attribute and roving focus skips
   * it — the dock's rows rely on that.
   */
  disabledReason?: string;
  /**
   * A destructive command. Painted in the danger colour and moved to the END
   * of the menu behind a separator, wherever the caller listed it: folding
   * Remove into a menu must not make it read like Export, and must not put it
   * under the pointer of someone aiming at the row above.
   */
  tone?: 'danger';
  /**
   * The keyboard shortcut that runs this command elsewhere, e.g. "⌘G".
   * Announced as `aria-keyshortcuts` on the row, and shown at the row's end
   * on a fine pointer only: a keyboard hint on a touch screen is noise.
   */
  shortcut?: string;
  ariaKeyShortcuts?: string;
  onSelect: (trigger: HTMLElement) => void;
}

/**
 * Opens the menu from outside its trigger: the right-click or hold on the row
 * the `⋯` belongs to (`useContextMenuGesture`), so that gesture shows the rows
 * the `⋯` does. `lead` goes above them: what the row itself does, which the `⋯`
 * leaves out because the row shows it. `open` returns false when there is no
 * menu to open (no rows, or one row rendered as its own button), so the caller
 * can leave the gesture to the platform instead of running a command nobody
 * chose.
 *
 * With `at` the menu opens at that point, else at the `⋯`. Either way focus
 * goes back to the `⋯` on close.
 */
export interface OverflowMenuHandle {
  open: (
    at?: ContextMenuPoint | null,
    lead?: readonly OverflowAction[] | { path: string },
  ) => boolean;
}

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

/**
 * A `⋯` trigger and the menu of commands folded behind it.
 *
 * Born as the dock header's More menu (#1536 section F): that bar carried
 * thirteen controls in 40px and the conversation title got about one
 * character, so the commands that were not the dock's primary verbs moved
 * here. #3045 made it the one overflow for every action row — see
 * `ActionRow`, which is how a row outside the dock should reach it.
 *
 * Fixed-positioned in a portal rather than absolutely positioned beside its
 * trigger: the trigger sits at the top of a bottom dock, the top of a side
 * dock, in a 40px collapsed bar, in a detail header and in a list row, so
 * neither "always above" nor "always below" is on screen in every one of them,
 * and several of those ancestors clip. The trigger's own rect decides.
 */
export function ActionOverflowMenu({
  actions,
  triggerRef,
  handleRef,
  badgeCount = 0,
  badgeLabel,
  status,
  label,
  menuLabel = label,
  inlineSingle = false,
  disabled = false,
  triggerClassName,
  triggerText,
  triggerGlyph,
  triggerVariant = 'secondary',
  triggerProps,
  matchTriggerWidth = false,
  closeOnBack = false,
  reserveGlyphColumn = false,
  closeWhen,
  onOpenChange,
  presentation = 'menu',
  showIndicators = false,
  sheetTitle,
  sheetClassName,
}: {
  actions: readonly OverflowAction[];
  /**
   * The caller's anchor for a surface a row opens — `ChatDock`'s
   * `backgroundTasksTriggerRef`. Adopted rather than owned so the sheet keeps
   * anchoring to the control that opened it.
   */
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  /** Opens the menu from the row it belongs to; see `OverflowMenuHandle`. */
  handleRef?: React.Ref<OverflowMenuHandle>;
  /**
   * Live work behind a folded row, surfaced on the trigger. Folding Background
   * tasks into this menu took its running-count badge off the bar with it, and
   * a count that only exists inside a closed menu is not a signal: nothing on
   * screen said work was running. Zero renders nothing rather than an empty
   * "0".
   */
  badgeCount?: number;
  /** What the count means, for the trigger's accessible name. */
  badgeLabel?: string;
  /**
   * Live state behind the menu's rows that has no count of its own on the
   * trigger ("2 chats working"). Joined to the trigger's name after the
   * badge's; the trigger paints it as a dot (`.action-overflow__status-dot`).
   */
  status?: string;
  /**
   * The trigger's and the menu's accessible name. REQUIRED: the trigger shows
   * only `⋯`, so this is the only name it has, and two of these on one page
   * ("More skill actions", "More actions for Studio Mac") must be told apart.
   */
  label: string;
  menuLabel?: string;
  /**
   * Render a menu of ONE command as that command's own labelled button — the
   * dock header's behaviour, where a list of one is a second click for
   * nothing. Off by default: beside an `ActionRow`'s two labelled actions an
   * inlined third is exactly the row #3045 removes.
   */
  inlineSingle?: boolean;
  /** The command group is unavailable for the current selection. */
  disabled?: boolean;
  /** The `⋯` trigger's class. The dock passes its own 28px bar control. */
  triggerClassName?: string;
  /**
   * A visible word beside the `⋯`, for a trigger that stands ALONE. A bare
   * glyph with nothing next to it does not say there is anything behind it.
   * `ActionRow` passes the first word of `label` when it has no labelled
   * action of its own, so the accessible name (`label`) always begins with
   * what is shown (WCAG 2.5.3). A direct caller must keep that true: the word
   * has to appear in `label`.
   */
  triggerText?: React.ReactNode;
  triggerGlyph?: React.ReactNode;
  triggerVariant?: 'primary' | 'secondary';
  /** A form field's label target, and keys a choice opens on. */
  triggerProps?: Pick<
    React.ComponentPropsWithoutRef<'button'>,
    'id' | 'onKeyDown' | 'aria-describedby'
  > & { 'data-testid'?: string };
  /** Open at least as wide as the trigger, as a form field's list does. */
  matchTriggerWidth?: boolean;
  /** Back closes the open menu, not the page: a form keeps what it holds. */
  closeOnBack?: boolean;
  /**
   * Keep the 16px glyph slot on every row even when no row has a glyph. The
   * dock passes this: its menu sits beside the header's menus, and the slot
   * is what puts their labels on one x (#1552 D4). Elsewhere an always-empty
   * slot is just an unexplained left indent, so the default reserves it only
   * when some row has a glyph.
   */
  reserveGlyphColumn?: boolean;
  /**
   * A value whose change closes an open menu, keeping the trigger mounted.
   * The approval queue passes its requests: a card arriving or leaving must
   * not leave a fixed-position list over another card. Focus inside the menu
   * returns to this trigger. Left out, nothing closes the menu this way.
   */
  closeWhen?: string;
  /**
   * Told when the menu opens and when it closes (or unmounts open), so a host
   * with its own Escape or outside-press handling can leave those to the open
   * menu: two capture-phase listeners on `document` both run, whatever
   * `stopPropagation` says.
   */
  onOpenChange?: (open: boolean) => void;
  presentation?: 'menu' | 'sheet';
  showIndicators?: boolean;
  sheetTitle?: string;
  sheetClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  // With no menu left to show, close it, so rows coming back do not reopen it.
  if (
    open &&
    (disabled || !actions.length || (inlineSingle && actions.length === 1))
  )
    setOpen(false);
  // The one folded group a sheet shows open. A sheet opens with every group
  // folded, so it never opens longer than its first screen.
  const [unfolded, setUnfolded] = useState<string | null>(null);
  if (!open && unfolded !== null) setUnfolded(null);
  const openRef = useRef(open);
  openRef.current = open;
  const coarse = useCoarsePointer();
  // `at` comes from the handle; a press on the ⋯ has none.
  const [{ at, ...position }, setPosition] = useState<
    React.CSSProperties & { at?: ContextMenuPoint }
  >({});
  // What the row itself does, above the `⋯` rows; none when the `⋯` opened it.
  const [lead, setLead] = useState<
    readonly OverflowAction[] | { buttons: Element } | { path: string }
  >([]);
  const ready = 'length' in lead;
  const reasonIdPrefix = useId();
  const ownRef = useRef<HTMLButtonElement | null>(null);
  const sheet = presentation === 'sheet';
  const menuRef = useRef<HTMLDivElement>(null);

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => {
    if (!open) return;
    onOpenChangeRef.current?.(true);
    return () => onOpenChangeRef.current?.(false);
  }, [open]);
  const historyId = useId();
  const historyHost = useDialogHistoryHost();
  // A sheet registers itself, through its ResponsiveDialogSurface.
  const ownsBack = open && closeOnBack && !sheet;
  useEffect(() => {
    if (!ownsBack) return;
    return registerDialogHistory(historyId, () => setOpen(false), historyHost);
  }, [ownsBack, historyId, historyHost]);
  const closeWhenRef = useRef(closeWhen);
  const refocusTrigger = useRef(false);
  useEffect(() => {
    if (closeWhenRef.current === closeWhen) return;
    closeWhenRef.current = closeWhen;
    if (!openRef.current) return;
    refocusTrigger.current = Boolean(
      menuRef.current?.contains(document.activeElement),
    );
    setOpen(false);
  }, [closeWhen]);
  // After the close has committed, so the menu's own focus return has run.
  useEffect(() => {
    if (open || !refocusTrigger.current) return;
    refocusTrigger.current = false;
    ownRef.current?.focus();
  }, [open]);

  const setTrigger = useCallback(
    (node: HTMLButtonElement | null) => {
      ownRef.current = node;
      if (triggerRef) triggerRef.current = node;
    },
    [triggerRef],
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
  }, [matchTriggerWidth]);

  /**
   * Rows come and go under an open menu (a card takes some, another chat
   * finishes). The menu is placed again rather than closed: closing took the
   * row away from a press already aimed at it. A menu lists a folded group's
   * rows, so they count.
   */
  const rowCount = actions.reduce(
    (count, row) => count + (row.folded?.length ?? 1),
    ready ? lead.length : 0,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed row count invalidates the measured menu height.
  useLayoutEffect(() => {
    if (!open || !ready || sheet || at) return;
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
  }, [open, ready, sheet, at, placeMenu, rowCount]);

  // The same two branches the render below takes without a menu.
  const hasMenu =
    !disabled && actions.length > 0 && !(inlineSingle && actions.length === 1);
  const openMenu = useCallback(
    (at?: ContextMenuPoint | null, first: typeof lead = []) => {
      const trigger = ownRef.current;
      if (!hasMenu || !trigger) return false;
      // An open, not a toggle: one hold can ask twice (the platform's own
      // long-press `contextmenu` after the hold timer), and focusing the
      // trigger again would take focus out of the open menu and close it.
      if (openRef.current) return true;
      // Focus first, so `useMenuFocus` returns focus to the `⋯` on close.
      trigger.focus();
      setLead(first);
      setPosition(
        at
          ? { at }
          : pressPosition(
              trigger,
              actions.length + ('length' in first ? first.length : 0),
            ),
      );
      setOpen(true);
      return true;
    },
    [actions.length, hasMenu],
  );
  useImperativeHandle(handleRef, () => ({ open: openMenu }), [openMenu]);

  // A row or card marked `data-row-menu` opens this menu on a right-click and
  // the menu key, under the buttons drawn beside the `⋯`. Mouse and keyboard
  // only: a row that also answers a hold wires `useContextMenuGesture` to
  // `handleRef` instead. On the row itself, because most of these rows are drawn
  // in a list's own loop, with no hook of theirs.
  useEffect(() => {
    const row = hasMenu
      ? ownRef.current?.closest<HTMLElement>('[data-row-menu]')
      : null;
    if (!row) return;
    const onContextMenu = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        isTouchContextMenu(event) ||
        wantsNativeContextMenu(event) ||
        onInnerLink(event.target, row)
      )
        return;
      const { clientX: x, clientY: y } = event;
      const buttons = ownRef.current?.closest('[data-row-buttons]');
      if (
        !openMenu(
          x === 0 && y === 0 ? null : { x, y },
          buttons ? { buttons } : [],
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
    };
    row.addEventListener('contextmenu', onContextMenu);
    row.addEventListener('mousemove', warmMenus, { once: true });
    return () => {
      row.removeEventListener('contextmenu', onContextMenu);
      row.removeEventListener('mousemove', warmMenus);
    };
  }, [hasMenu, openMenu]);

  if (actions.length === 0) return null;

  /**
   * A menu holding ONE command is a second click for nothing: press ⋯, read a
   * list of one, press again. Derived from the row count rather than from a
   * guess about which state produces it — a collapsed dock with no chat open is
   * the live case (Chat settings is the only row that does not need a pane), but
   * any future single-row arrangement gets the same treatment.
   *
   * The row's own label, not a glyph: this control appears only when the row
   * that names it is the only thing folded, and an unlabelled icon is what
   * #1536 F set out to remove.
   */
  if (inlineSingle && actions.length === 1) {
    const only = actions[0]!;
    const inlineDetail = [badgeCount > 0 ? badgeLabel : undefined, status]
      .filter(Boolean)
      .join(', ');
    const inlineName = inlineDetail
      ? `${only.label} — ${inlineDetail}`
      : undefined;
    return (
      <button
        ref={setTrigger}
        type="button"
        className="chat-dock__more-inline"
        disabled={disabled || only.disabled}
        // Everything the row would have carried in the menu carries here: a row
        // that opens a surface of its own still says so, a toggle still reports
        // its state, and live work behind it is still visible. Folding a command
        // into one control must not drop what the control promised.
        {...(only.haspopup
          ? {
              'aria-haspopup': only.haspopup,
              'aria-expanded': Boolean(only.expanded),
            }
          : {})}
        {...(only.checked === undefined
          ? {}
          : { 'aria-pressed': only.checked })}
        {...(inlineName ? { 'aria-label': inlineName } : {})}
        title={inlineName ?? only.label}
        onClick={(event) => {
          event.stopPropagation();
          const trigger = event.currentTarget;
          only.onSelect(trigger);
        }}
      >
        {only.label}
        {badgeCount > 0 && (
          <Count
            value={badgeCount}
            className="chat-dock__more-badge"
            aria-hidden
          />
        )}
      </button>
    );
  }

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
  const ordered = [...(ready ? lead : []), ...listed].sort(dangerLast);
  const hasGlyphColumn =
    reserveGlyphColumn ||
    actions.some(
      (action) => action.glyph || action.folded?.some((row) => row.glyph),
    );
  const triggerDetail = [badgeCount > 0 ? badgeLabel : undefined, status]
    .filter(Boolean)
    .join(', ');
  const triggerName = triggerDetail ? `${label} — ${triggerDetail}` : label;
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
      <button
        {...triggerProps}
        ref={setTrigger}
        type="button"
        className={`${triggerClassName ?? (triggerText && triggerVariant === 'primary' ? '' : 'action-overflow__trigger')} ${triggerText ? `button button--${triggerVariant} button--small action-overflow__trigger--labelled action-overflow__trigger--${triggerVariant}` : ''}${open ? ' is-active' : ''}`}
        // The count is part of the NAME, not only a painted badge: the badge is
        // `aria-hidden` (it is a glyph for the same fact), so without this a
        // screen reader would hear no difference between an idle dock and one
        // with three background tasks running.
        disabled={disabled}
        aria-label={triggerName}
        title={triggerName}
        aria-haspopup={sheet ? 'dialog' : 'menu'}
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setLead([]);
          setPosition(pressPosition(event.currentTarget, listed.length));
          setOpen((wasOpen) => !wasOpen);
        }}
      >
        {triggerText}
        <span aria-hidden="true">
          {triggerGlyph ??
            (triggerVariant === 'primary' ? <ArrowDownGlyph /> : '⋯')}
        </span>
        {badgeCount > 0 ? (
          <Count
            value={badgeCount}
            className="chat-dock__more-badge"
            aria-hidden
          />
        ) : status ? (
          <span className="action-overflow__status-dot" aria-hidden="true" />
        ) : null}
      </button>
      {open && !ready && ownRef.current && (
        <MenuLoad
          at={at}
          origin={ownRef.current}
          source={lead}
          onReady={setLead}
          onClose={() => setOpen(false)}
        />
      )}
      {open && sheet && ready ? (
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
        open={open && !sheet && ready}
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
