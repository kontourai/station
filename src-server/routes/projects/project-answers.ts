import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { ProjectMemberAction } from '@kontourai/station-contracts/project-membership';

/** What a member may see of a Project's record. */
type MemberVisible = Pick<
  ProjectConfig,
  'id' | 'slug' | 'name' | 'icon' | 'description'
>;

/**
 * A Project as its members see it, wherever it is sent from. A list of what
 * goes out, not of what is held back: a field added to the Project's record
 * stays with its owner until it is named here.
 */
export function memberProjectView(
  project: MemberVisible,
  actions: readonly ProjectMemberAction[],
) {
  return {
    version: 'station.member-project/v1' as const,
    kind: 'member-project' as const,
    id: project.id,
    slug: project.slug,
    name: project.name,
    ...(project.icon ? { icon: project.icon } : {}),
    ...(project.description ? { description: project.description } : {}),
    actions: [...actions],
  };
}

/**
 * Who asks, in a Project: `undefined` is the Station's owner, `null` somebody
 * without access to it, anything else a member.
 */
type Admission = { actions: readonly ProjectMemberAction[] } | null | undefined;

/**
 * Everything an answer about a Project may hold, by who asks. Every route
 * that sends a Project's record, its folder or an error about it goes through
 * here, a save as much as a read.
 */
export function createProjectAnswers<C>(
  admission:
    | ((c: C, slug: string) => Promise<Admission> | Admission)
    | undefined,
) {
  const asks = async (c: C, slug: string) => admission?.(c, slug);
  return {
    /** The record: whole for the owner, a member's view for anybody else. */
    async project<P extends MemberVisible>(c: C, project: P) {
      const member = await asks(c, project.slug);
      return member === undefined
        ? project
        : memberProjectView(project, member?.actions ?? []);
    },
    /** A folder on the owner's computer. */
    async folder(c: C, slug: string, folder: string | undefined) {
      return (await asks(c, slug)) === undefined ? folder : undefined;
    },
    /** An error's text can name a folder, for example when a disk is full. */
    async message(c: C, slug: string, text: string) {
      if (!/[\\/]/.test(text)) return text;
      try {
        if ((await asks(c, slug)) === undefined) return text;
      } catch {
        // Who asks can't be told, for example because the address is wrong.
      }
      return 'The change could not be saved.';
    },
  };
}
