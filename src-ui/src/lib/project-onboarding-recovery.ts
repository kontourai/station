import { environmentId } from '@kontourai/station-contracts/execution-target';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { z } from 'zod/v3';

export type ProjectRecoveryScope = Pick<
  ApiRequestScope,
  'apiBase' | 'authorityKey'
> & {
  draftRecoveryKey?: string;
};

export function projectCreationRecoveryIdentity(
  scope: ProjectRecoveryScope,
): string {
  return JSON.stringify([
    'project-creation',
    scope.apiBase,
    scope.draftRecoveryKey ?? scope.authorityKey,
  ]);
}

export function readProjectCreationRecovery(
  scope: ProjectRecoveryScope,
): string | null {
  return localStorage.getItem(projectCreationRecoveryIdentity(scope));
}

export function writeProjectCreationRecovery(
  scope: ProjectRecoveryScope,
  serialized: string,
): void {
  localStorage.setItem(projectCreationRecoveryIdentity(scope), serialized);
}

export function removeProjectCreationRecovery(
  scope: ProjectRecoveryScope,
): void {
  localStorage.removeItem(projectCreationRecoveryIdentity(scope));
}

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

function documentImportRecoveryIdentity(
  scope: ProjectRecoveryScope,
  projectId: string,
): string {
  return `station.document-import:${JSON.stringify([scope.apiBase, scope.draftRecoveryKey ?? scope.authorityKey, projectId])}`;
}

export function readDocumentImportRecovery(
  scope: ProjectRecoveryScope,
  projectId: string,
): string[] {
  const prefix = documentImportRecoveryIdentity(scope, projectId);
  const entries: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key !== prefix && !key?.startsWith(`${prefix}:`)) continue;
      try {
        const value = localStorage.getItem(key);
        if (value) entries.push(value);
      } catch {
        // A failed read leaves the saved entry available for manual recovery.
      }
    }
  } catch {
    return entries;
  }
  return entries;
}

export function writeDocumentImportRecovery(
  scope: ProjectRecoveryScope,
  projectId: string,
  requestId: string,
  serialized: string,
): void {
  localStorage.setItem(
    `${documentImportRecoveryIdentity(scope, projectId)}:${requestId}`,
    serialized,
  );
}

export function removeDocumentImportRecovery(
  scope: ProjectRecoveryScope,
  projectId: string,
  requestId: string,
): void {
  localStorage.removeItem(
    `${documentImportRecoveryIdentity(scope, projectId)}:${requestId}`,
  );
}

export function readLegacyDocumentImportRecovery(
  scope: ProjectRecoveryScope,
  projectId: string,
): string | null {
  return localStorage.getItem(documentImportRecoveryIdentity(scope, projectId));
}

export function removeLegacyDocumentImportRecovery(
  scope: ProjectRecoveryScope,
  projectId: string,
): void {
  localStorage.removeItem(documentImportRecoveryIdentity(scope, projectId));
}
