import { type ReactNode, useState } from 'react';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { relativeTime } from '../../utils/relativeTime';
import type { WorkFacts } from '../../views/home/work-facts';
import {
  type AnchoredMenuAction,
  AnchoredMenuActions,
} from '../AnchoredMenuActions';
import { Button } from '../Button';
import { EngineSignInButton } from '../engine-sign-in/EngineSignInButton';
import { QuestionGlyph, ShieldGlyph, WarningGlyph } from '../icons/Glyph';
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

/** A line that wraps ends with the dot; the next one never starts with it. */
const DOT = '\u00a0· ';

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
  menuItems?: readonly AnchoredMenuAction[];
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
  // "Answer" on the button already says that it needs one.
  const what =
    need.what && (need.several || need.kind !== 'answer') && need.what;
  // "Station restarted" and "before you answered": where a single line is all
  // there is, the first half says enough, and is not cut.
  const [happened, then] =
    need.interrupted && what ? what.split(/(?= (?:before|while) )/) : [what];
  // The time stands in a narrow row, who it is by in a wide one: never both.
  // Without a place either is the first word, and parts itself from the reason.
  const aside = (words: string) =>
    need.place ? `${DOT}${words}` : what ? `${words}${DOT}` : words;
  const draft = 'work' in target && <WorkDraft item={target.work} />;
  const from = [need.place, need.by].filter((name) => name);
  const text = (
    <>
      <span className="need-row__title">{need.title}</span>{' '}
      {(need.place || need.what || 'work' in target) && (
        <span
          className="need-row__detail"
          data-sentence={need.interrupted && need.what ? '' : undefined}
        >
          {need.interrupted && what ? (
            <>
              <span className="need-row__from">
                {from.join(DOT)}
                {draft}
              </span>
              <span className="need-row__what">
                {from.length > 0 && (
                  <span className="need-row__dot">{DOT}</span>
                )}
                {happened}
                {then && <span className="need-row__then">{then}</span>}
              </span>
            </>
          ) : (
            <>
              {need.place && <span>{need.place}</span>}
              {since && <span className="need-row__since">{aside(since)}</span>}
              {draft}
              {need.by && (
                <span className="need-row__by">{aside(need.by)}</span>
              )}
              {what && need.place && DOT}
              {what}
            </>
          )}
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
          <AnchoredMenuActions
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
