import { useLayoutEffect, useRef, useState } from 'react';
import type { WriteState } from '../hooks/useSettledWrite';
import { isPlainReason } from '../lib/plain-reason';
import { Button } from './Button';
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
  const [open, setOpen] = useState<WriteState>();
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
  const expanded = open === state;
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
      className={`settled-outcome${expanded ? ' settled-outcome--open' : ''}`}
      notice={
        shown
          ? {
              tone: news?.tone ?? 'success',
              text,
              detail: refused && !plain && expanded ? said : undefined,
              more: ended && (
                <Details
                  key={text}
                  hidden={refused && !plain}
                  expanded={expanded}
                  onToggle={() => setOpen(expanded ? undefined : state)}
                />
              ),
              action,
              onDismiss:
                dismissible && ended ? () => setDismissed(state) : undefined,
            }
          : null
      }
    />
  );
}

/** Only there when something is behind it: a cut text, or `hidden` words. */
function Details({
  hidden,
  expanded,
  onToggle,
}: {
  hidden: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const mark = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const text = mark.current
      ?.closest('.attached-notice__strip')
      ?.querySelector('.attached-notice__text > span');
    if (!text || expanded) return;
    const measure = () => setCut(text.scrollHeight > text.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(text);
    return () => watch.disconnect();
  }, [expanded]);
  return (
    <>
      <span ref={mark} hidden />
      {(hidden || cut) && (
        <Button
          variant="ghost"
          tone="link"
          size="sm"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded ? 'Less' : 'Details'}
        </Button>
      )}
    </>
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
