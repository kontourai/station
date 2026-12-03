import { StatusChip } from './StatusChip';

/**
 * The name screens built before the chip took its place. It is the same
 * component, so a screen that has not moved yet keeps its look and joins any
 * change to the chip. New code imports `StatusChip`.
 */
export const StatusPill = StatusChip;
