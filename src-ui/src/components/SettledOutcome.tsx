import type { WriteState } from '../hooks/useSettledWrite';
import { OutcomeChip } from './WriteOutcome';

/** What Station does meanwhile, in a sentence. */
export const WRITE_NEWS = {
  away: 'Station isn’t answering right now. This goes on when it does.',
  looking: 'Station keeps looking and shows it here when it’s done.',
};

/** What a write is called, for the chips of a save, delete, install or run. */
export interface WriteWords {
  /** The chip of a finished write: Saved, Deleted, Installed. */
  done: string;
  /** The chip while the write is on its way: Saving…, Deleting…. */
  pending: string;
  /** The chip while Station finds out how it ended: Still saving…. */
  still: string;
  /** The chip of a write that did not happen: Not saved, Not deleted. */
  notDone: string;
  /** The person's decision to send it again: Save again. */
  again: string;
  /** What may have happened when nothing can tell: "It may have run." */
  maybe: string;
}

export const SAVE_WORDS: WriteWords = {
  done: 'Saved',
  pending: 'Saving…',
  still: 'Still saving…',
  notDone: 'Not saved',
  again: 'Save again',
  maybe: 'It may have been saved.',
};

/**
 * How a write ended, beside its control: Saving…, Still saving…, Saved, Not
 * saved · Save again, or the fix for a refusal a retry cannot change (Name
 * taken · Use Audit 2). Drive it with `useSettledWrite`.
 *
 * There is no action to make Station look: it looks by itself until it knows.
 * The only actions here are the person's decisions.
 */
export function SettledOutcome({
  state,
  onRetry,
  onFix,
  words = SAVE_WORDS,
  lead,
  id,
  className,
}: {
  state: WriteState;
  /** Sends it again, when that is the person's to decide. */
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
          <OutcomeChip
            tone="active"
            running
            chip={state.slow ? words.still : words.pending}
            hover={state.stationAway ? WRITE_NEWS.away : undefined}
            {...shared}
          />
        );
      case 'saved':
        return <OutcomeChip tone="positive" chip={words.done} {...shared} />;
      case 'waited':
        return (
          <OutcomeChip
            tone="caution"
            chip={state.tellable ? `${words.notDone} yet` : 'No answer'}
            hover={
              state.tellable
                ? WRITE_NEWS.looking
                : `Station’s answer got lost. ${words.maybe}`
            }
            action={onRetry && { label: words.again, onClick: onRetry }}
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
          // Red only when trying again cannot change it.
          <OutcomeChip
            tone={state.retryable ? 'caution' : 'negative'}
            chip={words.notDone}
            hover={`It said: ${state.said}`}
            action={
              state.retryable && onRetry
                ? { label: words.again, onClick: onRetry }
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
  still: 'Still deleting…',
  notDone: 'Not deleted',
  again: 'Delete again',
  maybe: 'It may have been deleted.',
};

export const SWITCH_WORDS: WriteWords = {
  done: 'Switched',
  pending: 'Switching…',
  still: 'Still switching…',
  notDone: 'Not switched',
  again: 'Switch again',
  maybe: 'It may have switched.',
};

export const RUN_WORDS: WriteWords = {
  done: 'Ran',
  pending: 'Starting…',
  still: 'Still starting…',
  notDone: 'Not run',
  again: 'Run again',
  maybe: 'It may have run.',
};

export const INSTALL_WORDS: WriteWords = {
  done: 'Installed',
  pending: 'Installing…',
  still: 'Still installing…',
  notDone: 'Not installed',
  again: 'Install again',
  maybe: 'It may have been installed.',
};

/** The chips of any other action: `writeWords('Linked', 'Linking', 'Link')`. */
export function writeWords(done: string, doing: string, verb: string) {
  const lower = (word: string) => word.charAt(0).toLowerCase() + word.slice(1);
  return {
    done,
    pending: `${doing}…`,
    still: `Still ${lower(doing)}…`,
    notDone: `Not ${lower(done)}`,
    again: `${verb} again`,
    maybe: `It may have been ${lower(done)}.`,
  } satisfies WriteWords;
}

export const ADD_WORDS = writeWords('Added', 'Adding', 'Add');
