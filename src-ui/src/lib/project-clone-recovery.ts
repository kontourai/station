import { environmentId } from '@kontourai/station-contracts/execution-target';
import { z } from 'zod/v3';
import type { ProjectRecoveryScope } from './project-onboarding-recovery';

const cloneSetupSchema = z
  .object({
    requestId: z.string().uuid(),
    name: z.string().min(1),
    description: z.string(),
    icon: z.string(),
    iconDisabled: z.boolean(),
    defaultEnvironment: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('current') }),
      z.object({
        kind: z.literal('saved'),
        id: z.string().transform(environmentId),
      }),
    ]),
  })
  .strict();

type CloneSetup = z.infer<typeof cloneSetupSchema>;
export type NewProjectCloneDraft = Omit<CloneSetup, 'requestId'>;

function cloneSetupKey(scope: ProjectRecoveryScope): string {
  return JSON.stringify([
    'new-project-clone',
    scope.apiBase,
    scope.draftRecoveryKey ?? scope.authorityKey,
  ]);
}

export function readNewProjectClone(
  scope: ProjectRecoveryScope,
): CloneSetup | undefined {
  const raw = localStorage.getItem(cloneSetupKey(scope));
  if (!raw) return undefined;
  if (raw.length > 65536) throw new Error('Saved clone exceeds its bound.');
  return cloneSetupSchema.parse(JSON.parse(raw));
}

export function writeNewProjectClone(
  scope: ProjectRecoveryScope,
  setup: CloneSetup,
): void {
  const serialized = JSON.stringify(cloneSetupSchema.parse(setup));
  if (serialized.length > 65536)
    throw new Error('Clone setup exceeds its bound.');
  localStorage.setItem(cloneSetupKey(scope), serialized);
}

export function removeNewProjectClone(
  scope: ProjectRecoveryScope,
  id?: string,
): void {
  if (!id || readNewProjectClone(scope)?.requestId === id)
    localStorage.removeItem(cloneSetupKey(scope));
}
