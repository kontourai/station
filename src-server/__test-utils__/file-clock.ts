import { rmSync, statSync, writeFileSync } from 'node:fs';

/**
 * File times advance with the kernel's clock tick, up to 10ms apart. On a fast
 * machine a second write can land in the same tick and leave the same times, so
 * a comparison sees no write at all. Returns once a new write in the same
 * filesystem gets a later time than `path` has now.
 */
export function waitForNextFileTime(path: string, probe: string): void {
  const { ctimeNs } = statSync(path, { bigint: true });
  try {
    do {
      rmSync(probe, { force: true });
      writeFileSync(probe, '');
    } while (statSync(probe, { bigint: true }).ctimeNs <= ctimeNs);
  } finally {
    rmSync(probe, { force: true });
  }
}
