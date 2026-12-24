import { useState } from 'react';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { relativeTime } from '../../utils/relativeTime';
import type { WorkFacts } from '../../views/home/work-facts';
import { Button } from '../Button';
import { LockGlyph, WarningGlyph } from '../icons/Glyph';
import { RowMenu, type RowMenuItem } from '../notifications/RowMenu';
import { LiveStatusGlyph } from '../status/LiveStatusGlyph';
import { ListRow } from './ListRow';
import type { Need } from './needs-model';
import { WorkEntry } from './WorkEntry';
import './needs.css';

/** The chat list's signs; the row's words say the same. */
export function NeedMark({
  kind,
  interrupted,
}: Pick<Need, 'kind' | 'interrupted'>) {
  return (
    <span
      className="need-row__mark"
      data-kind={interrupted ? 'interrupted' : kind}
      aria-hidden="true"
    >
      {interrupted ? (
        <WarningGlyph />
      ) : kind === 'blocked' ? (
        <LockGlyph />
      ) : (
        <LiveStatusGlyph kind={kind === 'failed' ? 'failed' : 'needs-you'} />
      )}
    </span>
  );
}

/**
 * One waiting thing: what it is, whose, since when, and the one button that
 * leads to where it is dealt with. It never decides anything itself.
 */
export function NeedRow({
  need,
  now,
  facts,
  onOpen,
  onSnooze,
  menuItems = [],
  expanded,
  selected,
  onSelect,
  member = false,
}: {
  need: Need;
  now: number;
  facts?: WorkFacts;
  onOpen: (need: Need) => void;
  /** For a chat or a Task. */
  onSnooze?: (id: string, wakeAt: number) => void;
  /** What else can be done with it from here, such as Mark done. */
  menuItems?: readonly RowMenuItem[];
  /** Set when the button unfolds what the row stands for. */
  expanded?: boolean;
  /** Whether this row's entry is the one shown beside the list. */
  selected?: boolean;
  /** Where a page shows entries beside the list: the words pick this one. */
  onSelect?: () => void;
  /** Unfolded from the row above it, which already carries their mark. */
  member?: boolean;
}) {
  const { target } = need;
  const [menuOpen, setMenuOpen] = useState(false);
  const gesture = useContextMenuGesture({
    // Work has the menu of the chat list on its own text (`WorkEntry`).
    enabled: menuItems.length > 0 && !('work' in target),
    onOpen: () => {
      setMenuOpen(true);
      return true;
    },
  });
  const text = (
    <>
      {need.count ? (
        <span className="need-row__title need-row__title--counted">
          <span>{need.title}</span>
          <span className="need-row__count"> · {need.count}</span>
        </span>
      ) : (
        <span className="need-row__title">{need.title}</span>
      )}{' '}
      <span className="need-row__detail">
        {need.place}
        {need.by && <span className="need-row__by"> · {need.by}</span>}
        {need.what && ` · ${need.what}`}
      </span>
    </>
  );
  return (
    <ListRow
      className="need-row"
      member={member}
      selected={selected}
      menuItems={menuItems}
      onSnoozeMenu={() => setMenuOpen(true)}
      gesture={gesture}
    >
      <NeedMark kind={need.kind} interrupted={need.interrupted} />
      {'work' in target ? (
        <WorkEntry
          item={target.work}
          facts={facts}
          now={now}
          className="need-row__text"
          onOpen={() => onOpen(need)}
          onSnooze={onSnooze && ((wakeAt) => onSnooze(target.work.id, wakeAt))}
        >
          {text}
        </WorkEntry>
      ) : (
        <button
          type="button"
          className="need-row__text"
          aria-current={selected || undefined}
          onClick={() => (onSelect ? onSelect() : onOpen(need))}
        >
          {text}
        </button>
      )}
      {need.at !== undefined && (
        <span className="need-row__time">{relativeTime(need.at, now)}</span>
      )}
      {menuItems.length > 0 && (
        <span className="need-row__menu">
          <RowMenu
            items={menuItems}
            label={`Actions for ${need.title}`}
            open={menuOpen}
            onOpenRequest={setMenuOpen}
          />
        </span>
      )}
      <Button
        size="sm"
        className="need-row__do"
        aria-expanded={expanded}
        aria-label={`${need.action}: ${need.title}`}
        onClick={() => onOpen(need)}
      >
        {need.action}
      </Button>
    </ListRow>
  );
}
