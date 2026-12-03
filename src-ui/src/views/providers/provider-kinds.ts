/**
 * What a local provider's models are for, and what each is used by. Station
 * records a model's role only where something picked it: an agent that chose it
 * for chat. A model nothing picked has no recorded role, so it is listed
 * without a kind and is never guessed from its name. (Which model Knowledge
 * indexes with is a per-Project setting the Projects list does not carry, so
 * an embedding model is not told apart here.)
 */

export interface LocalModelRow {
  id: string;
  name: string;
  /** Absent when nothing picked this model. */
  kind: 'Chat' | undefined;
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
    const chat = input.agents
      .filter(
        (agent) =>
          agent.execution?.modelConnectionId === input.providerId &&
          agent.execution.modelId === option.id,
      )
      .map((agent) => agent.name ?? agent.slug ?? 'An agent');
    return {
      id: option.id,
      name: option.name || option.id,
      kind: chat.length > 0 ? 'Chat' : undefined,
      usedBy: chat,
      sizeBytes: option.sizeBytes,
    };
  });
}
