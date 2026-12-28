import { type ReactNode, useState } from 'react';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { relativeTime } from '../../utils/relativeTime';
import type { WorkFacts } from '../../views/home/work-facts';
import { Button } from '../Button';
import { EngineSignInButton } from '../engine-sign-in/EngineSignInButton';
import { QuestionGlyph, ShieldGlyph, WarningGlyph } from '../icons/Glyph';
import { RowMenu, type RowMenuItem } from '../notifications/RowMenu';
import { LiveStatusGlyph } from '../status/LiveStatusGlyph';
import { ListRow } from './ListRow';
import type { Need, NeedKind } from './needs-model';
import { WorkDraft } from './WorkDraft';
import { WorkEntry } from './WorkEntry';
import './row-words.css';
import './needs.css';

const GLYPHS: Record<NeedKind, () => ReactNode> = {
  'sign-in': () => <WarningGlyph />,
  approval: () => <ShieldGlyph />,
  answer: () => <QuestionGlyph />,
  waiting: () => <QuestionGlyph />,
  // The chat list's sign for it.
  failed: () => <LiveStatusGlyph kind="failed" />,
};

/** The mark of what a waiting thing asks for; its words say the same. */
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
      {interrupted ? <WarningGlyph /> : GLYPHS[kind]()}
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
  onSnooze?: (need: Need, wakeAt: number) => void;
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
  const since = need.at !== undefined && relativeTime(need.at, now);
  const text = (
    <>
      <span className="need-row__title">{need.title}</span>{' '}
      {(need.place || 'work' in target) && (
        <span className="need-row__detail">
          {need.place}
          {since && <span className="need-row__since"> · {since}</span>}
          {'work' in target && <WorkDraft item={target.work} />}
          {need.by && <span className="need-row__by"> · {need.by}</span>}
          {/* "Answer" on the button already says that it needs one. */}
          {need.what &&
            (need.several || need.kind !== 'answer') &&
            ` · ${need.what}`}
        </span>
      )}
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
          onSnooze={onSnooze && ((wakeAt) => onSnooze(need, wakeAt))}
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
      {since && <span className="need-row__time">{since}</span>}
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
      {need.engine ? (
        <EngineSignInButton
          engineId={need.engine.id}
          engineName={need.engine.name}
          size="sm"
          className="need-row__do"
        />
      ) : (
        <Button
          size="sm"
          className="need-row__do"
          aria-expanded={expanded}
          aria-label={`${need.action}: ${need.title}`}
          onClick={() => onOpen(need)}
        >
          {need.action}
        </Button>
      )}
    </ListRow>
  );
}
