/**
 * Refuses a write that was written for somebody else.
 *
 * A browser's tabs share one account sign-in. When somebody else signs in on
 * another tab, a page that has not heard of it yet would send the first
 * person's words under the new name. So a page names the person its Station
 * last confirmed to it, and a write for anyone but the present person is
 * refused here, before any route has done anything.
 *
 * It guards against a mix-up and proves nothing: the name never decides who is
 * asking or what they may do. Without a name, as from the `station` command,
 * everything is as before.
 */
import {
  WRITTEN_FOR_HEADER,
  WRITTEN_FOR_SOMEBODY_ELSE_CODE,
} from '@kontourai/station-contracts/application-session';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type { Context, Hono } from 'hono';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import type { DeploymentAuthenticationService } from '../../services/identity/deployment-authentication-service.js';
import { sameOwner } from '../../services/identity/operator-owner.js';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function installWrittenForGuard(
  app: Pick<Hono, 'use'>,
  deps: {
    /** The one that also tells the page who is here. */
    resolveRequestPrincipal(c: Context): PrincipalRef;
    accounts?: Pick<DeploymentAuthenticationService, 'current'>;
  },
): void {
  app.use('*', async (c, next) => {
    const writtenFor = c.req.header(WRITTEN_FOR_HEADER);
    const acting = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    if (
      writtenFor === undefined ||
      READS.has(c.req.method) ||
      // Signing in or out is how the person changes.
      /^\/api\/account-auth(?:\/|$)/.test(c.req.path) ||
      // A public request acts as nobody.
      !acting ||
      // The operator's passkey session acts here, whoever's account is signed
      // in, and it names no person to compare with.
      acting.authority === 'operator-session'
    )
      return next();
    try {
      // The owner's own login or device can become the owner while a page is
      // open. That is still the same person.
      const isHere = (id: string) =>
        sameOwner(decodeURIComponent(writtenFor), id);
      const account = deps.accounts?.current(c.req.raw);
      if (account?.kind === 'authenticated' && isHere(account.principal.id))
        return next();
      if (isHere(deps.resolveRequestPrincipal(c).id)) return next();
    } catch {
      // Two people at once, or none: not the one this was written for.
    }
    return c.json(
      {
        success: false,
        error: 'Somebody else is signed in now. Nothing was changed.',
        code: WRITTEN_FOR_SOMEBODY_ELSE_CODE,
      },
      409,
    );
  });
}
