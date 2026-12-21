import type { WriteState } from '../hooks/useConfirmedWrite';
import { Button } from './Button';
import { StatusChip } from './StatusChip';
import './WriteOutcome.css';

/**
 * One chip and, when a person can act on it, one action: the shape every
 * state beside a control takes. The action sits after the pill, joined by a
 * "·", as a link-tone ghost button, so it has its own focus ring and hit area
 * and never changes the chip's width. `hover` is the sentence that does not fit
 * the chip: it shows on hover and is also read in the status region, so
 * keyboard and screen-reader users get it too.
 */
export function OutcomeChip({
  tone,
  running,
  chip,
  hover,
  action,
  lead,
  className,
  id,
}: {
  tone: 'positive' | 'caution' | 'negative' | 'active';
  running?: boolean;
  chip: string;
  hover?: string;
  action?: { label: string; onClick: () => void };
  /** At the start of a footer: pushes the buttons to the end. */
  lead?: boolean;
  className?: string;
  /** On the root, so a field can point to the chip with `aria-describedby`. */
  id?: string;
}) {
  return (
    <span
      id={id}
      className={['write-outcome', lead && 'write-outcome--lead', className]
        .filter(Boolean)
        .join(' ')}
      role="status"
    >
      <span title={hover}>
        <StatusChip tone={tone} running={running}>
          {chip}
        </StatusChip>
      </span>
      {hover && <span className="sr-only">{hover}</span>}
      {action && (
        <>
          <span className="write-outcome__sep" aria-hidden="true">
            ·
          </span>
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            onClick={action.onClick}
          >
            {action.label}
          </Button>
        </>
      )}
    </span>
  );
}

/** What a write is called, for the chips of a save, delete, install or run. */
interface WriteWords {
  /** The chip of a finished write: Saved, Deleted, Installed. */
  done: string;
  /** The chip while the write is on its way: Saving…, Deleting…. */
  pending: string;
  /** The chip of a write the Station refused: Not saved, Not deleted. */
  notDone: string;
  /** Completes "Station couldn't confirm …" for an unknown outcome. */
  whether: string;
  /** The hover after a read answered and showed no sign of the write. */
  notFound: string;
}

const SAVE_WORDS: WriteWords = {
  done: 'Saved',
  pending: 'Saving…',
  notDone: 'Not saved',
  whether: 'whether it was saved',
  notFound: 'Station found nothing saved.',
};

/**
 * The word of a chip that says Station is reading to learn whether a write
 * landed. It is a state chip beside a control, not a wait that replaces
 * content, so it is not one of the skeleton family's waits.
 */
const CHECKING_WORD = 'Checking';
const CHECKING = `${CHECKING_WORD}…`;

/**
 * How a write ended, beside its control: Saved, Saving…, Checking…, Couldn't
 * confirm · Check, Not saved · Retry, or the fix for a refusal a retry cannot
 * change (Name taken · Use Audit 2). Drive it with `useConfirmedWrite`.
 *
 * Station never says "failed" for an answer it did not get: a timeout is
 * "Couldn't confirm", which asks the person to Check, not to send it again.
 */
export function WriteOutcome({
  state,
  onCheck,
  onRetry,
  onFix,
  words = SAVE_WORDS,
  lead,
  id,
  className,
}: {
  state: WriteState;
  onCheck?: () => void;
  onRetry?: () => void;
  /** The action a refusal's `fix` names (Use Audit 2, Rename). */
  onFix?: () => void;
  words?: WriteWords;
  lead?: boolean;
  /** The chip's own id: a field points to it with `aria-describedby`. */
  id?: string;
  className?: string;
}) {
  const shared = { lead, className, id };
  const chip = (() => {
    switch (state.kind) {
      case 'idle':
        return null;
      case 'saving':
        return (
          <OutcomeChip tone="active" running chip={words.pending} {...shared} />
        );
      case 'checking':
        return (
          <OutcomeChip tone="active" running chip={CHECKING} {...shared} />
        );
      case 'saved':
        return <OutcomeChip tone="positive" chip={words.done} {...shared} />;
      case 'unconfirmed':
        return (
          <OutcomeChip
            tone="caution"
            chip="Couldn't confirm"
            hover={
              state.foundNothing
                ? words.notFound
                : `Station couldn't confirm ${words.whether}.`
            }
            action={onCheck && { label: 'Check', onClick: onCheck }}
            {...shared}
          />
        );
      case 'refused':
        return state.fix ? (
          // A refusal the person fixes is blocking and fixable: danger.
          <OutcomeChip
            tone="negative"
            chip={state.fix.chip}
            hover={`It said: ${state.said}`}
            action={onFix && { label: state.fix.action, onClick: onFix }}
            {...shared}
          />
        ) : (
          <OutcomeChip
            tone="negative"
            chip={words.notDone}
            hover={`It said: ${state.said}`}
            action={
              state.retryable && onRetry
                ? { label: 'Retry', onClick: onRetry }
                : undefined
            }
            {...shared}
          />
        );
    }
  })();
  return chip;
}

export const DELETE_WORDS: WriteWords = {
  done: 'Deleted',
  pending: 'Deleting…',
  notDone: 'Not deleted',
  whether: 'whether it was deleted',
  notFound: 'Station found it still there.',
};

export const RUN_WORDS: WriteWords = {
  done: 'Ran',
  pending: 'Starting…',
  notDone: 'Not run',
  whether: 'whether it ran',
  notFound: 'Station found no run.',
};

export const INSTALL_WORDS: WriteWords = {
  done: 'Installed',
  pending: 'Installing…',
  notDone: 'Not installed',
  whether: 'whether it was installed',
  notFound: 'Station found it not installed.',
};

export const ADD_VIEW_WORDS: WriteWords = {
  done: 'Added',
  pending: 'Adding…',
  notDone: 'Not added',
  whether: 'whether the view was added',
  notFound: 'Station found no added view.',
};
