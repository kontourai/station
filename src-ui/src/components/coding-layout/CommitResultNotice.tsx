import { useEffect, useRef } from 'react';
import { Button } from '../Button';
import { PageCallout } from '../PageCallout';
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
  result: CommitResult;
  onClose: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result.body) return;
    const timer = setInterval(() => {
      // Never from under the keyboard's focus. A pointer does not hold it: it
      // rests here after every commit, where the button was.
      if (!place.current?.matches(':focus-within')) onClose();
    }, READ_MS);
    return () => clearInterval(timer);
  }, [result, onClose]);
  return (
    <div ref={place} className="commit-result">
      <PageCallout
        calloutId="commit-result"
        className="commit-chooser__notice"
        tone="positive"
        role="alert"
        ariaLabel="Commit"
        title={result.title}
        action={
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        }
      >
        {result.body}
      </PageCallout>
    </div>
  );
}
