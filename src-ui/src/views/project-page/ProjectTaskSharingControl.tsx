import {
  type ProjectSharedTaskPublication,
  type ProjectSharedTaskPublicationExpectation,
  type ProjectTaskShareExpectation,
  type ProjectTaskShareReview,
} from '@kontourai/station-contracts/project-shared-task';
import {
  StationHttpError,
  StationRequestAuthorityError,
} from '@kontourai/station-sdk/client';
import {
  getProjectSharedTaskPublication,
  shareProjectTask,
  unshareProjectTask,
} from '@kontourai/station-sdk/project-shared-tasks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { userFacingErrorMessage } from '../../utils/errorText';
import { AccessSection } from '../project-settings/AccessSection';
import type { TaskAudienceProps } from './TaskAudienceDialog';

export function ProjectTaskSharingControl({
  slug,
  projectId,
  task,
  compact = false,
}: {
  slug: string;
  compact?: boolean;
  projectId?: string;
  task: { id: string; createdAt: string; title: string };
}) {
  const authority = useHostRequestAuthorityScope();
  const identity = [
    authority?.apiBase ?? 'unavailable',
    authority?.authorityKey ?? 'unavailable',
    projectId ?? 'unavailable',
    slug,
    task.id,
    task.createdAt,
  ].join('\u0000');
  return (
    <ProjectTaskSharingControlInner
      key={identity}
      authority={authority}
      slug={slug}
      projectId={projectId}
      task={task}
      compact={compact}
    />
  );
}

