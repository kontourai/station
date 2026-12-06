import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { useEngineSignInQuery } from '@kontourai/station-sdk/engine-sign-in';
import {
  agentFixLabel,
  agentFixRoute,
} from '../../components/AgentReadinessCell';
import { agentRunnability } from '../../components/agent-runnability';
import type { AgentData } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

/** What the page says about the engine an automation's agent runs on. */
export interface EngineCondition {
  /** The short flag beside the engine: "Not signed in" or "Turned off". */
  flag: string | null;
  /** The agent's own reason, when no short flag names the cause. */
  reason: string | null;
  /** The one step that fixes it, and where it goes. */
  step: { label: string; path: string } | null;
}

const NONE: EngineCondition = { flag: null, reason: null, step: null };

/** Engines whose sign-in lives in credential profiles, not an ACP sign-in. */
const CREDENTIAL_PROFILE_ENGINES = ['claude', 'codex', 'muse'];

/** The engine connection the agent runs on, as Customize › Engines names it. */
function engineConnectionId(agent: AgentData | undefined): string | undefined {
  return (
    agent?.unavailableFix?.target ??
    agent?.execution?.agentConnectionId ??
    agent?.engineId
  );
}

const NO_SCOPE = { apiBase: '', authorityKey: 'none' } as const;

/**
 * Whether Station's own record says the agent's engine is signed out: an ACP
 * engine's sign-in view reads unauthenticated, or the active account of a
 * credential-profile engine does. Anything else is unknown, and unknown is
 * never reported as signed out: a read that is loading, failed or not
 * allowed says nothing.
 */
export function useEngineSignedOut(
  agent: AgentData | undefined,
  enabled: boolean,
): boolean | undefined {
  const scope = useHostRequestAuthorityScope();
  const id = engineConnectionId(agent);
  const credential = CREDENTIAL_PROFILE_ENGINES.includes(
    agent?.engineConnectionType ?? '',
  );
  const on = enabled && Boolean(scope) && Boolean(id);
  const accounts = useEngineAccountsQuery(
    id ?? '',
    scope ?? NO_SCOPE,
    on && credential,
  );
  const view = useEngineSignInQuery(
    id ?? '',
    scope ?? NO_SCOPE,
    on && !credential,
  );
  if (!on) return undefined;
  // A read that failed says nothing, whatever it retained from before.
  if (credential) {
    const data = accounts.isError ? undefined : accounts.data;
    if (!data) return undefined;
    const active = data.accounts.find(
      (account) => account.ref === data.activeProfileRef,
    );
    return active ? active.authState === 'unauthenticated' : undefined;
  }
  return view.data && !view.isError
    ? view.data.status.state === 'unauthenticated'
    : undefined;
}

/**
 * The engine's condition, from the agent's runnability and, when it is
 * known, whether the engine is signed out. "Not signed in" is only ever said
 * from that record.
 */
export function engineCondition(
  agent: AgentData | undefined,
  signedOut: boolean | undefined,
): EngineCondition {
  if (!agent) return NONE;
  const engine = agent.engineDisplayName ?? agent.name;
  const id = engineConnectionId(agent);
  const enginePath = id
    ? `/customize/engines/${encodeURIComponent(id)}`
    : '/customize/engines';
  // A turned-off engine comes first: signing in to it would not run anything.
  if (agent.unavailableFix?.kind === 'engine-disabled')
    return {
      flag: 'Turned off',
      reason: null,
      step: { label: `Enable ${engine}`, path: enginePath },
    };
  if (signedOut === true)
    return {
      flag: 'Not signed in',
      reason: null,
      step: { label: `Sign in to ${engine}`, path: enginePath },
    };
  const runnability = agentRunnability(agent);
  if (runnability.runnable) return NONE;
  const route = agentFixRoute(agent);
  const verb = agentFixLabel(agent);
  const path =
    route === 'models'
      ? '/customize/providers'
      : route === 'edit'
        ? `/agents/${encodeURIComponent(agent.slug)}`
        : enginePath;
  const step =
    route && verb
      ? {
          label:
            verb === 'Set up' || verb === 'Enable' ? `${verb} ${engine}` : verb,
          path,
        }
      : null;
  return { flag: null, reason: runnability.reason, step };
}
