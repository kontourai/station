/**
 * What one press does for an engine with a problem. `check` sends it one short
 * message, `connect` only asks whether it is there and sends nothing.
 */
export type EngineRepair = 'check' | 'connect';

export const REPAIR_LABEL: Record<EngineRepair, string> = {
  check: 'Check again',
  connect: 'Connect again',
};

/** Said beside "Check again"; whoever repeats a check has agreed to it once. */
export const CHECK_SENDS = 'Sends one short message.';

/** The repair a health's action names, if it is one of the two. */
export function engineRepair(
  action: { label: string } | undefined,
): EngineRepair | undefined {
  if (action?.label === REPAIR_LABEL.check) return 'check';
  return action?.label === REPAIR_LABEL.connect ? 'connect' : undefined;
}
