import { setSseRelease } from '@kontourai/station-sdk/client';
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from './documentVisibility';

/**
 * A hidden tab gives its live connections back (#6937, ADR 0018).
 *
 * The browser shares about six HTTP/1.1 connections between every tab of one
 * Station. A tab hidden for `HIDDEN_TAB_RELEASE_MS` closes its streams, and
 * catches up when it is shown. One hidden tab keeps its main stream, so
 * notification sounds still play with every tab hidden. A named Web Lock picks
 * that tab. Without Web Locks (plain HTTP on another address) tabs cannot
 * agree on one, so each keeps its main stream.
 */
export const HIDDEN_TAB_RELEASE_MS = 30_000;
const KEEPER_LOCK = 'station-hidden-tab-stream';

const holds = new Set<() => boolean>();

/** Keep this tab's streams while `busy` answers true. Each owner adds its own. */
export function holdTabStreamsWhile(busy: () => boolean): () => void {
  holds.add(busy);
  return () => {
    holds.delete(busy);
  };
}

export function installHiddenTabStreamRelease(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hiding: AbortController | undefined;

  const release = () => {
    if ([...holds].some((busy) => busy())) {
      timer = setTimeout(release, HIDDEN_TAB_RELEASE_MS);
      return;
    }
    hiding = new AbortController();
    const { signal } = hiding;
    const keep = () => {
      if (signal.aborted) return;
      setSseRelease('secondary');
      return new Promise<void>((done) => {
        signal.addEventListener('abort', () => done(), { once: true });
      });
    };
    const locks = navigator.locks;
    if (!locks) {
      void keep();
      return;
    }
    void locks
      .request(KEEPER_LOCK, { ifAvailable: true }, (lock) => {
        if (lock) return keep();
        if (signal.aborted) return;
        setSseRelease('all');
        // Take over when the tab that keeps its stream is shown or closed.
        void locks.request(KEEPER_LOCK, { signal }, keep).catch(() => {});
      })
      .catch(keep);
  };

  const update = () => {
    clearTimeout(timer);
    hiding?.abort();
    hiding = undefined;
    if (isDocumentVisible()) setSseRelease('none');
    else timer = setTimeout(release, HIDDEN_TAB_RELEASE_MS);
  };

  const unsubscribe = subscribeDocumentVisibility(update);
  // Opened in the background: nobody is reading it yet.
  if (!isDocumentVisible()) release();
  return () => {
    unsubscribe();
    clearTimeout(timer);
    hiding?.abort();
    setSseRelease('none');
  };
}
