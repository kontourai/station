import { useConnections } from '@kontourai/station-connect';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import {
  accessDoubt,
  askWhoIsHere,
  raiseAccessDoubt,
  settleAccessDoubt,
  showStation,
  subscribeAccessDoubt,
} from '../lib/accessDoubt';
import { onAccountChange } from '../lib/accountChange';
import { LazyBoundary } from './LazyBoundary';
import { StationPreparingSurface } from './StationPreparingSurface';
import './AccessDoubtGate.css';

const loadCheck = () => import('./AccessDoubtCheck');

const COVERED = 'data-access-doubt';

/** Loading the check and asking together. After that the page is covered. */
const QUIET_CHECK_MS = 3_000;

/**
 * Nobody can see what a shortcut would act on, so none runs behind the cover.
 * Key releases still pass: whatever a held key started has to stop.
 */
function holdShortcut(event: Event) {
  if (document.documentElement.hasAttribute(COVERED))
    event.stopImmediatePropagation();
}
// Added as this module loads, so it runs before every listener the app adds.
for (const type of ['keydown', 'station:desktop-close-tab'])
  window.addEventListener(type, holdShortcut, true);

/**
 * Covers the workspace while this browser's access is in doubt, and asks the
 * Station until it answers. Nothing is unmounted: if access still holds, the
 * page returns exactly as it was, unsent text included. A refused browser goes
 * through the ordinary credential path, which replaces the workspace and drops
 * it all. An account that must sign in again stays covered and is told so.
 *
 * When somebody signs in or out on another tab, this asks first and covers the
 * page only if it is not still the same person's, who notices nothing. A page
 * that has nobody confirmed is covered at once.
 */
export function AccessDoubtGate({ children }: { children: ReactNode }) {
  const { activeConnection } = useConnections();
  const connectionId = activeConnection?.id ?? '';
  const doubt = useSyncExternalStore(
    subscribeAccessDoubt,
    () => accessDoubt(connectionId),
    () => undefined,
  );
  const scope = useHostRequestAuthorityScope();
  const { namespace, refused } = useAuthorityPersistence();
  const latest = useRef({ connectionId, scope, namespace, refused });
  latest.current = { connectionId, scope, namespace, refused };
  useEffect(() => {
    const left = new AbortController();
    const stopListening = onAccountChange(() => {
      const { connectionId, scope, namespace, refused } = latest.current;
      // A refused page has nothing left to ask, and offers to connect again.
      if (!scope || refused) return;
      if (!namespace) return raiseAccessDoubt(connectionId);
      const asking = new AbortController();
      const stopAsking = askWhoIsHere();
      left.signal.addEventListener('abort', stopAsking);
      const answered = (same: boolean) => {
        if (asking.signal.aborted) return;
        clearTimeout(limit);
        asking.abort();
        // The page may be gone, or at another Station or person, meanwhile.
        if (
          !same &&
          !left.signal.aborted &&
          latest.current.namespace === namespace
        )
          raiseAccessDoubt(connectionId);
        // Only now, so that nothing slips out between the two.
        stopAsking();
      };
      const limit = setTimeout(answered, QUIET_CHECK_MS, false);
      loadCheck()
        .then((check) => check.isSamePerson(scope, namespace, asking.signal))
        .then(answered, () => answered(false));
    });
    return () => {
      left.abort();
      stopListening();
    };
  }, []);
  // This gate leaves with the workspace it covers, and takes the doubt along.
  useLayoutEffect(() => {
    showStation(connectionId);
    return () => settleAccessDoubt(connectionId);
  }, [connectionId]);
  return (
    <>
      {children}
      {doubt && (
        <Cover
          key={connectionId}
          connectionId={connectionId}
          signedOut={doubt === 'account'}
        />
      )}
    </>
  );
}

/** Hides the page at once. What asks the Station loads behind it. */
function Cover(props: { connectionId: string; signedOut: boolean }) {
  useEffect(() => {
    const root = document.documentElement;
    const focused = document.activeElement;
    const title = document.title;
    root.setAttribute(COVERED, '');
    document.title = 'Station';
    // Take focus off whatever had it, so typing cannot keep reaching an
    // embedded frame (a plugin, an HTML reply) hidden behind the cover.
    if (focused instanceof HTMLElement) focused.blur();
    return () => {
      root.removeAttribute(COVERED);
      document.title = title;
      if (focused instanceof HTMLElement && focused.isConnected)
        focused.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div className="access-doubt" data-access-checking>
      <LazyBoundary
        load={loadCheck}
        componentProps={props}
        pending={<StationPreparingSurface message="Checking access" />}
      />
    </div>,
    document.body,
  );
}
