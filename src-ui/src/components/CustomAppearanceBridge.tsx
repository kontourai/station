import { useCustomAppearanceQuery } from '@kontourai/station-sdk';
import { useEffect, useSyncExternalStore } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  getCustomAppearanceSnapshot,
  subscribePresentation,
} from '../lib/custom-appearance/presentation';
import { LazyBoundary } from './LazyBoundary';

const loadLandscape = () => import('./WorkspaceLandscape');

/** A definite answer that this caller has no custom appearance here. */
function definitelyNone(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  );
}

/**
 * Applies the signed-in person's custom appearance once `/api/me/appearance`
 * answers, and whenever it changes. `main.tsx` applies the cached copy before
 * the first render; this replaces it with the server's answer, so a different
 * person's appearance never outlives that answer. A refusal (no person, an
 * older Station without the route) turns it off; a network failure keeps
 * what is shown.
 */
export function CustomAppearanceBridge() {
  const scope = useHostRequestAuthorityScope();
  const query = useCustomAppearanceQuery(scope ?? undefined);
  const answer = definitelyNone(query.error) ? null : query.data?.active;
  useEffect(() => {
    if (
      answer === undefined ||
      (!answer && !getCustomAppearanceSnapshot().active)
    )
      return;
    let current = true;
    // A newer query (including a different principal) supersedes this answer.
    void import('../lib/custom-appearance/controller').then(
      ({ setActiveCustomAppearance }) => {
        if (current) setActiveCustomAppearance(answer);
      },
      () => {}, // Optional styling must not take the shell down after a deploy.
    );
    return () => {
      current = false;
    };
  }, [answer]);
  return <LandscapeSlot />;
}

/** The reader gets its own canvas so the page behind a floating dock stays covered. */
export function LandscapeSlot() {
  const { active, previewing, safe } = useSyncExternalStore(
    subscribePresentation,
    getCustomAppearanceSnapshot,
  );
  if (safe || !(previewing ?? active)?.visual?.landscape) return null;
  return (
    <LazyBoundary
      load={loadLandscape}
      componentProps={{}}
      pending={null}
      unavailable={() => null}
    />
  );
}
