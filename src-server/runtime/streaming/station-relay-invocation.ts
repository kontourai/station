export const INTERNAL_STATION_RELAY_TURN_HEADER = 'x-station-relay-turn';

export function stationRelayInvocationComment(turnId: string): string {
  return `: station-relay-invoked ${turnId}`;
}
