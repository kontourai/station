import {
  getAccountAuthentication,
  getAccountSession,
} from '@kontourai/station-sdk/account-authentication';
import { type MouseEvent, useEffect, useRef, useState } from 'react';
import { isTidyingUp, whenTidiedUp } from '../lib/clearAfterRefusal';
import { ArrowRightGlyph } from './icons/Glyph';

const ACCOUNT_PAGE = '/account';
/** A press that has to wait says so after a moment, and goes on in the end. */
const SAY_SO_MS = 500;
const PRESS_WAITS_MS = 5_000;

/**
 * The way on for somebody who was invited and arrives at the page for the
 * owner's devices. Signed in already, they go to their own page, which says
 * what comes next; otherwise a row leads there. It is the last one, so it
 * moves nothing when the Station's answer brings it. A Station without accounts
 * answers that it has none, and nothing shows.
 *
 * `stay` keeps the page: it says why a sign-in link didn't work.
 *
 * Leaving ends whatever this page is still tidying up, so both ways wait for
 * that. It never leaves by itself with something undone. A press goes on in the
 * end, and the page it opens finishes the rest.
 */
export function InvitedSignIn({
  stay,
  open = (how) => window.location[how](ACCOUNT_PAGE),
}: {
  stay: boolean;
  open?: (how: 'replace' | 'assign') => void;
}) {
  const [accounts, setAccounts] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const pressed = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once for each arrival, not for each new `open`.
  useEffect(() => {
    const leaving = new AbortController();
    const { signal } = leaving;
    const station = window.location.origin;
    void (async () => {
      await getAccountAuthentication(station);
      if (signal.aborted) return;
      setAccounts(true);
      if (stay) return;
      const session = await getAccountSession(station, { signal });
      if (session && (await whenTidiedUp()) && !signal.aborted) open('replace');
    })().catch(() => {
      // No accounts here, or no answer: the other ways on this page remain.
    });
    return () => leaving.abort();
  }, [stay]);
  const press = async (event: MouseEvent) => {
    // A new tab leaves this page as it is.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    if (!pressed.current && !isTidyingUp()) return;
    event.preventDefault();
    if (pressed.current) return;
    pressed.current = true;
    const saySo = setTimeout(setWaiting, SAY_SO_MS, true);
    await Promise.race([
      whenTidiedUp(),
      new Promise((enough) => setTimeout(enough, PRESS_WAITS_MS)),
    ]);
    clearTimeout(saySo);
    pressed.current = false;
    if (gone.current) return;
    setWaiting(false);
    open('assign');
  };
  return accounts ? (
    <li>
      <a className="guided-connect__row" href={ACCOUNT_PAGE} onClick={press}>
        <span>
          <strong>Were you invited?</strong>
          <small aria-live="polite">
            {waiting
              ? 'One moment, finishing up here first.'
              : 'Sign in to see what was shared with you.'}
          </small>
        </span>
        <ArrowRightGlyph className="guided-connect__row-mark" />
      </a>
    </li>
  ) : null;
}
