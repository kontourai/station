import { isConnectionUsable } from '@kontourai/station-contracts/connection-usability';
import type {
  ConnectionConfig,
  ModelConnectionConfig,
} from '@kontourai/station-contracts/tool';

export function getKnowledgeInventory(connections: ConnectionConfig[]): {
  vectorDb: ModelConnectionConfig | null;
  embeddingProvider: ModelConnectionConfig | null;
  /**
   * The first connection that is turned on and can make embeddings but cannot
   * be used as saved, so the page can name what stops search instead of
   * reading as if none was ever chosen. Null whenever a ready connection
   * exists, as the server's lookup would pick that one.
   */
  blockedEmbedding: ModelConnectionConfig | null;
} {
  const modelConnections = connections.filter(
    (connection): connection is ModelConnectionConfig =>
      connection.kind === 'model',
  );
  const embeddingProvider =
    modelConnections.find(
      (connection) =>
        connection.enabled &&
        connection.capabilities.includes('embedding') &&
        isConnectionUsable(connection),
    ) ?? null;
  return {
    vectorDb:
      modelConnections.find(
        (connection) =>
          connection.enabled &&
          connection.capabilities.includes('vectordb') &&
          isConnectionUsable(connection),
      ) ??
      modelConnections.find((connection) =>
        connection.capabilities.includes('vectordb'),
      ) ??
      null,
    // A record that cannot be used is not the search model, whatever the
    // server answered: the page would otherwise name a connection the index
    // never uses.
    embeddingProvider,
    blockedEmbedding: embeddingProvider
      ? null
      : (modelConnections.find(
          (connection) =>
            connection.enabled &&
            connection.capabilities.includes('embedding') &&
            !isConnectionUsable(connection),
        ) ?? null),
  };
}

export function findModelConnectionById(
  connections: ConnectionConfig[],
  id: string | null | undefined,
): ModelConnectionConfig | null {
  if (!id) {
    return null;
  }
  return (
    connections.find(
      (connection): connection is ModelConnectionConfig =>
        connection.kind === 'model' && connection.id === id,
    ) ?? null
  );
}
