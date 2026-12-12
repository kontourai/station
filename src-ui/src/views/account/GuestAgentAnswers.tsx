import { useState } from 'react';
import { LazyBoundary } from '../../components/LazyBoundary';
import {
  type RenderedSourceMode,
  RenderedSourceToggle,
} from '../../components/RenderedSourceToggle';
import { SkeletonBlock } from '../../components/state';

const loadAnswer = () =>
  import('../../workspace-panes/InertRenderedMarkdown').then(
    ({ InertRenderedMarkdown }) => ({ default: InertRenderedMarkdown }),
  );

export function PublishedAnswer({ text }: { text: string }) {
  const [mode, setMode] = useState<RenderedSourceMode>('rendered');
  return (
    <>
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
      <section
        className="guest-agent__answer"
        aria-label="Published answer"
        aria-live="polite"
      >
        {mode === 'source' ? (
          <pre>{text}</pre>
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
