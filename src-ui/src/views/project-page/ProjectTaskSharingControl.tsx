import type {
  ProjectSharedTaskPublication,
  ProjectSharedTaskPublicationExpectation,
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
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ErrorState } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { userFacingErrorMessage } from '../../utils/errorText';
import { AccessSection } from '../project-settings/AccessSection';

export function ProjectTaskSharingControl({
  slug,
  projectId,
  task,
  compact = false,
}: {
  slug: string;
  compact?: boolean;
  projectId?: string;
  task: { id: string; createdAt: string };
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
  task: { id: string; createdAt: string };
}) {
  useDecisionSurface('task-sharing');
  const client = useQueryClient();
  const sharingTrigger = useRef<HTMLButtonElement>(null);
  const [reviewing, setReviewing] = useState(false);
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
    mutationFn: async (input: {
      authority: NonNullable<typeof authority>;
      slug: string;
      queryKey: typeof key;
      expected: ProjectSharedTaskPublicationExpectation;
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
  function surface(trigger: string, body: ReactNode) {
    if (!compact) return body;
    return (
      <>
        <Button
          ref={sharingTrigger}
          aria-haspopup="dialog"
          onClick={() => setReviewing(true)}
        >
          {trigger}
        </Button>
        {reviewing && (
          <Dialog
            title="Task sharing"
            closeLabel="Close Task sharing"
            onClose={() => setReviewing(false)}
          >
            {body}
          </Dialog>
        )}
      </>
    );
  }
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
    return surface('Sharing unavailable', failure);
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

  async function change() {
    setNotice(undefined);
    try {
      await mutation.mutateAsync({
        authority: { ...capturedAuthority },
        slug,
        queryKey: key,
        expected: structuredClone(expected),
        ...(capturedPublication.kind === 'shared'
          ? { shareId: capturedPublication.publication.shareId }
          : {}),
      });
      setNotice(
        shared ? 'Task sharing revoked.' : 'Task shared with Project viewers.',
      );
    } catch (cause) {
      setNotice(
        `Sharing state changed or could not be updated. ${userFacingErrorMessage(cause)}`,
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
        people.{' '}
        {shared
          ? 'Revoking stops access to this Task. Project membership stays the same.'
          : 'Check for sensitive text before sharing.'}
      </p>
      <details>
        <summary>What stays private?</summary>
        <p>
          Your private Sessions, tool events and attachment details stay hidden.
        </p>
      </details>
      {publication.kind === 'shared' && (
        <Button
          variant="primary"
          onClick={() => {
            setReviewing(false);
            setInvitingShare(publication.publication.shareId);
          }}
        >
          Invite a teammate
        </Button>
      )}
      <Button
        variant={shared ? 'secondary' : 'primary'}
        pending={mutation.isPending}
        onClick={() => void change()}
      >
        {shared ? 'Revoke sharing' : 'Share Task'}
      </Button>
      {notice ? <p>{notice}</p> : null}
    </div>
  );
  return (
    <>
      {surface(shared ? 'Shared with Project' : 'Share · Private', content)}
      {publication.kind === 'shared' &&
        invitingShare === publication.publication.shareId && (
          <Dialog
            title={publication.publication.task.title}
            subtitle="The link opens this Task. Access covers the Project."
            returnFocusTarget={sharingTrigger.current}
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
