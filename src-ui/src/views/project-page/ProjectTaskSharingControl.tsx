import type {
  ProjectSharedTaskPublication,
  ProjectSharedTaskPublicationExpectation,
} from '@kontourai/station-contracts/project-shared-task';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  projectAccessRefusal,
  useProjectAccess,
  useProjectSharingEnablement,
} from '@kontourai/station-sdk/project-access';
import {
  getProjectSharedTaskPublication,
  shareProjectTask,
  unshareProjectTask,
} from '@kontourai/station-sdk/project-shared-tasks';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import '../../components/InlineLink.css';
import { WriteOutcome } from '../../components/WriteOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { AccessSection } from '../project-settings/AccessSection';
import { shareAvailability } from './taskShareAvailability';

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
  const [invitingShare, setInvitingShare] = useState<string>();
  const [reasonOpen, setReasonOpen] = useState(false);
  const reasonId = useId();
  const reasonButton = useRef<HTMLButtonElement>(null);
  const access = useProjectAccess(slug, authority).query;
  const enablement = useProjectSharingEnablement(slug, authority);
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
  const publication = currentPublication(
    query.data,
    projectId ?? '',
    slug,
    task,
  );
  const shared = publication?.kind === 'shared';
  const change = useConfirmedWrite<ProjectSharedTaskPublication>({
    async write(input) {
      if (!authority?.isCurrent())
        throw new Error('The Station connection changed.');
      const expected = expectation(input);
      const options = { requestScope: authority };
      try {
        return await (input.kind === 'shared'
          ? unshareProjectTask(
              authority.apiBase,
              slug,
              input.publication.shareId,
              expected,
              options,
            )
          : shareProjectTask(authority.apiBase, slug, expected, options));
      } finally {
        void client.invalidateQueries({ queryKey: key });
      }
    },
    async readBack(input) {
      if (!authority?.isCurrent() || !projectId) return 'unknown';
      const read = await getProjectSharedTaskPublication(
        authority.apiBase,
        slug,
        task.id,
        { requestScope: authority },
      );
      const current = currentPublication(read, projectId, slug, task);
      return !current
        ? 'unknown'
        : current.kind !== input.kind
          ? 'applied'
          : 'absent';
    },
    refusal(error) {
      return error instanceof StationHttpError && error.persisted === false
        ? { said: 'Station refused the sharing change.', retryable: false }
        : undefined;
    },
  });
  const availability = shareAvailability({
    pending: Boolean(
      authority &&
        projectId &&
        (query.isPending || access.isPending || enablement.isPending),
    ),
    enablement: enablement.data,
    enablementStatus:
      enablement.error instanceof StationHttpError
        ? enablement.error.status
        : undefined,
    access: projectAccessRefusal(access.error),
    publication:
      publication && !query.isError
        ? 'loaded'
        : query.error instanceof StationHttpError && query.error.status === 404
          ? 'missing'
          : 'unavailable',
  });
  if (!authority || !projectId || availability.kind === 'hidden') return null;
  if (availability.kind === 'disabled' || !publication) {
    if (availability.kind !== 'disabled') return null;
    const { reason, fix } = availability;
    return (
      <fieldset
        className="task-room-share"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setReasonOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !reasonOpen) return;
          event.stopPropagation();
          reasonButton.current?.focus();
          setReasonOpen(false);
        }}
      >
        <Button
          ref={reasonButton}
          aria-disabled="true"
          aria-controls={`${reasonId}-popover`}
          aria-describedby={reasonId}
          aria-expanded={reasonOpen}
          onFocus={() => setReasonOpen(true)}
          onClick={() => setReasonOpen(true)}
        >
          {compact ? 'Share' : 'Share Task'}
        </Button>
        <section
          id={`${reasonId}-popover`}
          className="task-room-share__popover"
          aria-label="Why sharing is unavailable"
          hidden={!reasonOpen}
        >
          <p id={reasonId}>{reason}</p>
          {fix === 'sharing-settings' && (
            <a
              className="inline-link"
              href="/settings?view=system&highlight=project-sharing"
            >
              Sharing settings
            </a>
          )}
          {fix === 'project-people' && (
            <a
              className="inline-link"
              href={`/projects/${encodeURIComponent(slug)}/settings?section=people`}
            >
              Project settings › People
            </a>
          )}
          {fix === 'retry' && (
            <Button
              size="sm"
              onClick={() => {
                void query.refetch();
                void access.refetch();
                void enablement.refetch();
              }}
            >
              Retry
            </Button>
          )}
          {typeof fix === 'object' && (
            <a
              className="inline-link"
              href={fix.signInUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Sign in
            </a>
          )}
        </section>
      </fieldset>
    );
  }
  const content = (
    <div className="project-page__task-sharing" aria-live="polite">
      <strong>
        {shared
          ? 'Shared with Project viewers'
          : 'Not shared with Project viewers'}
      </strong>
      <p>
        Sharing exposes existing and future human room messages and the shared
        document verbatim to authorized Project viewers. Review them for paths,
        secrets, and other private text first. Structured tool events and
        attachment metadata are not included.
      </p>
      <Button
        pending={change.pending}
        onClick={() => void change.run(publication)}
      >
        {shared ? 'Revoke sharing' : 'Share Task'}
      </Button>
      {publication.kind === 'shared' && (
        <>
          <Button
            onClick={() => setInvitingShare(publication.publication.shareId)}
          >
            Invite a teammate
          </Button>
          {invitingShare === publication.publication.shareId && (
            <Dialog
              title={publication.publication.task.title}
              subtitle="Invite them to this Project. Their link opens this Task."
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
      <WriteOutcome
        state={change.state}
        onCheck={() => void change.check()}
        onRetry={() => void change.retry()}
      />
    </div>
  );
  return compact ? (
    <details className="task-room-share">
      <summary>Share</summary>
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
