import type { AgentConnectionView } from '@kontourai/station-contracts/tool';

/** The engines whose own login Station can run from its sign-in sheet. */
export type AccountSignInEngine = 'claude' | 'codex';

export const isAccountSignInEngine = (id: string): id is AccountSignInEngine =>
  id === 'claude' || id === 'codex';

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
