import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useGlobalKnowledgeStatusQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
  useSkillsQuery,
} from '@kontourai/station-sdk';
import { useAgents } from '../../contexts/AgentsContext';
import { useManagedEngineStateFor } from '../../hooks/useManagedEngines';
import { joinNames } from '../../utils/joinNames';
import {
  deriveConnectionHealth,
  engineHealthInput,
} from '../connections-hub/connection-health';
import { addedEngines, everyAddedEngineOff } from '../engines/added-engines';
import { stationEngineCanRun } from '../engines/engine-rows';
import type { ProviderConnection } from '../provider-settings/types';

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Station has verified this engine's sign-in: its login prerequisite is met.
 * A login Station could not check is written as errored, so it is never
 * counted here ("not checked" is not "signed in").
 */
function signInVerified(engine: Pick<ConnectionConfig, 'prerequisites'>) {
  return (engine.prerequisites ?? []).some(
    (prerequisite) =>
      prerequisite.id.endsWith('-auth') && prerequisite.status === 'installed',
  );
}

/** The sign-in check could not run: the optional login row is errored. */
function loginNotChecked(engine: Pick<ConnectionConfig, 'prerequisites'>) {
  return (engine.prerequisites ?? []).some(
    (prerequisite) =>
      prerequisite.id.endsWith('-auth') &&
      prerequisite.category === 'optional' &&
      prerequisite.status === 'error',
  );
}

/**
 * Which added engines can run, from the same readiness derivation the dots and
 * rows read. "Signed in" is a login Station verified; "ready" is an engine
 * that can run with no login to check; "not checked" is an enabled engine
 * whose login Station could not check (it is not a failure). Engines off,
 * refused by policy or failing are none of these. Station's own engine is
 * ready when its Agent can start a chat. Null while the read is pending.
 */
function useEngineStates(): {
  signedIn: string[];
  ready: string[];
  notChecked: string[];
  /** Added engines that stayed silent for now. */
  silent: string[];
  /** Whether Station still asks an added engine. */
  checking: boolean;
  /** Added engines the person turned off. */
  off: string[];
  /** How many engines are added (not merely supported). */
  added: number;
  stationReady: boolean;
} | null {
  const { data } = useEngineConnectionsQuery();
  const providers = useModelConnectionsQuery();
  const agents = useAgents();
  const managedStateFor = useManagedEngineStateFor();
  if (!data) return null;
  const states = {
    signedIn: [] as string[],
    ready: [] as string[],
    notChecked: [] as string[],
    silent: [] as string[],
    checking: false,
    off: [] as string[],
    added: 0,
    stationReady: stationEngineCanRun({
      engines: data,
      providers: (providers.data ?? []) as ProviderConnection[],
      agents,
      managedStateFor,
    }),
  };
  // Station's own engine is counted by `stationReady`, not as one the person
  // added or turned off.
  for (const engine of addedEngines(data)) {
    states.added += 1;
    if (!engine.enabled) {
      states.off.push(engine.name);
      continue;
    }
    const health = deriveConnectionHealth(engineHealthInput(engine), {
      policyDisallowed: managedStateFor(engine)?.disallowed === true,
    });
    if (health.needsAttention || health.verdict === 'off') continue;
    if (health.verdict === 'waiting') {
      if (engine.readiness === 'checking') states.checking = true;
      else states.silent.push(engine.name);
      continue;
    }
    const ready = health.verdict === 'ready';
    if (ready && signInVerified(engine)) states.signedIn.push(engine.name);
    else if (loginNotChecked(engine)) states.notChecked.push(engine.name);
    else if (ready) states.ready.push(engine.name);
  }
  return states;
}

type EngineStates = NonNullable<ReturnType<typeof useEngineStates>>;

/**
 * "Claude Code and Codex signed in · Station ready · OpenCode not checked":
 * what can run, then what was not checked. Nothing to say reads as such.
 */
function engineSummary(states: EngineStates | null, count: number): string {
  // One line that changes once, when every engine has answered.
  if (states?.checking) return 'Checking…';
  // The verdict comes first, then what can still run: Station's own engine
  // can be ready while every engine the person added is off.
  const allOff = Boolean(
    states && states.added > 0 && states.off.length === states.added,
  );
  const parts = [
    allOff
      ? states && states.off.length === 1
        ? `${states.off[0]} is off`
        : 'Every engine is off'
      : null,
    states?.signedIn.length ? `${joinNames(states.signedIn)} signed in` : null,
    states?.stationReady ? 'Station ready' : null,
    states?.ready.length ? `${joinNames(states.ready)} ready` : null,
    states?.notChecked.length
      ? `${joinNames(states.notChecked)} not checked`
      : null,
    states?.silent.length
      ? `No answer yet from ${joinNames(states.silent)}`
      : null,
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(' · ');
  if (count === 0) return 'No engines added yet';
  return 'No engine is signed in';
}

/**
 * Every added engine is off and one of them was turned off, so turning one on
 * is the way forward. Engines the machine's policy refuses do not count.
 */
export function useEveryEngineOff(): boolean {
  const { data } = useEngineConnectionsQuery();
  const managedStateFor = useManagedEngineStateFor();
  return Boolean(
    data &&
      everyAddedEngineOff(
        data,
        (engine) => managedStateFor(engine)?.disallowed === true,
      ),
  );
}

/** The engines whose sign-in Station verified; the ready banner names them. */
export function useSignedInEngineNames(): string[] | null {
  return useEngineStates()?.signedIn ?? null;
}

/**
 * What is there, for each Customize item's card, from the same reads the
 * item's own page makes. Null while the read has not answered: a card says
 * nothing rather than a guess.
 */
export function useCustomizeSummaries(): Readonly<
  Record<string, string | null>
> {
  const { data: agents } = useAgentsQuery();
  const { data: skills } = useSkillsQuery();
  const engines = useEngineConnectionsQuery().data;
  const { data: models } = useModelConnectionsQuery();
  const tools = useIntegrationsQuery().data;
  const { data: knowledge } = useGlobalKnowledgeStatusQuery();
  const engineStates = useEngineStates();

  const added = tools?.filter((tool) => !tool.builtin).length ?? 0;
  const builtIn = (tools?.length ?? 0) - added;
  return {
    agents: agents ? plural(agents.length, 'agent', 'agents') : null,
    skills: Array.isArray(skills)
      ? plural(skills.length, 'skill', 'skills')
      : null,
    engines: engines ? engineSummary(engineStates, engines.length) : null,
    providers: models
      ? models.length === 0
        ? 'No providers added yet'
        : [
            ...models.slice(0, 3).map((model) => model.name),
            ...(models.length > 3 ? [`${models.length - 3} more`] : []),
          ].join(' · ')
      : null,
    tools: tools
      ? [
          plural(tools.length, 'tool server', 'tool servers'),
          added > 0 && builtIn > 0
            ? `${added} added, ${builtIn} built into Station`
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : null,
    knowledge: knowledge
      ? knowledge.embedding?.enabled
        ? `Search is on · ${knowledge.stats.totalChunks.toLocaleString()} pieces indexed`
        : 'Search is off'
      : null,
  };
}
