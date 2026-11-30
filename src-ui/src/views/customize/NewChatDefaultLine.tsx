import { useRef, useState } from 'react';
import {
  NewChatDefaultChooser,
  NewChatDefaultWords,
  type DefaultSentenceSegment as Segment,
  useNewChatDefaultChoices,
  useNewChatDefaultSentence,
} from '../../components/NewChatDefaultChooser';

/**
 * The sentence's segments split before its last word: what may wrap, and the
 * last word (with the punctuation after it), which stays with Change.
 */
function splitLastWord(segments: Segment[]): {
  head: Segment[];
  tail: Segment[];
} {
  const head: Segment[] = [];
  const tail: Segment[] = [];
  let found = false;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (found) {
      head.unshift(segment);
      continue;
    }
    const space = segment.text.lastIndexOf(' ');
    if (space < 0) {
      tail.unshift(segment);
      continue;
    }
    found = true;
    head.unshift({ ...segment, text: segment.text.slice(0, space + 1) });
    tail.unshift({ ...segment, text: segment.text.slice(space + 1) });
  }
  return { head, tail };
}

/**
 * "New chats start on …": the Agent Station has recorded as the default for
 * new chats, and why, with a way to change it. It reads what is stored. A
 * remembered or recent Agent in the composer can still outrank it for one
 * chat, so the line names the Station's default, not what every composer
 * shows. Nothing is shown until Station has recorded one.
 */
export function NewChatDefaultLine() {
  const { canChange } = useNewChatDefaultChoices();
  const sentence = useNewChatDefaultSentence();
  const [choosing, setChoosing] = useState(false);
  const change = useRef<HTMLButtonElement>(null);
  if (!sentence) return null;

  const { head, tail } = splitLastWord(sentence);

  return (
    <div className="customize-default">
      <p className="customize-default__line">
        <NewChatDefaultWords segments={head} />
        {/* The last word and Change are one unit that cannot wrap apart, so a
            phone never leaves Change alone on a line. */}
        <span className="customize-default__tail">
          <NewChatDefaultWords segments={tail} />
          {canChange ? (
            <>
              {' '}
              <button
                ref={change}
                type="button"
                className="customize-default__change"
                aria-expanded={choosing}
                onClick={() => setChoosing((open) => !open)}
              >
                Change
              </button>
            </>
          ) : null}
        </span>
      </p>
      {choosing ? (
        <NewChatDefaultChooser
          onClose={() => {
            setChoosing(false);
            // Closing must not drop focus to the page: it goes back to Change.
            change.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}
