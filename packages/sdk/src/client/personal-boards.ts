import type {
  PersonalBoardDocument,
  PersonalBoardProposalInput,
  PersonalBoardSaveInput,
} from '@kontourai/station-contracts/personal-board';
import { type ClientRequestOptions, getJson, mutateJson } from './http';
import { unwrapProjectResponse } from './project-response';

const path = (apiBase: string, slug: string) =>
  `${apiBase}/api/me/boards/${encodeURIComponent(slug)}`;
export async function getPersonalBoard(
  apiBase: string,
  slug: string,
  opts?: ClientRequestOptions & {
    inspectSurface?: true;
    expectedRevision?: string;
  },
): Promise<PersonalBoardDocument> {
  const url = path(apiBase, slug);
  if (!opts?.inspectSurface)
    return unwrapProjectResponse(await getJson(url, opts));
  const query = new URLSearchParams({ inspect: 'surface' });
  if (opts.expectedRevision !== undefined)
    query.set('revision', opts.expectedRevision);
  return unwrapProjectResponse(await getJson(`${url}?${query}`, opts));
}
export async function proposePersonalBoard(
  apiBase: string,
  slug: string,
  input: PersonalBoardProposalInput,
  opts?: ClientRequestOptions,
): Promise<PersonalBoardDocument> {
  return unwrapProjectResponse(
    await mutateJson(`${path(apiBase, slug)}/proposal`, 'POST', opts, input),
  );
}
export async function savePersonalBoard(
  apiBase: string,
  slug: string,
  input: PersonalBoardSaveInput,
  opts?: ClientRequestOptions,
): Promise<PersonalBoardDocument> {
  return unwrapProjectResponse(
    await mutateJson(path(apiBase, slug), 'PUT', opts, input),
  );
}
export async function dismissPersonalBoardProposal(
  apiBase: string,
  slug: string,
  revision: string,
  opts?: ClientRequestOptions,
): Promise<PersonalBoardDocument> {
  return unwrapProjectResponse(
    await mutateJson(`${path(apiBase, slug)}/proposal`, 'DELETE', opts, {
      revision,
    }),
  );
}
