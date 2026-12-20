import type {
  ProjectAccessAdministrationView,
  ProjectMembershipScope,
  ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';
import { listProjectSharedTasks } from '@kontourai/station-sdk/project-shared-tasks';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { ArrowDownGlyph, ChecklistGlyph, PeopleGlyph } from '../icons/Glyph';
import { ErrorState, SkeletonBlock } from '../state';
import { ROLE_NAMES } from './projectRoles';

export function sameProject(
  a: ProjectMembershipScope,
  b: ProjectMembershipScope,
) {
  return (
    a.stationId === b.stationId &&
    a.localProjectId === b.localProjectId &&
    a.localProjectSlug === b.localProjectSlug &&
    a.portableProjectId === b.portableProjectId
  );
}

/** Only mounted in an operator's Task invitation, before a link exists. */
export function InvitationScope({
  view,
  shareId,
  children,
}: {
  view: ProjectAccessAdministrationView;
  shareId: string;
  children: (review: {
    blocked: boolean;
    confirm: () => Promise<boolean>;
  }) => ReactNode;
}) {
  const authority = useHostRequestAuthorityScope();
  const { scope } = view;
  const publishedList = useRef<HTMLDetailsElement>(null);
  const [changed, setChanged] = useState(false);
  const tasks = useQuery({
    queryKey: [
      'task-invitation-scope',
      authority?.apiBase,
      authority?.authorityKey,
      view.actingPrincipal.id,
      scope,
      shareId,
    ],
    queryFn: async ({ signal }) => {
      if (!authority) throw new Error('Station access unavailable');
      const published = await listProjectSharedTasks(
        authority.apiBase,
        scope.localProjectSlug,
        { requestScope: authority, signal },
      );
      if (
        !published.every(({ project }) => sameProject(scope, project)) ||
        !published.some((task) => task.shareId === shareId)
      )
        throw new Error('The publication changed.');
      return published;
    },
    retry: false,
    // This check precedes a write. Never resume an old submission on reconnect.
    networkMode: 'always',
    // A cancelled refetch can resolve to the previous array. Keep fresh reads distinct.
    structuralSharing: false,
    gcTime: 0,
  });
  if (tasks.isPending) return <SkeletonBlock label="Checking shared Tasks" />;
  const failure = tasks.isError ? (
    <ErrorState
      variant="compact"
      title="Couldn’t confirm which Tasks are shared"
      action={
        <Button pending={tasks.isFetching} onClick={() => void tasks.refetch()}>
          Check again
        </Button>
      }
    />
  ) : null;
  if (!tasks.data) return failure;

  const reviewed = tasks.data;
  async function recheckPublications() {
    if (tasks.isError || tasks.isFetching) return false;
    const result = await tasks
      .refetch({ throwOnError: true })
      .catch(() => null);
    if (
      !publishedList.current ||
      !result?.isSuccess ||
      result.data === reviewed
    )
      return false;
    const current = new Map(
      result.data.map(({ shareId: id, task }) => [id, task.title]),
    );
    if (
      reviewed.length === current.size &&
      reviewed.every(({ shareId: id, task }) => current.get(id) === task.title)
    )
      return true;
    setChanged(true);
    publishedList.current.open = true;
    return false;
  }
  const members = view.members.filter((member) => member.status === 'active');
  return (
    <>
      {failure}
      {!failure && (
        <div className="invitation-scope">
          {changed && (
            <p role="status">
              Published Tasks changed. Review the list before creating the
              invitation.
            </p>
          )}
          <details ref={publishedList}>
            <summary>
              <ChecklistGlyph />
              {tasks.data.length} published{' '}
              {tasks.data.length === 1 ? 'Task' : 'Tasks'}
              <ArrowDownGlyph />
            </summary>
            <ul aria-label="Published Tasks">
              {tasks.data.map(({ task, shareId: id }) => (
                <li key={id}>
                  <bdi>{task.title}</bdi>
                  {id === shareId && <small>Link opens here</small>}
                </li>
              ))}
            </ul>
          </details>
          <details>
            <summary>
              <PeopleGlyph />
              {members.length} current{' '}
              {members.length === 1 ? 'member' : 'members'}
              <ArrowDownGlyph />
            </summary>
            <CurrentProjectMembers members={members} />
          </details>
        </div>
      )}
      {children({
        blocked: tasks.isFetching || tasks.isError,
        confirm: recheckPublications,
      })}
    </>
  );
}

export function CurrentProjectMembers({
  members,
}: {
  members: readonly Pick<ProjectMemberView, 'principal' | 'role'>[];
}) {
  return (
    <ul aria-label="Current Project members">
      {members.map((member) => (
        <li key={member.principal.id}>
          <bdi>{member.principal.display}</bdi>
          <small>{ROLE_NAMES[member.role]}</small>
        </li>
      ))}
    </ul>
  );
}
