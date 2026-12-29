import { useState } from 'react';
import type { WriteState } from '../hooks/useSettledWrite';
import { isPlainReason } from '../lib/plain-reason';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from './state/AttachedNotice';
import { useWriteNotice, type WriteWords } from './writeNotice';
import './SettledOutcome.css';

export const SAVE_WORDS: WriteWords = {
  done: 'Saved',
  pending: 'Saving…',
  still: 'Still saving…',
  notDone: 'Not saved',
  again: 'Save again',
  maybe: 'It may have been saved.',
};

/** The message as one sentence, so that two lines hold it on a phone. */
function sentence({ text, detail }: AttachedNoticeMessage) {
  return detail ? `${text}${text.endsWith('…') ? '' : '.'} ${detail}` : text;
}

/**
 * How a write ended, on the row, bar or card its control belongs to: Saving…,
 * Still saving…, Saved, or "Not saved: Another device changed it." with Save
 * again. Drive it with `useSettledWrite`.
 *
 * It lies over room that is there already, so nothing moves when it comes,
 * changes or goes: a `PageRow` takes it as `outcome`; the other places are in
 * SettledOutcome.css. Two lines at most; Details opens the rest, and a reason
 * that only a developer can read is only there.
 *
 * There is no action to make Station look: it looks by itself until it knows.
 * The only actions here are the person's decisions. Amber when trying again can
 * help, red when it can't.
 */
export function SettledOutcome({
  state,
  onRetry,
  onFix,
  words = SAVE_WORDS,
  dismissible,
}: {
  state: WriteState;
  /** Sends it again, when that is the person's to decide. */
  onRetry?: () => void;
  /** The action a refusal's `fix` names (Use Audit 2, Rename). */
  onFix?: () => void;
  words?: WriteWords;
  /** Where it covers something: the person can put it away. */
  dismissible?: boolean;
}) {
  const [dismissed, setDismissed] = useState<WriteState>();
  const news = useWriteNotice(state, words);
  const refused = state.kind === 'refused';
  const said = refused ? state.said.trim() : '';
  const plain = isPlainReason(said);
  const title = refused ? (state.fix?.chip ?? words.notDone) : '';
  const text = refused
    ? plain
      ? `${title}: ${said}${/[.!?…]$/.test(said) ? '' : '.'}`
      : `${title}.`
    : news
      ? sentence(news)
      : words.done;
  const ended = refused || state.kind === 'waited';
  const action =
    refused && state.fix
      ? onFix && { label: state.fix.action, onClick: onFix }
      : onRetry && ended && !(refused && !state.retryable)
        ? { label: words.again, onClick: onRetry }
        : undefined;
  const shown =
    dismissed !== state && (news !== null || state.kind === 'saved');
  return (
    <AttachedNotice
      place="over"
      className="settled-outcome"
      lines={2}
      notice={
        shown
          ? {
              tone: news?.tone ?? 'success',
              text,
              behind: refused && !plain && said,
              action,
              onDismiss:
                dismissible && ended ? () => setDismissed(state) : undefined,
            }
          : null
      }
    />
  );
}

export const SWITCH_WORDS: WriteWords = {
  done: 'Switched',
  pending: 'Switching…',
  still: 'Still switching…',
  notDone: 'Not switched',
  again: 'Switch again',
  maybe: 'It may have switched.',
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
