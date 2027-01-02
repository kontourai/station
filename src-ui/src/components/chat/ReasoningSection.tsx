import { memo, useEffect, useId, useRef, useState } from 'react';
import { scaledPx } from '../../lib/font-preferences';
import { countWords } from '../../utils/text-display';
import { ArrowDownGlyph, ArrowRightGlyph, BrainGlyph } from '../icons/Glyph';
import { reasoningHeadline } from './reasoning-headline';
import './ReasoningSection.css';

interface ReasoningSectionProps {
  content: string;
  fontSize: number;
  show: boolean;
  /**
   * The turn is thinking this step now: the row reads "Thinking" and the
   * step's headline sits under it, the same two lines a tool batch shows
   * while it runs, so the first call arriving changes words, not shape.
   */
  live?: boolean;
}

type DisclosureIntent = 'automatic' | 'user-open' | 'user-closed';
type ExplicitIntent = Exclude<DisclosureIntent, 'automatic'>;

/**
 * A message is rendered by TWO ReasoningSection instances over its life: the
 * streaming one inside StreamingMessage, and the settled transcript row after
 * the turn ends. The first unmounts at that handoff, so component state alone
 * loses the reader's choice at exactly the moment the feature exists to serve
 * — open the reasoning to follow along, and it snaps shut when the turn
 * completes. Explicit choices therefore live here, keyed by the reasoning
 * text's hash, which is the one identity both instances share (no message id
 * reaches both call sites). What this really holds, then, is "this exact
 * reasoning text -> reader preference", global for the page load rather than
 * scoped to a message or conversation: identical reasoning in two places
 * opens in both, which reads as consistent because it IS the same text.
 * Only explicit choices are stored, so the map holds what a reader touched;
 * the cap bounds a long session.
 *
 * Reasoning STREAMS, so its hash changes as it grows. A choice made mid-flow
 * is therefore re-registered under each new key (and the stale entry dropped,
 * or one flush per keystroke would blow the cap) — without that, a mid-stream
 * click would be stored under a key that no longer exists when the settled
 * row looks it up, which is exactly the phase a reader is most likely to
 * click in.
 */
const EXPLICIT_INTENTS = new Map<number, ExplicitIntent>();
const MAX_REMEMBERED_INTENTS = 200;

function intentKey(content: string): number {
  let hash = 5381;
  for (let index = 0; index < content.length; index += 1) {
    hash = ((hash << 5) + hash + content.charCodeAt(index)) | 0;
  }
  return hash;
}

function rememberIntent(key: number, intent: ExplicitIntent): void {
  // Re-setting an existing key does not grow the map, so evicting there would
  // discard an unrelated reader's choice for nothing.
  if (
    !EXPLICIT_INTENTS.has(key) &&
    EXPLICIT_INTENTS.size >= MAX_REMEMBERED_INTENTS
  ) {
    const oldest = EXPLICIT_INTENTS.keys().next();
    if (!oldest.done) EXPLICIT_INTENTS.delete(oldest.value);
  }
  EXPLICIT_INTENTS.set(key, intent);
}

/** Test seam: the store outlives components by design. */
export function __resetReasoningDisclosureIntents(): void {
  EXPLICIT_INTENTS.clear();
}

export const ReasoningSection = memo(function ReasoningSection({
  content,
  fontSize,
  show,
  live = false,
}: ReasoningSectionProps) {
  const detailsId = useId();
  const summaryId = `${detailsId}-summary`;
  const key = intentKey(content);
  // A step opens only when the reader opens it. Opening it on its own while
  // it streamed, then closing it when the answer arrived, made the row grow
  // by the whole step and collapse again under the reader. The choice holds
  // for the rest of this message's life, across the streaming -> settled
  // remount.
  const [intent, setIntent] = useState<DisclosureIntent>(
    () => EXPLICIT_INTENTS.get(key) ?? 'automatic',
  );
  const registeredKey = useRef<number | null>(null);
  useEffect(() => {
    if (intent === 'automatic') return;
    if (registeredKey.current !== null && registeredKey.current !== key) {
      EXPLICIT_INTENTS.delete(registeredKey.current);
    }
    // Also when only the choice changed: opened then closed, the step must
    // not reopen when the settled row looks it up.
    rememberIntent(key, intent);
    registeredKey.current = key;
  }, [key, intent]);

  if (!show) return null;

  const isOpen = intent === 'user-open';
  const wordCount = countWords(content);
  const words = `${wordCount.toLocaleString()} ${
    wordCount === 1 ? 'word' : 'words'
  }`;
  // A closed step says what it is about ("Checking the adapter's tool
  // names"), so a reader can skim the run and open only the step they care
  // about. While it is being thought, the row says so and the headline is
  // the line under it. Open, the body says it, so the row is just
  // "Reasoning".
  const headline = isOpen ? undefined : reasoningHeadline(content);
  const label = isOpen
    ? 'Reasoning'
    : live
      ? 'Thinking'
      : (headline ?? 'Reasoning');

  // Reasoning is activity, not answer: it renders as one more quiet line in
  // the reading column, at the same weight as a collapsed tool-call batch,
  // rather than as a bordered card competing with the answer text.
  return (
    <div className="reasoning-section" style={{ fontSize: scaledPx(fontSize) }}>
      <button
        type="button"
        id={summaryId}
        className="reasoning-section__summary"
        aria-expanded={isOpen}
        aria-controls={detailsId}
        // The glyph that marks this row as reasoning is decorative, so the
        // name says it.
        aria-label={
          headline && !live
            ? `Reasoning: ${headline} · ${words}`
            : `${label} · ${words}`
        }
        onClick={() => {
          // The effect above owns registration (including re-keying as the
          // reasoning grows); this only records the choice.
          setIntent(isOpen ? 'user-closed' : 'user-open');
        }}
      >
        <span className="tool-call__glyph" aria-hidden="true">
          <BrainGlyph />
        </span>
        <span className="reasoning-section__label">{label}</span>
        <span className="reasoning-section__meta">{` · ${words}`}</span>
        <span className="reasoning-section__chevron" aria-hidden="true">
          {isOpen ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
        </span>
      </button>
      <LiveThought
        text={live ? headline : undefined}
        className="reasoning-section__thought"
      />
      {isOpen && (
        <section
          id={detailsId}
          aria-labelledby={summaryId}
          className="reasoning-section__body"
        >
          {content}
        </section>
      )}
    </div>
  );
});

/**
 * What the agent is thinking now, as one indented line (two at most) under a
 * live reasoning row or tool batch. When the step stops being live it folds
 * by height with its last words still on screen, so the rows below glide up
 * rather than jump. Nothing renders for a row that was never live.
 */
export function LiveThought({
  text,
  className,
}: {
  text?: string;
  /** The line's anatomy, from the row it sits under. */
  className: string;
}) {
  const [shown, setShown] = useState(text);
  if (text && text !== shown) setShown(text);
  if (!shown) return null;
  const open = Boolean(text);
  return (
    <div
      className="live-thought"
      data-open={open ? 'true' : 'false'}
      aria-hidden={open ? undefined : true}
    >
      <div className="live-thought__inner">
        <div className={className}>
          <span className="tool-call__glyph" aria-hidden="true">
            <BrainGlyph />
          </span>
          <span className="live-thought__text" title={shown}>
            {shown}
          </span>
        </div>
      </div>
    </div>
  );
}
