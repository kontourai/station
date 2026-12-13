import {
  type ProjectSharedTaskPublicationExpectation,
  type ProjectTaskShareReview,
  projectTaskShareReview,
} from '@kontourai/station-contracts/project-shared-task';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { getProjectAccess } from '@kontourai/station-sdk/project-access';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import {
  CurrentProjectMembers,
  sameProject,
} from '../../components/people/InvitationScope';
import { ErrorState, SkeletonBlock } from '../../components/state';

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
