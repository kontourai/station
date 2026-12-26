import { type ReactNode, useState } from 'react';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { relativeTime } from '../../utils/relativeTime';
import type { WorkFacts } from '../../views/home/work-facts';
import { Button } from '../Button';
import {
  LockGlyph,
  QuestionGlyph,
  ShieldGlyph,
  TargetGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { RowMenu, type RowMenuItem } from '../notifications/RowMenu';
import type { Need, NeedKind } from './needs-model';
import { WorkDraft } from './WorkDraft';
import { WorkEntry } from './WorkEntry';
import './row-words.css';
import './needs.css';

const GLYPHS: Record<NeedKind, () => ReactNode> = {
  approval: () => <ShieldGlyph />,
  answer: () => <QuestionGlyph />,
  waiting: () => <QuestionGlyph />,
  failed: () => <WarningGlyph />,
  blocked: () => <LockGlyph />,
  review: () => <TargetGlyph />,
};

/** The mark of what a waiting thing asks for; its words say the same. */
export function NeedMark({ kind }: { kind: NeedKind }) {
  return (
    <span className="need-row__mark" data-kind={kind} aria-hidden="true">
      {GLYPHS[kind]()}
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
        {'work' in target && <WorkDraft item={target.work} />}
        {need.by && <span className="need-row__by"> · {need.by}</span>}
        {need.what && ` · ${need.what}`}
      </span>
    </>
  );
  return (
    <li className="need-row" data-member={member || undefined} {...gesture}>
      <NeedMark kind={need.kind} />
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
          onClick={() => onOpen(need)}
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
    </li>
  );
}
