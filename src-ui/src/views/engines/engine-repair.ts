/**
 * What one press does for an engine with a problem. `check` sends it one short
 * message, `connect` only asks whether it is there and sends nothing.
 */
export type EngineRepair = 'check' | 'connect';

export const REPAIR_LABEL: Record<EngineRepair, string> = {
  check: 'Check again',
  connect: 'Connect again',
};

/**
 * Stands in plain sight beside every "Check again", which asks nothing first:
 * the message can use up a little of what the person pays for.
 */
export const CHECK_SENDS =
  'Check again sends one short message, which can cost a little.';

/** The repair a health's action names, if it is one of the two. */
export function engineRepair(
  action: { label: string } | undefined,
): EngineRepair | undefined {
  if (action?.label === REPAIR_LABEL.check) return 'check';
  return action?.label === REPAIR_LABEL.connect ? 'connect' : undefined;
}
