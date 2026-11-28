import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useGlobalKnowledgeStatusQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
  useSkillsQuery,
} from '@kontourai/station-sdk';
import { useManagedEngineStateFor } from '../../hooks/useManagedEngines';
import {
  deriveConnectionHealth,
  engineHealthInput,
} from '../connections-hub/connection-health';

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "A", "A and B", "A, B and C". */
function nameList(names: string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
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
 * refused by policy or failing are none of these. Null while the read is
 * pending.
 */
export function useEngineStates(): {
  signedIn: string[];
  ready: string[];
  notChecked: string[];
} | null {
  const { data } = useEngineConnectionsQuery();
  const managedStateFor = useManagedEngineStateFor();
  if (!data) return null;
  const states = {
    signedIn: [] as string[],
    ready: [] as string[],
    notChecked: [] as string[],
  };
  for (const engine of data) {
    if (engine.setup?.state === 'available' || !engine.enabled) continue;
    const health = deriveConnectionHealth(engineHealthInput(engine), {
      policyDisallowed: managedStateFor(engine)?.disallowed === true,
    });
    if (health.needsAttention || health.verdict === 'off') continue;
    const ready = health.verdict === 'ready';
    if (ready && signInVerified(engine)) states.signedIn.push(engine.name);
    else if (loginNotChecked(engine)) states.notChecked.push(engine.name);
    else if (ready) states.ready.push(engine.name);
  }
  return states;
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
    guidance: Array.isArray(skills)
      ? plural(skills.length, 'skill', 'skills')
      : null,
    engines: engines
      ? [
          engineStates?.signedIn.length
            ? `${nameList(engineStates.signedIn)} signed in`
            : null,
          engineStates?.ready.length
            ? `${nameList(engineStates.ready)} ready`
            : null,
          engineStates?.notChecked.length
            ? `${nameList(engineStates.notChecked)} not checked`
            : null,
        ]
          .filter(Boolean)
          .join(' · ') ||
        (engines.length === 0
          ? 'No engines added yet'
          : 'No engine is signed in')
      : null,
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
