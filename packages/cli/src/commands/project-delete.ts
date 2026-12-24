import {
  describeProjectDeletion,
  type ProjectDeletionLine,
  PROJECT_STILL_CLEARING,
  projectDeletionRefusal,
} from '@kontourai/station-contracts/project-lifecycle';
import {
  deleteProject,
  getProjectDeletionPreview,
} from '@kontourai/station-sdk/client';
import type { ParsedCoreArgs } from './core-api.js';

function section(title: string, lines: readonly ProjectDeletionLine[]) {
  if (lines.length === 0) return [];
  const width = Math.max(
    ...lines.map(({ count }) => (count == null ? 0 : String(count).length)),
  );
  return [
    title,
    ...lines.map(({ count, label, note }) => {
      const remark = count === null ? 'Station couldn’t count these' : note;
      return `  ${String(count ?? '').padStart(width)} ${label}${remark ? ` (${remark})` : ''}`;
    }),
    '',
  ];
}

export async function deleteProjectAndSay(apiBase: string, slug: string) {
  const deleted = await deleteProject(apiBase, slug);
  if (deleted?.cleaned === false) console.error(PROJECT_STILL_CLEARING);
  return deleted;
}

/**
 * Deleting a Project can't be undone, so a person sees the same facts as in
 * the app and says yes. `--yes` answers for a script. Without either, nothing
 * is deleted.
 */
export async function approveProjectDelete(
  apiBase: string,
  slug: string,
  parsed: ParsedCoreArgs,
  confirm: ((question: string) => Promise<boolean>) | null,
): Promise<void> {
  if (parsed.flags.yes === true) return;
  if (!confirm)
    throw new Error(
      `Not deleted: there is no terminal to ask. Add --yes to delete "${slug}" without a question. Nothing was changed.`,
    );
  const say = (line: string) => console.error(line);
  let refusal: string | undefined;
  try {
    const preview = await getProjectDeletionPreview(apiBase, slug);
    refusal = projectDeletionRefusal(preview);
    const facts = describeProjectDeletion(preview);
    for (const line of [
      ...section('Gone for good', facts.gone),
      ...section('Stays', facts.stays),
      ...section('Stops', facts.stops),
    ])
      say(line);
  } catch (error) {
    if ((error as { status?: unknown }).status !== 404) throw error;
    // A missing Project answers the same way; the delete itself will say so.
    say(
      'This Station can’t list what goes. Everything saved with the Project is removed.',
    );
  }
  if (refusal) throw new Error(`Not deleted: ${refusal}`);
  if (!(await confirm(`Delete Project "${slug}"? This can’t be undone.`)))
    throw new Error('Not deleted. Nothing was changed.');
}