function ProjectTaskSharingControlInner({
  authority,
  slug,
  projectId,
  task,
  compact,
}: {
  authority: ReturnType<typeof useHostRequestAuthorityScope>;
  compact: boolean;
  slug: string;
  projectId?: string;
  task: { id: string; createdAt: string; title: string };
}) {
  useDecisionSurface('task-sharing');
  const client = useQueryClient();
  const reviewAudience = useSurfaceVisibilityFlags().has('task-collaboration');
  const [invitingShare, setInvitingShare] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const key = [
    'project-shared-task-publication',
    authority?.apiBase ?? 'unavailable',
    authority?.authorityKey ?? 'unavailable',
    projectId ?? 'unavailable',
    slug,
    task.id,
    task.createdAt,
  ] as const;
  const query = useQuery({
    queryKey: key,
    enabled: Boolean(authority && projectId),
    retry: false,
    queryFn: ({ signal }) => {
      if (!authority || !projectId)
        throw new Error('Current Station authority is unavailable.');
      return getProjectSharedTaskPublication(authority.apiBase, slug, task.id, {
        requestScope: authority,
        signal,
      });
    },
  });
  const mutation = useMutation({
    // A confirmation must not turn into a queued share after reconnect.
    networkMode: 'always',
    retry: false,
    mutationFn: async (input: {
      authority: NonNullable<typeof authority>;
      slug: string;
      queryKey: typeof key;
      expected: ProjectTaskShareExpectation;
      shareId?: string;
    }) =>
      input.shareId
        ? unshareProjectTask(
            input.authority.apiBase,
            input.slug,
            input.shareId,
            input.expected,
            { requestScope: input.authority },
          )
        : shareProjectTask(
            input.authority.apiBase,
            input.slug,
            input.expected,
            {
              requestScope: input.authority,
            },
          ),
    onSettled: async (_data, _error, input) => {
      await client.invalidateQueries({ queryKey: input.queryKey });
    },
  });
  const publication = currentPublication(
    query.data,
    projectId ?? '',
    slug,
    task,
  );
  const readDenied =
    query.error instanceof StationRequestAuthorityError ||
    (query.error instanceof StationHttpError &&
      [401, 403, 404].includes(query.error.status));
  if (authority && projectId && query.isError && !readDenied) {
    const failure = (
      <ErrorState
        variant="compact"
        title="Unable to check Task sharing"
        description={userFacingErrorMessage(query.error)}
        action={
          <Button
            pending={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Retry
          </Button>
        }
      />
    );
    return compact ? (
      <details className="task-room-share">
        <summary>Sharing unavailable</summary>
        {failure}
      </details>
    ) : (
      failure
    );
  }
  if (
    !authority ||
    !projectId ||
    query.isPending ||
    query.isError ||
    !publication
  )
    return compact ? (
      <span
        title={
          query.isPending
            ? 'Checking sharing…'
            : 'Task sharing is unavailable here'
        }
      >
        <Button
          disabled
          aria-label="Share"
          aria-description={
            query.isPending
              ? 'Checking sharing'
              : 'Task sharing is unavailable here'
          }
        >
          Share
        </Button>
      </span>
    ) : null;
  const expected = expectation(publication);
  const shared = publication.kind === 'shared';
  const capturedAuthority = authority;
  const capturedPublication = publication;

  async function change(review?: ProjectTaskShareReview) {
    setNotice(undefined);
    try {
      await mutation.mutateAsync({
        authority: { ...capturedAuthority },
        slug,
        queryKey: key,
        expected: structuredClone(review ? { ...expected, review } : expected),
        ...(capturedPublication.kind === 'shared'
          ? { shareId: capturedPublication.publication.shareId }
          : {}),
      });
      setNotice(
        shared ? 'Task sharing revoked.' : 'Task shared with Project viewers.',
      );
    } catch (cause) {
      setNotice(
        review
          ? 'Couldn’t confirm sharing. Check the Task and review the audience again before retrying.'
          : `Sharing state changed or could not be updated. ${userFacingErrorMessage(cause)}`,
      );
    }
  }

  const content = (
    <div className="project-page__task-sharing" aria-live="polite">
      <strong>
        {shared
          ? 'Shared with Project viewers'
          : 'Not shared with Project viewers'}
      </strong>
      <p>
        Project members can read the brief and all past and future messages from
        people. Check for sensitive text before sharing.
      </p>
      <details>
        <summary>What stays private?</summary>
        <p>
          Your private Sessions, tool events and attachment details stay hidden.
        </p>
      </details>
      {publication.kind === 'shared' && (
        <>
          <Button
            variant="primary"
            onClick={() => setInvitingShare(publication.publication.shareId)}
          >
            Invite a teammate
          </Button>
          {invitingShare === publication.publication.shareId && (
            <Dialog
              title={publication.publication.task.title}
              subtitle="The link opens this Task. Access covers the Project."
              closeLabel="Close invitation"
              onClose={() => setInvitingShare(undefined)}
            >
              <AccessSection
                slug={slug}
                projectId={publication.publication.project.localProjectId}
                allowEnableSharing={false}
                invitationShareId={invitingShare}
              />
            </Dialog>
          )}
        </>
      )}
      {!shared && reviewAudience ? (
        <ReviewTaskAudience
          key={JSON.stringify([expected.project, task.title])}
          authority={authority}
          expected={expected}
          title={task.title}
          pending={mutation.isPending}
          publish={change}
        />
      ) : (
        <Button
          variant={shared ? 'secondary' : 'primary'}
          pending={mutation.isPending}
          onClick={() => void change()}
        >
          {shared ? 'Revoke sharing' : 'Share Task'}
        </Button>
      )}
      {notice ? <p>{notice}</p> : null}
    </div>
  );
  return compact ? (
    <details className="task-room-share">
      <summary>{shared ? 'Shared with Project' : 'Share · Private'}</summary>
      {content}
    </details>
  ) : (
    content
  );
}

function currentPublication(
  publication: ProjectSharedTaskPublication | undefined,
  projectId: string,
  slug: string,
  task: { id: string; createdAt: string },
) {
  if (!publication) return undefined;
  const project =
    publication.kind === 'shared'
      ? publication.publication.project
      : publication.project;
  const publishedTask =
    publication.kind === 'shared'
      ? publication.publication.task
      : publication.task;
  return project.localProjectId === projectId &&
    project.localProjectSlug === slug &&
    publishedTask.id === task.id &&
    publishedTask.createdAt === task.createdAt
    ? publication
    : undefined;
}

function expectation(
  publication: ProjectSharedTaskPublication,
): ProjectSharedTaskPublicationExpectation {
  return publication.kind === 'shared'
    ? {
        project: publication.publication.project,
        task: {
          id: publication.publication.task.id,
          createdAt: publication.publication.task.createdAt,
        },
      }
    : { project: publication.project, task: publication.task };
}

const loadTaskAudienceDialog = () => import('./TaskAudienceDialog');

function ReviewTaskAudience(props: TaskAudienceProps) {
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
      {open && (
        <LazyBoundary
          load={loadTaskAudienceDialog}
          componentProps={{ ...props, close: () => setOpen(false) }}
          pending={<SkeletonBlock label="Loading audience review" />}
        />
      )}
    </>
  );
}
