import { statfs } from 'node:fs/promises';
import type { HostResourceSnapshot } from '@kontourai/station-contracts/system-status';
import type { FeaturePreviewSelector } from '../feature-previews/feature-preview-registry.js';

type Storage = HostResourceSnapshot['storage'];

/** One outstanding filesystem call per Station, even if a mount stalls. */
export function createStationStorageProbe(
  home: string,
  preview?: FeaturePreviewSelector,
  read: (path: string) => Promise<{
    blocks: number;
    bavail: number;
    bsize: number;
  }> = statfs,
) {
  let pending: Promise<Storage> | undefined;
  const enabled = () =>
    preview?.select({ enabled: () => true, disabled: () => false }) ?? true;
  async function observe(): Promise<Storage> {
    try {
      const { blocks, bavail, bsize } = await read(home);
      const totalBytes = blocks * bsize;
      const availableBytes = bavail * bsize;
      if (
        !Number.isSafeInteger(totalBytes) ||
        !Number.isSafeInteger(availableBytes) ||
        bsize <= 0 ||
        totalBytes <= 0 ||
        availableBytes < 0 ||
        availableBytes > totalBytes
      )
        return undefined;
      return { totalBytes, availableBytes };
    } catch {
      // A missing or inaccessible volume must not fail CPU and memory reads.
      return undefined;
    }
  }
  return async (): Promise<Storage> => {
    if (!enabled()) return undefined;
    pending ??= observe().finally(() => {
      pending = undefined;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        pending,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 500);
        }),
      ]);
      return enabled() ? result : undefined;
    } finally {
      clearTimeout(timer);
    }
  };
}
