import type {
  ProjectAccessAdministrationView,
  ProjectMembershipScope,
  ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';
import {
  type ProjectSharedTaskPublicationExpectation,
  type ProjectTaskShareReview,
  projectTaskShareReview,
} from '@kontourai/station-contracts/project-shared-task';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { getProjectAccess } from '@kontourai/station-sdk/project-access';
import { listProjectSharedTasks } from '@kontourai/station-sdk/project-shared-tasks';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { ArrowDownGlyph, ChecklistGlyph, PeopleGlyph } from '../icons/Glyph';
import { ErrorState, SkeletonBlock } from '../state';
import { ROLE_NAMES } from './projectRoles';

function sameProject(a: ProjectMembershipScope, b: ProjectMembershipScope) {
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

function CurrentProjectMembers({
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

interface AudienceProps {
  authority: ApiRequestScope;
  expected: ProjectSharedTaskPublicationExpectation;
  title: string;
  pending: boolean;
  publish(review: ProjectTaskShareReview): Promise<void>;
}

export function ReviewTaskAudience(props: AudienceProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="primary"
        pending={props.pending}
        onClick={() => setOpen(true)}
      >
        Review audience
      </Button>
      {open && <TaskAudienceDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function TaskAudienceDialog({
  authority,
  expected,
  title,
  pending,
  publish,
  close,
}: AudienceProps & { close(): void }) {
  const { project } = expected;
  const audience = useQuery({
    queryKey: [
      'task-sharing-audience',
      authority.apiBase,
      authority.authorityKey,
      expected,
      title,
    ],
    queryFn: async ({ signal }) => {
      const access = await getProjectAccess(
        authority.apiBase,
        project.localProjectSlug,
        { requestScope: authority, signal },
      );
      const { scope, members } = access;
      if (!sameProject(scope, project)) throw new Error('The Project changed.');
      const review = projectTaskShareReview(title, access);
      const viewerIds = new Set(review.viewers.map(({ id }) => id));
      return {
        review,
        viewers: members
          .filter(({ principal }) => viewerIds.has(principal.id))
          .map(({ principal, role }) => ({ principal, role })),
      };
    },
    // The operator confirms the displayed snapshot. The host rechecks it.
    networkMode: 'always',
    staleTime: Infinity,
    refetchOnMount: 'always',
    gcTime: 0,
    retry: false,
  });
  async function publishReviewedTask() {
    if (!audience.isSuccess || pending || audience.isFetching) return;
    await publish(audience.data.review);
    close();
  }
  const ready = audience.isSuccess && !audience.isFetching;
  return (
    <Dialog
      title="Review audience"
      subtitle={title}
      closeLabel="Close audience review"
      onClose={() => {
        if (!pending) close();
      }}
      footer={
        <Button
          variant="primary"
          pending={pending}
          disabled={!ready || pending}
          onClick={() => void publishReviewedTask()}
        >
          Share Task
        </Button>
      }
    >
      <div className="content-stack">
        <p>
          Everyone who can view <bdi>{project.localProjectSlug}</bdi>, including
          people who join later, can read the Task title, status and brief.
        </p>
        <p>
          They can also read all past and future messages from people. Check for
          sensitive text before sharing.
        </p>
        <p>
          Your private Sessions, tool events and attachment details stay hidden.
        </p>
        {audience.isError ? (
          <ErrorState
            variant="compact"
            title="Couldn’t confirm the audience"
            description="Check your access to the Project’s member list and try again."
            action={
              <Button
                pending={audience.isFetching}
                onClick={() => void audience.refetch()}
              >
                Check again
              </Button>
            }
          />
        ) : audience.data ? (
          <>
            {audience.data.review.pendingInvitationIds.length > 0 && (
              <p>
                Pending Project invitations (
                {audience.data.review.pendingInvitationIds.length}) also give
                access once accepted.
              </p>
            )}
            <strong>
              Current Project members ({audience.data.viewers.length})
            </strong>
            <div className="invitation-scope">
              <CurrentProjectMembers members={audience.data.viewers} />
            </div>
          </>
        ) : (
          <SkeletonBlock label="Checking Project members" />
        )}
      </div>
    </Dialog>
  );
}
