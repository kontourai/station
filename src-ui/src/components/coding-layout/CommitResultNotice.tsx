import { useEffect, useRef } from 'react';
import { AttachedNotice } from '../state/AttachedNotice';
import type { CommitResult } from './CommitChooser';

/** Long enough to read one line; the patch it lies over is wanted next. */
const READ_MS = 6000;

/**
 * That a commit worked, under the box that made it. It moves nothing, and
 * leaves by itself unless it says something that needs reading.
 */
export function CommitResultNotice({
  result,
  onClose,
}: {
  result: CommitResult | null;
  onClose: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!result || result.body) return;
    const timer = setInterval(() => {
      // Never from under the keyboard's focus. A pointer does not hold it: it
      // rests here after every commit, where the button was.
      if (!place.current?.matches(':focus-within')) onClose();
    }, READ_MS);
    return () => clearInterval(timer);
  }, [result, onClose]);
  return (
    <div ref={place} className="commit-result">
      <AttachedNotice
        place="over"
        className="commit-chooser__notice"
        notice={
          result && {
            tone: 'success',
            text: result.title,
            detail: result.body,
            onDismiss: onClose,
          }
        }
      />
    </div>
  );
}
