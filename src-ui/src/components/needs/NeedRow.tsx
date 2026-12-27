import { type ReactNode, useState } from 'react';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { relativeTime } from '../../utils/relativeTime';
import type { WorkFacts } from '../../views/home/work-facts';
import { Button } from '../Button';
import { EngineSignInButton } from '../engine-sign-in/EngineSignInButton';
import { QuestionGlyph, ShieldGlyph, WarningGlyph } from '../icons/Glyph';
import { RowMenu, type RowMenuItem } from '../notifications/RowMenu';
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
  failed: () => <WarningGlyph />,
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
}: {
  need: Need;
  now: number;
  facts?: WorkFacts;
  onOpen: (need: Need) => void;
  onSnooze?: (need: Need, wakeAt: number) => void;
  /** What else can be done with it from here, such as Mark done. */
  menuItems?: readonly RowMenuItem[];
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
      <span className="need-row__detail">
        {need.place}
        {since && <span className="need-row__since"> · {since}</span>}
        {'work' in target && <WorkDraft item={target.work} />}
        {need.by && <span className="need-row__by"> · {need.by}</span>}
        {/* "Answer" on the button already says that it needs one. */}
        {need.what && need.kind !== 'answer' && ` · ${need.what}`}
      </span>
    </>
  );
  return (
    <li className="need-row" {...gesture}>
      <NeedMark kind={need.kind} />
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
          onClick={() => onOpen(need)}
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
          aria-label={`${need.action}: ${need.title}`}
          onClick={() => onOpen(need)}
        >
          {need.action}
        </Button>
      )}
    </li>
  );
}
