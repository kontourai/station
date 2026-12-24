/**
 * A commit body as the app sends it: the files and revision of the list the
 * person was looking at. A folder that cannot be read has no list, so the
 * commit names one that cannot match and the route's own refusal answers.
 */
export async function withShownFiles(
  request: (path: string) => Response | Promise<Response>,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if ('revision' in body) return body;
  const query = new URLSearchParams();
  for (const key of ['projectSlug', 'path'])
    if (typeof body[key] === 'string') query.set(key, body[key]);
  const response = await request(`/git/diff?${query}`);
  type Shown = { files?: Array<{ path: string }>; revision?: string | null };
  const answer = (await response.json()) as Shown & { data?: Shown };
  // A patch that cannot be drawn still answers with the files.
  const shown = answer.data ?? answer;
  const paths = shown.files?.map(({ path }) => path) ?? [];
  return {
    ...body,
    revision: shown.revision ?? '0'.repeat(64),
    paths: paths.length > 0 ? paths : ['unread.txt'],
  };
}
