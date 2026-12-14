import './TaskAudienceDialog.css';
import {
  type ProjectSharedTaskPublicationExpectation,
  type ProjectTaskShareReview,
  projectTaskShareReview,
} from '@kontourai/station-contracts/project-shared-task';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { getProjectAccess } from '@kontourai/station-sdk/project-access';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { useOptionalConversationConnection } from '../../components/conversation/ConversationConnectionContext';
import { Dialog } from '../../components/Dialog';
import {
  LockGlyph,
  MessageGlyph,
  PeopleGlyph,
} from '../../components/icons/Glyph';
import {
  CurrentProjectMembers,
  sameProject,
} from '../../components/people/InvitationScope';
import { ErrorState, SkeletonBlock } from '../../components/state';
import {
  type ProjectMetadata,
  useScopedProjectsQuery,
} from '../../contexts/ProjectsContext';

export interface TaskAudienceProps {
  authority: ApiRequestScope;
  expected: ProjectSharedTaskPublicationExpectation;
  title: string;
  pending: boolean;
  publish(review: ProjectTaskShareReview): Promise<void>;
}

export default function TaskAudienceDialog({
  authority,
  expected,
  title,
  pending,
  publish,
  close,
}: TaskAudienceProps & { close(): void }) {
  const { project } = expected;
  // The label comes from the host's existing catalogue. Only the fresh access
  // response below can establish the audience for publication.
  const target = useOptionalConversationConnection()?.station;
  const catalogue = useScopedProjectsQuery({ enabled: false });
  const projectName =
    (!target || target.routeKind === 'host') &&
    catalogue.isSuccess &&
    !catalogue.isPlaceholderData
      ? catalogue.data
          ?.find(
            (entry: ProjectMetadata) =>
              entry.id === project.localProjectId &&
              entry.slug === project.localProjectSlug,
          )
          ?.name.trim()
      : undefined;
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
  const invitations = audience.data?.review.pendingInvitationIds.length ?? 0;
  const ready = audience.isSuccess && !audience.isFetching;
  return (
    <Dialog
      title="Review audience"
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
        <div className="task-audience__title">
          <bdi>{title}</bdi>
        </div>
        <div className="task-audience__row">
          <PeopleGlyph />
          <div>
            <strong>
              <bdi>{projectName || project.localProjectSlug}</bdi>
            </strong>
            <p>
              Everyone with Project access, including people who join later.
            </p>
          </div>
        </div>
        <div className="task-audience__row">
          <MessageGlyph />
          <div>
            <strong>Shared</strong>
            <p>
              Title, status, brief and all past and future messages from people.
              Check for sensitive text before sharing.
            </p>
          </div>
        </div>
        <div className="task-audience__row">
          <LockGlyph />
          <div>
            <strong>Stays private</strong>
            <p>Sessions, tool events and attachment details.</p>
          </div>
        </div>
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
            <strong>Current members ({audience.data.viewers.length})</strong>
            {invitations > 0 && (
              <p>
                {invitations}{' '}
                {invitations === 1
                  ? 'pending invitation grants'
                  : 'pending invitations grant'}{' '}
                access once accepted.
              </p>
            )}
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
