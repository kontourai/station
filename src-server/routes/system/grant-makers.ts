/**
 * Which paired device made an Autopilot or delegation grant. The record stays
 * when that device is removed; its list says which device made it, and the
 * removal names it, so the owner can revoke it too. A grant made by the
 * operator in person, or before this was kept, names no device.
 *
 * An Autopilot grant counts only while its maker may still give full access
 * (`mayStill`), as a chat's full access does.
 */
export interface GrantMakerPorts {
  /** The paired device making this request's grant, when one is. */
  deviceOf(request: Request): string | undefined;
  record(grantId: string, deviceId: string): void;
  /** The device that made a grant, when one did. */
  of(grantId: string): string | undefined;
  /** Whether that device may still give what the grant gives. Absent: yes. */
  mayStill?(deviceId: string): boolean;
}

/** Whether a grant ended because its maker lost the right to give it. */
export function grantEndedWithMaker(
  makers: GrantMakerPorts | undefined,
  grantId: string,
): boolean {
  const deviceId = makers?.of(grantId);
  return deviceId !== undefined && makers?.mayStill?.(deviceId) === false;
}

/** Records the maker; bookkeeping, so a failed write leaves it unknown. */
export function recordGrantMaker(
  makers: GrantMakerPorts | undefined,
  request: Request,
  grantId: string,
): void {
  const deviceId = makers?.deviceOf(request);
  if (!deviceId) return;
  try {
    makers?.record(grantId, deviceId);
  } catch {
    // The grant is committed; its maker reads as unknown.
  }
}

/**
 * `{ madeByDevice }` for a grant a paired device made, else nothing; with
 * `endedWithMaker` once that device lost the right to give it.
 */
export function grantMakerView(
  makers: GrantMakerPorts | undefined,
  grantId: string,
): { madeByDevice?: { deviceId: string }; endedWithMaker?: true } {
  const deviceId = makers?.of(grantId);
  if (!deviceId) return {};
  return {
    madeByDevice: { deviceId },
    ...(grantEndedWithMaker(makers, grantId)
      ? { endedWithMaker: true as const }
      : {}),
  };
}
