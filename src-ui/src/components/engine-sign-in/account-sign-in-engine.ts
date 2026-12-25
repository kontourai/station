import type { AgentConnectionView } from '@kontourai/station-contracts/tool';

/** The engines whose own login Station can run from its sign-in sheet. */
export type AccountSignInEngine = 'claude' | 'codex';

export const isAccountSignInEngine = (id: string): id is AccountSignInEngine =>
  id === 'claude' || id === 'codex';

/** Muse's accounts are on its page, and a remote engine takes a key there. */
const SIGNS_IN_ON_ITS_PAGE = new Set(['muse', 'station', 'remote-task']);

/** Whether the sign-in can be shown where the person is. */
export const signsInHere = (id: string): boolean =>
  !SIGNS_IN_ON_ITS_PAGE.has(id);

/**
 * The next step for this engine is signing in: it refused its login, or it is
 * installed and nobody signed in yet. Through a proxy it uses that key instead.
 */
export function asksForSignIn({
  id,
  enabled,
  config,
  prerequisites = [],
}: Pick<
  AgentConnectionView,
  'id' | 'enabled' | 'config' | 'prerequisites'
>): boolean {
  const missing = (suffix: string) =>
    prerequisites.some(
      (part) => part.id === `${id}-${suffix}` && part.status === 'missing',
    );
  return (
    enabled &&
    isAccountSignInEngine(id) &&
    !config.proxyConnectionId &&
    !missing('cli') &&
    (config.signInRefused === true || missing('auth'))
  );
}
