import { createSampleWorkspaceSeed } from '@kontourai/station-shared/sample-workspace';

export const unpairedSample = createSampleWorkspaceSeed().firstRun;
export const UNPAIRED_SAMPLE_PROJECT = unpairedSample.project.name;

type UnpairedSampleSurfaceId = keyof typeof unpairedSample.surfaces;

export function sampleSurfaceForAnchor(anchor: string) {
  if (Object.hasOwn(unpairedSample.surfaces, anchor)) {
    return unpairedSample.surfaces[anchor as UnpairedSampleSurfaceId];
  }
  return null;
}
