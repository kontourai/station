import { isConnectionUsable } from '@kontourai/station-contracts/connection-usability';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';

/**
 * The connection that serves a non-chat capability (the Knowledge search model
 * and vector store): the first one that is turned on, has the capability and
 * can be used as it is saved.
 *
 * Every lookup of this kind goes through here, so none can take a record the
 * others skip. The runtime builds its embedding and vector providers from the
 * answer and the Knowledge status page names it; if they asked separately, the
 * page could name a connection the index never uses, or the reverse.
 */
export function findUsableCapabilityConnection(
  connections: readonly ProviderConnectionConfig[],
  capability: ProviderConnectionConfig['capabilities'][number],
): ProviderConnectionConfig | undefined {
  return connections.find(
    (connection) =>
      connection.enabled &&
      connection.capabilities.includes(capability) &&
      isConnectionUsable(connection),
  );
}
