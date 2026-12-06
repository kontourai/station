import { connectionUnusableReason } from '@kontourai/station-contracts/connection-usability';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';

/**
 * The sentence for an Agent whose bound model connection is saved without a
 * setting it cannot run without, or `null` when nothing about the record rules
 * it out.
 *
 * The relay refuses a turn with it and Agent readiness reports it, so the two
 * name the same connection in the same words and cannot disagree about whether
 * the Agent can run. The connection's own name leads, falling back to its saved
 * id, and the reason is the contract's fixed sentence, never transport text.
 */
export function boundConnectionUnusableMessage(
  connection: Pick<ProviderConnectionConfig, 'id' | 'name' | 'type' | 'config'>,
): string | null {
  const reason = connectionUnusableReason(connection);
  if (!reason) return null;
  const label = connection.name?.trim() || connection.id;
  return `This Agent is set to use the provider '${label}'. ${reason}`;
}
