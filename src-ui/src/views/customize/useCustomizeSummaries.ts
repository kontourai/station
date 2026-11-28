import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useGlobalKnowledgeStatusQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
  useSkillsQuery,
} from '@kontourai/station-sdk';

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

/**
 * The names of the engines Station has verified a sign-in for, in the order
 * the list gives them. Shared by the engines card and the ready banner so they
 * say the same thing.
 */
export function useSignedInEngineNames(): string[] | null {
  const { data } = useEngineConnectionsQuery();
  if (!data) return null;
  return data
    .filter((engine) => engine.enabled && signInVerified(engine))
    .map((engine) => engine.name);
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
  const signedIn = useSignedInEngineNames();

  const added = tools?.filter((tool) => !tool.builtin).length ?? 0;
  const builtIn = (tools?.length ?? 0) - added;
  return {
    agents: agents ? plural(agents.length, 'agent', 'agents') : null,
    guidance: Array.isArray(skills)
      ? plural(skills.length, 'skill', 'skills')
      : null,
    engines: engines
      ? [
          plural(engines.length, 'engine', 'engines'),
          signedIn && signedIn.length > 0
            ? `${nameList(signedIn)} signed in`
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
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
