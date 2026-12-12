import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { SkeletonBlock } from '../../components/state';
import { reloadSharePage } from './share-token';

const loadAnswer = () =>
  import('./SharedAnswerView').then(({ SharedAnswerView }) => ({
    default: SharedAnswerView,
  }));

// Keep recovery in the entry chunk. The answer and its stylesheet may both
// be missing. Only reloadSharePage can restore an already captured fragment.
export function SharedAnswerBoundary({
  load = loadAnswer,
}: {
  load?: typeof loadAnswer;
}) {
  return (
    <LazyBoundary
      load={load}
      componentProps={{}}
      pending={
        <main aria-label="Shared answer">
          <SkeletonBlock count={3} label="Loading the shared answer" />
        </main>
      }
      unavailable={() => (
        <main
          aria-label="Shared answer"
          style={{
            maxWidth: '42rem',
            margin: 'auto',
            padding: 'var(--k-space-6) var(--k-space-4)',
          }}
        >
          <section role="alert">
            <h2>This shared answer could not be displayed</h2>
            <p>Reload to try this link again.</p>
            <Button onClick={reloadSharePage}>Reload</Button>
          </section>
        </main>
      )}
    />
  );
}
