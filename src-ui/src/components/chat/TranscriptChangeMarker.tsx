import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  type TurnProvenanceEngine,
  turnProvenanceEngineLabel,
} from '@kontourai/station-contracts/turn-provenance';
import { type ReactNode, useId, useState } from 'react';
import { useModelName } from '../../contexts/ModelNameContext';
import { DisclosureToggle } from '../DisclosureToggle';
import { glyph } from '../icons/Glyph';
import { StationMarkGlyph } from '../icons/StationMarkGlyph';
import type { TranscriptModelChange } from './transcriptChangeMarkers';
import './TranscriptChangeMarker.css';

/** The eraser on the fresh-context pill (chat-24). */
export const FreshContextGlyph = /* @__PURE__ */ glyph(
  'M6.5 13.5h7M2.9 9.6l5.7-6.2a1.4 1.4 0 0 1 2 0l2.1 2.1a1.4 1.4 0 0 1 0 2L7.6 13.5H5.2L2.9 11.2a1.1 1.1 0 0 1 0-1.6ZM5.4 6.9l3.9 3.9',
);

/**
 * The engine a sentence names. Station's own engine is "Station's engine"
 * (glossary): a bare "Station" would read as the product itself.
 */
export function engineSentenceName(engine: TurnProvenanceEngine): string {
  return !engine.displayName &&
    engineDisplayLabel(engine.provider) === 'Station'
    ? 'Station’s engine'
    : turnProvenanceEngineLabel(engine);
}

/**
 * What a marker row is about. The first three are chat-24's changes between
 * two stretches of a chat. The rest are Station's own lines: `event` for a
 * fact with nothing to do (compacted, rewound), `interrupted` and `continued`
 * for work a restart or an engine exit cut off and picked up, and `note` for
 * a message Station sent into the chat itself (a check-back, a continuation).
 */
export type TranscriptMarkerKind =
  | 'model'
  | 'context'
  | 'engine'
  | 'event'
  | 'interrupted'
  | 'continued'
  | 'note';

/**
 * The one row the transcript draws for anything that is not a message: a
 * thin rule with a centred pill that names what happened, an optional line
 * under it, and an optional folded detail. It is text in reading order, not a
 * control: the rules are decoration. Rows that need the person (an error with
 * its recovery, a request) are not markers and keep their own owners.
 */
export function TranscriptChangeMarker({
  kind,
  pill,
  note,
  children,
  anchorKey,
  className,
}: {
  kind: TranscriptMarkerKind;
  pill: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
  /** The scroll anchor of a row drawn without a transcript wrapper. */
  anchorKey?: string;
  className?: string;
}) {
  // Its own item in reading order, outside any message, read once.
  return (
    <div
      className={`transcript-change transcript-change--${kind}${className ? ` ${className}` : ''}`}
      data-chat-message-key={anchorKey}
    >
      <div className="transcript-change__line">
        <span className="transcript-change__rule" aria-hidden="true" />
        <span className="transcript-change__pill">{pill}</span>
        <span className="transcript-change__rule" aria-hidden="true" />
      </div>
      {note ? <p className="transcript-change__note">{note}</p> : null}
      {children}
    </div>
  );
}

/** A pill Station itself wrote: its mark, then the words. */
export function StationPill({ children }: { children: ReactNode }) {
  return (
    <>
      <StationMarkGlyph className="transcript-change__station-mark" />
      {children}
    </>
  );
}

/**
 * The folded detail of a marker: one short line that says what is behind it,
 * on the shared disclosure control, and the detail under it once opened.
 * `prose` draws the detail as a quiet panel (text Station sent).
 */
export function MarkerDisclosure({
  summary,
  prose = false,
  children,
}: {
  summary: ReactNode;
  prose?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const region = useId();
  return (
    <div className="transcript-change__disclosure">
      <DisclosureToggle
        expanded={open}
        onToggle={() => setOpen((value) => !value)}
        controls={open ? region : undefined}
        className="transcript-change__toggle"
      >
        {summary}
      </DisclosureToggle>
      {open ? (
        <div
          id={region}
          className={
            prose
              ? 'transcript-change__detail transcript-change__detail--prose'
              : 'transcript-change__detail'
          }
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** "→" for the eye, "to" for a screen reader. */
export function ChangeArrow() {
  return (
    <>
      <span aria-hidden="true">{' → '}</span>
      <span className="sr-only"> to </span>
    </>
  );
}

export function ModelChangeMarker({
  change,
}: {
  change: TranscriptModelChange;
}) {
  const modelName = useModelName();
  return (
    <TranscriptChangeMarker
      kind="model"
      pill={
        <>
          {`Model: ${modelName(change.from)}`}
          <ChangeArrow />
          {modelName(change.to)}
        </>
      }
      note="Same engine, same memory."
    />
  );
}

/** The engine answered on another model than the one it was asked for. */
export function AnsweredByMarker({
  change,
}: {
  change: TranscriptModelChange;
}) {
  const modelName = useModelName();
  return (
    <TranscriptChangeMarker
      kind="model"
      pill={`Asked for ${modelName(change.from)}, ${modelName(change.to)} answered`}
    />
  );
}
