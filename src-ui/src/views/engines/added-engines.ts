import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { connectionEngineId } from '../../utils/execution';

/**
 * The engines a person added: not merely supported, and not Station's own
 * engine, which is built in and is neither added nor turned off by them.
 */
export function addedEngines(
  connections: readonly AgentConnectionView[],
): AgentConnectionView[] {
  return connections.filter(
    (connection) =>
      connection.setup?.state !== 'available' &&
      connectionEngineId(connection) !== 'station',
  );
}

/**
 * Every engine the person added is turned off, so turning one on is the way
 * forward. The one verdict the Customize card, the Customize callout and the
 * Engines list all read.
 */
export function everyAddedEngineOff(
  connections: readonly AgentConnectionView[],
): boolean {
  const added = addedEngines(connections);
  return added.length > 0 && added.every((engine) => !engine.enabled);
}
