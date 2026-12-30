import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';

/**
 * The Agent the person counts on: the one they picked here, the one they used
 * last, or a default somebody saved. A message goes to no other by itself.
 */
export interface SettledAgent {
  slug: string;
  /** As it was last shown, for one the list no longer has. */
  name?: string;
  by: 'picked' | 'last' | 'default';
}

export const settledAgentName = ({ slug, name }: SettledAgent) =>
  name ?? engineDisplayLabel(slug) ?? undefined;

/**
 * The box's one line when the Agent it names can't start, or this Station, asked
 * for all its Agents, has it no more (`gone`). Only a saved default is said to
 * be gone: any other may be back at any time. Why one can't start is in the
 * setup card, under Details.
 */
export function startAgentProblem(settled: SettledAgent, gone = false): string {
  const known = settledAgentName(settled);
  if (gone && known && settled.by === 'default')
    return `${known} isn't available any more.`;
  const name =
    known ??
    (settled.by === 'default'
      ? 'Your default agent'
      : settled.by === 'last'
        ? 'The agent you used last'
        : 'The agent you chose');
  return `${name} isn't available right now.`;
}
