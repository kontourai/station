import type { CopiedChats } from '@kontourai/station-contracts/orchestration';
import { type ClientRequestOptions, getJson, mutateJson } from './http';
import { unwrapOrchestrationResponse } from './orchestration-envelope';

function copiedChatsUrl(apiBase: string, project: string): string {
  return `${apiBase}/api/orchestration/copied-chats?project=${encodeURIComponent(project)}`;
}

/** Count eligible and retained copies and read deletion progress for one Project. */
export async function readCopiedProjectChats(
  apiBase: string,
  project: string,
  opts?: ClientRequestOptions,
): Promise<CopiedChats> {
  return unwrapOrchestrationResponse(
    await getJson(copiedChatsUrl(apiBase, project), opts),
  );
}

/** After confirmation, start or join the Project’s deletion while copying is off. */
export async function deleteCopiedProjectChats(
  apiBase: string,
  project: string,
  opts?: ClientRequestOptions,
): Promise<CopiedChats> {
  return unwrapOrchestrationResponse(
    await mutateJson(copiedChatsUrl(apiBase, project), 'DELETE', opts),
  );
}
