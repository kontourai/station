import { useLeftWaitingStarts } from '../../lib/waiting-start';
import { LazyBoundary, noCard } from '../LazyBoundary';

const loadHomeStart = () =>
  import('./HomeStartComposer').then(({ HomeStartComposer }) => ({
    default: HomeStartComposer,
  }));

/**
 * Carries out a Start whose page was left before Station was ready: the same
 * start box, unseen, so what it runs on is decided in one place.
 */
export default function WaitingStarts() {
  return useLeftWaitingStarts()
    .filter(({ since }) => since !== undefined)
    .map((waiting) => (
      <LazyBoundary
        key={`${waiting.projectSlug}:${waiting.since}`}
        load={loadHomeStart}
        unavailable={noCard}
        componentProps={{
          waiting,
          projectSlug: waiting.projectSlug,
          allowSetupHandoff: false,
        }}
      />
    ));
}
