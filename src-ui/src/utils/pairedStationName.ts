/** Keep unnamed peers distinct from this Station without exposing an internal ID. */
export function pairedStationName(name?: string): string {
  return name?.trim() || 'Paired Station';
}
