import { cpus } from 'node:os';

export const GATE_CONCURRENCY_ENV = 'STATION_GATE_CONCURRENCY';
const DEFAULT_GATE_CONCURRENCY = 4;
const MAX_GATE_CONCURRENCY = 64;

/**
 * Resolve bounded concurrency for independent read-only verification gates.
 *
 * Precedence:
 * 1. Explicit `concurrency` option (integer in 1..64; invalid values fail closed).
 * 2. `STATION_GATE_CONCURRENCY` env var (integer in 1..64; invalid values fail closed).
 * 3. `Math.min(maxDefault, cpuCount)` (at least 1).
 *
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   concurrency?: number,
 *   cpuCount?: number,
 *   maxDefault?: number,
 * }} [options]
 */
export function resolveGateConcurrency({
  env = process.env,
  concurrency,
  cpuCount = cpus()?.length ?? 1,
  maxDefault = DEFAULT_GATE_CONCURRENCY,
} = {}) {
  const safeCpuCount =
    Number.isInteger(cpuCount) && cpuCount > 0 ? cpuCount : 1;
  const safeMaxDefault =
    Number.isInteger(maxDefault) && maxDefault > 0
      ? Math.min(maxDefault, MAX_GATE_CONCURRENCY)
      : DEFAULT_GATE_CONCURRENCY;
  if (concurrency !== undefined) {
    if (
      !Number.isInteger(concurrency) ||
      concurrency < 1 ||
      concurrency > MAX_GATE_CONCURRENCY
    ) {
      throw new Error(
        `gate concurrency must be an integer between 1 and ${MAX_GATE_CONCURRENCY}, not ${JSON.stringify(concurrency)}`,
      );
    }
    return concurrency;
  }
  const raw = env?.[GATE_CONCURRENCY_ENV];
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > MAX_GATE_CONCURRENCY
    ) {
      throw new Error(
        `${GATE_CONCURRENCY_ENV}=${JSON.stringify(raw)} must be an integer between 1 and ${MAX_GATE_CONCURRENCY}`,
      );
    }
    return parsed;
  }
  return Math.max(1, Math.min(safeMaxDefault, safeCpuCount));
}
