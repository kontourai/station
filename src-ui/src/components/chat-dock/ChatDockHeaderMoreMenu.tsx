import type React from 'react';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';

/**
 * The More menu's groups, in the order they render. The chat's commands and
 * panels, its clipboard rows and facts about where it came from all sit under
 * the "This chat" heading; "Dock" is the region's own commands; Chat settings
 * stands last. A heading opens each section and a separator sets it off.
 */
export const DOCK_MORE_GROUPS = [
  'switch',
  'chat',
  'copy',
  'about',
  'dock',
  'settings',
] as const;
export type DockMoreGroup = (typeof DOCK_MORE_GROUPS)[number];

type DockMoreSection = 'switch' | 'chat' | 'dock' | 'settings';
const SECTION_OF: Record<DockMoreGroup, DockMoreSection> = {
  switch: 'switch',
  chat: 'chat',
  copy: 'chat',
  about: 'chat',
  dock: 'dock',
  settings: 'settings',
};
const SECTION_HEADINGS: Record<DockMoreSection, string | undefined> = {
  switch: undefined,
  chat: 'This chat',
  dock: 'Dock',
  settings: undefined,
};

/**
 * One row of the dock header's More menu; an ungrouped row is a "chat" row.
 * `surface` marks a row only one surface offers (see `chatHeaderActions.ts`).
 */
export type DockMoreAction = OverflowAction & {
  group?: DockMoreGroup;
  surface?: 'desktop' | 'phone';
  /** A muted word after the label (the phone sheet's project names). */
  hint?: string;
  /** The name to announce when the label plus its hint is not it. */
  ariaLabel?: string;
};

/**
 * Orders rows by group (stable within one), opens each section with its
 * heading and draws one separator at each section boundary, so no caller has
 * to know which group precedes its own.
 */
export function groupDockMoreActions(
  actions: readonly DockMoreAction[],
  legacy = false,
): DockMoreAction[] {
  const groupOf = (action: DockMoreAction): DockMoreGroup =>
    action.group ?? 'chat';
  const rows = actions
    .map((action, index) => ({ action, index }))
    .sort(
      (a, b) =>
        DOCK_MORE_GROUPS.indexOf(groupOf(a.action)) -
          DOCK_MORE_GROUPS.indexOf(groupOf(b.action)) || a.index - b.index,
    )
    .map(({ action }) => action);
  return rows.map((action, index) => {
    const section = SECTION_OF[groupOf(action)];
    const previous = rows[index - 1];
    const startsSection =
      previous === undefined || SECTION_OF[groupOf(previous)] !== section;
    const heading =
      startsSection && !legacy ? SECTION_HEADINGS[section] : undefined;
    const { surface: _surface, ...row } = action;
    return {
      ...row,
      ...(heading ? { heading } : {}),
      separatorBefore:
        previous !== undefined &&
        (legacy ? groupOf(previous) !== groupOf(action) : startsSection),
    };
  });
}

/**
 * The dock header's folded secondary commands (#1536 section F).
 *
 * The menu itself is the shared `ActionOverflowMenu`; what is the dock's own
 * is kept here: its name, its 28px bar trigger, rendering a single folded
 * command inline rather than behind a list of one, and the glyph slot that
 * lines its labels up with the header menus beside it.
 */
export function ChatDockHeaderMoreMenu(props: {
  actions: readonly DockMoreAction[];
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  badgeCount?: number;
  badgeLabel?: string;
  /** Live state behind the rows with no count on the trigger; see `ActionOverflowMenu`. */
  status?: string;
}) {
  return (
    <ActionOverflowMenu
      {...props}
      label="More dock actions"
      inlineSingle={props.actions[0]?.group !== 'switch'}
      reserveGlyphColumn
      triggerClassName="chat-dock__more-btn"
    />
  );
}
