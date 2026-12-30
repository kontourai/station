import { useEffect, useState, useSyncExternalStore } from 'react';
import { LazyBoundary } from '../components/LazyBoundary';
import { navigationStore } from '../contexts/navigation-store';
import {
  type PromptLinkRead,
  readPromptLink,
  withoutPromptLink,
} from '../lib/promptLink';

const loadPromptLinkDelivery = () => import('./PromptLinkDelivery');

/** A link read from the address and not yet dealt with. */
export interface HeldPromptLink {
  read: PromptLinkRead;
  since: number;
}

/**
 * Reads prompt links (`lib/promptLink.ts`) out of the address.
 *
 * A link is read once and leaves the address at once: the address is rewritten
 * in place before anything else happens, so the link is never copied onto a
 * later address, and a reload or Back does not open it again. What it carried
 * is held here and handed to {@link PromptLinkDelivery}, one link at a time, in
 * the order they arrived.
 *
 * With no link held this renders nothing and asks Station for nothing.
 */
export function PromptLinkHost() {
  const location = useSyncExternalStore(
    navigationStore.subscribe,
    navigationStore.getSnapshot,
  );
  // A link pasted into an open tab changes only the fragment.
  const [fragmentChanges, setFragmentChanges] = useState(0);
  useEffect(() => {
    const changed = () => setFragmentChanges((count) => count + 1);
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const [held, setHeld] = useState<readonly HeldPromptLink[]>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: both values are reasons to look at the address again.
  useEffect(() => {
    const fragment = window.location.hash;
    const read = readPromptLink(fragment);
    if (!read) return;
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${window.location.search}${withoutPromptLink(fragment)}`,
    );
    setHeld((links) => [...links, { read, since: Date.now() }]);
  }, [location, fragmentChanges]);

  const next = held[0];
  if (!next) return null;
  const settle = () =>
    setHeld((links) => links.filter((link) => link !== next));
  return (
    <LazyBoundary
      load={loadPromptLinkDelivery}
      opens={{ title: 'Open link', closeLabel: 'Close', onClose: settle }}
      shareAcrossMounts
      componentProps={{
        link: next,
        onSettled: settle,
      }}
    />
  );
}
