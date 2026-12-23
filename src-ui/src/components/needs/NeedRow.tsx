import type { ReactNode } from 'react';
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
import type { Need, NeedKind } from './needs-model';
import { WorkEntry } from './WorkEntry';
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
}: {
  need: Need;
  now: number;
  facts?: WorkFacts;
  onOpen: (need: Need) => void;
  /** For a chat or a Task. */
  onSnooze?: (id: string, wakeAt: number) => void;
}) {
  const { target } = need;
  const text = (
    <>
      <span className="need-row__title">{need.title}</span>{' '}
      <span className="need-row__detail">
        {need.place}
        {need.by && <span className="need-row__by"> · {need.by}</span>}
        {need.what && ` · ${need.what}`}
      </span>
    </>
  );
  return (
    <li className="need-row">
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
      <Button
        size="sm"
        className="need-row__do"
        aria-label={`${need.action}: ${need.title}`}
        onClick={() => onOpen(need)}
      >
        {need.action}
      </Button>
    </li>
  );
}
