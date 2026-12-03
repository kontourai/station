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
 * Every engine the person added is off, and at least one of them is off
 * because it was turned off, so turning one on is the way forward. An engine
 * the machine's policy refuses also reads as off, but no switch brings it
 * back: when policy is the only reason anything is off, there is nothing to
 * turn on. The one verdict the Customize callout and the Engines list read.
 */
export function everyAddedEngineOff(
  connections: readonly AgentConnectionView[],
  isDisallowed: (connection: AgentConnectionView) => boolean = () => false,
): boolean {
  const added = addedEngines(connections);
  return (
    added.length > 0 &&
    added.every((engine) => !engine.enabled) &&
    added.some((engine) => !isDisallowed(engine))
  );
}
