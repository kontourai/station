/**
 * Which engine "Sign in and start" signs in to, from what Station found and what
 * the composer shows. Pure, so the rule is stated once and tested without a
 * page.
 */

import { isStationAgentIdentity } from '@kontourai/station-contracts/agent-identity';
import type { AgentData } from '../../contexts/AgentsContext';
import { isEngineProvenanceAgent } from '../agent-provenance';
import { agentRunnability } from '../agent-runnability';
import type { FoundEngine } from './found-engines';

export interface SignInTarget {
  row: FoundEngine;
  agent: AgentData;
}

/** The Agent that stands for an engine connection: its own, else its alias. */
export function engineAgentFor(
  connectionId: string,
  agents: readonly AgentData[],
): AgentData | undefined {
  const bound = agents.filter(
    (agent) =>
      agent.execution?.agentConnectionId === connectionId &&
      // Station's own Agent may run on this engine; it doesn't stand for it.
      !(isStationAgentIdentity(agent.slug) && connectionId !== agent.slug),
  );
  return (
    bound.find(
      (agent) => !agent.engineDefault && isEngineProvenanceAgent(agent),
    ) ?? bound.find((agent) => agent.engineDefault)
  );
}

/**
 * No engine has a sign-in Station has verified: nothing is signed in, and the
 * engines whose sign-in it cannot check do not count as signed in.
 */
function noEngineSignedIn(rows: readonly FoundEngine[]): boolean {
  return !rows.some((row) => row.step === 'signed-in' || row.step === 'ready');
}

/**
 * Home's "installed but none signed in" state: some engine needs a sign-in and
 * none is verified signed in. There, an engine Station cannot check is offered
 * as a way to start without signing in ("Use OpenCode").
 */
export function installedButNoneSignedIn(
  rows: readonly FoundEngine[],
): boolean {
  return (
    noEngineSignedIn(rows) && rows.some((row) => row.step === 'sign-in-needed')
  );
}

/**
 * The engine a start signs in to first, or `undefined` when Start can simply
 * start.
 *
 * - An engine the person picked, or a saved default that can't start, is theirs:
 *   if it needs a sign-in, that is the one, never another.
 * - Their last choice runs by definition, so it never needs one.
 * - Otherwise the chip shows Station's default. With no engine verified signed
 *   in, that default is a guess (the first one that can run, which may be an
 *   engine Station cannot check), so the first engine that needs a sign-in, in
 *   the fixed order, is the one to sign in to.
 */
export function signInTargetFor({
  rows,
  agent,
  agentSource,
  agents,
}: {
  rows: readonly FoundEngine[];
  agent: AgentData | undefined;
  agentSource: 'picked' | 'remembered' | 'default';
  agents: readonly AgentData[];
}): SignInTarget | undefined {
  const needing = rows.filter(
    (row) => row.step === 'sign-in-needed' && row.signIn,
  );
  if (needing.length === 0 || agentSource === 'remembered') return undefined;
  if (
    agent &&
    (agentSource === 'picked' || !agentRunnability(agent).runnable)
  ) {
    const row = needing.find(
      (candidate) => candidate.id === agent.execution?.agentConnectionId,
    );
    return row ? { row, agent } : undefined;
  }
  if (agent && agentRunnability(agent).runnable && !noEngineSignedIn(rows))
    return undefined;
  for (const row of needing) {
    const target = engineAgentFor(row.id, agents);
    if (target) return { row, agent: target };
  }
  return undefined;
}
