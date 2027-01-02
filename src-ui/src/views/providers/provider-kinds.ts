import { modelOptionLabel } from '../../utils/modelCapabilities';

/**
 * What each of a local provider's models is used by, and its size. A model's
 * kind (chat or embedding) is not shown: Station does not read it from Ollama,
 * and a kind that only some models carry would suggest the rest are something
 * else. The use says what matters: the agents that picked the model. Knowledge
 * search records which provider it uses, not which of its models, so it is a
 * use of the provider on the page's list and never of one model here.
 */

export interface LocalModelRow {
  id: string;
  name: string;
  /** The agents that picked this model; empty when none did. */
  usedBy: string[];
  sizeBytes: number | undefined;
}

/** "18.6 GB", "640 MB": the size on disk, in the units a person reads. */
export function modelSizeWords(bytes: number): string {
  const gb = bytes / 1_000_000_000;
  if (gb >= 1)
    return `${gb >= 10 ? Math.round(gb * 10) / 10 : gb.toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

export function localModelRows(input: {
  providerId: string;
  options: ReadonlyArray<{ id: string; name?: string; sizeBytes?: number }>;
  agents: ReadonlyArray<{
    slug?: string;
    name?: string;
    execution?: {
      modelConnectionId?: string | null;
      modelId?: string | null;
    };
  }>;
}): LocalModelRow[] {
  return input.options.map((option) => {
    const users = input.agents
      .filter(
        (agent) =>
          agent.execution?.modelConnectionId === input.providerId &&
          agent.execution.modelId === option.id,
      )
      .map((agent) => agent.name ?? agent.slug ?? 'An agent');
    return {
      id: option.id,
      name: modelOptionLabel({ id: option.id, name: option.name ?? '' }),
      usedBy: users,
      sizeBytes: option.sizeBytes,
    };
  });
}
