export const LIVENESS_SCALE_ENV: 'STATION_LIVENESS_SCALE';
export const LIVENESS_SCALE_RESOLVED_ENV: 'STATION_LIVENESS_SCALE_RESOLVED';
export const MAX_LIVENESS_SCALE: 8;
export function parseLivenessScale(raw: unknown): number;
export function overrideFrom(env: NodeJS.ProcessEnv): number | null;
export function livenessScale(env?: NodeJS.ProcessEnv): number;
export function scaleLivenessMs(
  baseMs: number,
  env?: NodeJS.ProcessEnv,
): number;
