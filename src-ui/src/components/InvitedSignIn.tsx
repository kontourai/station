import {
  getAccountAuthentication,
  getAccountSession,
} from '@kontourai/station-sdk/account-authentication';
import { useEffect, useState } from 'react';
import { ArrowRightGlyph } from './icons/Glyph';

const ACCOUNT_PAGE = '/account';

/**
 * The way on for somebody who was invited and arrives at the page for the
 * owner's devices. Signed in already, they go to their own page, which says
 * what comes next; otherwise a row leads there. It is the last one, so it
 * moves nothing when the Station's answer brings it. A Station without accounts
 * answers that it has none, and nothing shows.
 *
 * `stay` keeps the page: it says why a sign-in link didn't work.
 */
export function InvitedSignIn({
  stay,
  open = () => window.location.replace(ACCOUNT_PAGE),
}: {
  stay: boolean;
  open?: () => void;
}) {
  const [accounts, setAccounts] = useState(false);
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
      if (session && !signal.aborted) open();
    })().catch(() => {
      // No accounts here, or no answer: the other ways on this page remain.
    });
    return () => leaving.abort();
  }, [stay]);
  return accounts ? (
    <li>
      <a className="guided-connect__row" href={ACCOUNT_PAGE}>
        <span>
          <strong>Were you invited?</strong>
          <small>Sign in to see what was shared with you.</small>
        </span>
        <ArrowRightGlyph className="guided-connect__row-mark" />
      </a>
    </li>
  ) : null;
}
