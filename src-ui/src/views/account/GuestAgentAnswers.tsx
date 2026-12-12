import { normalizeTaskReviewText } from '@kontourai/station-contracts/task-review';
import { type RefObject, useState } from 'react';
import { LazyBoundary } from '../../components/LazyBoundary';
import {
  type RenderedSourceMode,
  RenderedSourceToggle,
} from '../../components/RenderedSourceToggle';
import { StatusChip } from '../../components/StatusChip';
import { SkeletonBlock } from '../../components/state';

const loadAnswer = () =>
  import('../../workspace-panes/InertRenderedMarkdown').then(
    ({ InertRenderedMarkdown }) => ({ default: InertRenderedMarkdown }),
  );

export function PublishedAnswer({
  text,
  root,
  revision,
}: {
  text: string;
  revision?: number;
  root: RefObject<HTMLElement | null>;
}) {
  const [mode, setMode] = useState<RenderedSourceMode>('rendered');
  return (
    <>
      <div className="guest-agent__row">
        <RenderedSourceToggle
          className="guest-agent__mode"
          mode={mode}
          onChange={setMode}
          labels={{
            group: 'Answer format',
            rendered: 'Readable',
            source: 'Plain text',
          }}
        />
        {revision !== undefined && (
          <StatusChip>
            {revision === 0 ? 'Original' : `Revision ${revision}`}
          </StatusChip>
        )}
      </div>
      <section
        ref={root}
        className="guest-agent__answer"
        aria-label="Published answer"
        aria-live="polite"
      >
        {mode === 'source' ? (
          <pre>{normalizeTaskReviewText(text)}</pre>
        ) : (
          <LazyBoundary
            load={loadAnswer}
            componentProps={{ content: text }}
            pending={<SkeletonBlock label="Rendering answer" />}
          />
        )}
      </section>
    </>
  );
}
