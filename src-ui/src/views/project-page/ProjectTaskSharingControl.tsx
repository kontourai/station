import './ProjectTaskSharingControl.css';
import type {
  ProjectSharedTaskPublication,
  ProjectSharedTaskPublicationExpectation,
  ProjectSharedTaskSummary,
  ProjectTaskShareReview,
} from '@kontourai/station-contracts/project-shared-task';
import {
  StationHttpError,
  StationRequestAuthorityError,
} from '@kontourai/station-sdk/client';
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
import { type ReactNode, useId, useRef, useState } from 'react';
import { AnchoredMenu } from '../../components/AnchoredMenu';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import {
  CopyGlyph,
  LockGlyph,
  PeopleGlyph,
} from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { SkeletonBlock } from '../../components/state';
import '../../components/InlineLink.css';
import { WriteOutcome } from '../../components/WriteOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { copyToClipboard } from '../../lib/clipboard';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import {
  AccessSection,
  SharingAddressAction,
} from '../project-settings/AccessSection';
import type { TaskAudienceProps } from './TaskAudienceDialog';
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
  const sharingTrigger = useRef<HTMLButtonElement>(null);
  const [reviewing, setReviewing] = useState(false);
  const [invitingShare, setInvitingShare] = useState<string>();
  const [reasonOpen, setReasonOpen] = useState(false);
  const reasonId = useId();
  const reasonButton = useRef<HTMLButtonElement>(null);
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
  const missing =
    query.error instanceof StationHttpError && query.error.status === 404;
  const checkSetup = Boolean(authority && projectId && missing);
  const enablement = useProjectSharingEnablement(slug, authority, checkSetup);
  const canEnable =
    enablement.data?.enable === 'direct' ||
    enablement.data?.enable === 'operator-passkey';
  const readAccess =
    checkSetup && enablement.data?.enable === 'operator-sign-in';
  const access = useProjectAccess(
    slug,
    readAccess ? authority : undefined,
  ).query;
  const change = useConfirmedWrite<{
    publication: ProjectSharedTaskPublication;
    review?: ProjectTaskShareReview;
  }>({
    async write({ publication: input, review }) {
      if (!authority?.isCurrent())
        throw new Error('The Station connection changed.');
      const expected = { ...expectation(input), ...(review ? { review } : {}) };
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
    async readBack({ publication: input }) {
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
      return error instanceof StationHttpError &&
        (error.persisted === false ||
          error.status === 400 ||
          error.status === 404)
        ? { said: 'Station refused the sharing change.', retryable: false }
        : undefined;
    },
  });
  function surface(trigger: string, body: ReactNode, description?: string) {
    if (!compact) return body;
    return (
      <>
        <Button
          ref={sharingTrigger}
          aria-haspopup="dialog"
          aria-description={description}
          onClick={() => setReviewing(true)}
        >
          {publication?.kind === 'unshared' && <LockGlyph />}
          {publication?.kind === 'shared' && <PeopleGlyph />}
          {trigger}
        </Button>
        {reviewing && (
          <Dialog
            title="Task sharing"
            closeLabel="Close Task sharing"
            onClose={() => {
              setReviewing(false);
            }}
          >
            {body}
          </Dialog>
        )}
      </>
    );
  }
  if (checkSetup && authority?.isCurrent() && projectId && canEnable) {
    return surface(
      'Share',
      <div className="task-sharing">
        <AccessSection
          slug={slug}
          projectId={projectId}
          onSharingEnabled={query.refetch}
        />
      </div>,
    );
  }
  const availability = shareAvailability({
    pending: Boolean(
      authority &&
        projectId &&
        (query.isPending ||
          (readAccess && access.isPending) ||
          (checkSetup && enablement.isPending)),
    ),
    enablement: checkSetup ? enablement.data : undefined,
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
  const denied =
    query.error instanceof StationRequestAuthorityError ||
    (query.error instanceof StationHttpError &&
      (query.error.status === 401 || query.error.status === 403));
  if (
    !authority?.isCurrent() ||
    !projectId ||
    denied ||
    availability.kind === 'hidden'
  )
    return null;
  if (!compact && missing && !readAccess) return null;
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
      >
        <Button
          ref={reasonButton}
          aria-disabled="true"
          aria-controls={reasonOpen ? reasonId : undefined}
          aria-description={reason}
          aria-expanded={reasonOpen}
          onFocus={() => setReasonOpen(true)}
          onClick={() => setReasonOpen(true)}
        >
          {compact ? 'Share' : 'Share Task'}
        </Button>
        <AnchoredMenu
          id={reasonId}
          className="task-room-share__popover"
          label="Why sharing is unavailable"
          role="group"
          open={reasonOpen}
          inline
          anchorRef={reasonButton}
          placement="end"
          layer="--layer-popover"
          focusOnOpen={false}
          onClose={() => setReasonOpen(false)}
          onEscape={() => {
            reasonButton.current?.focus();
            setReasonOpen(false);
          }}
        >
          <p>{reason}</p>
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
                if (compact) setReviewing(true);
                void query.refetch();
                if (readAccess) void access.refetch();
                if (checkSetup) void enablement.refetch();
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
        </AnchoredMenu>
      </fieldset>
    );
  }
  const expected = expectation(publication);
  const shared = publication.kind === 'shared';
  const publish = async (review?: ProjectTaskShareReview) => {
    await change.run({ publication, review });
  };

  const invite = publication.kind === 'shared' && (
    <Button
      variant="primary"
      onClick={() => {
        setReviewing(false);
        setInvitingShare(publication.publication.shareId);
      }}
    >
      <PeopleGlyph /> Invite
    </Button>
  );
  const content = (
    <div className="task-sharing" aria-live="polite">
      <div className="task-sharing__scope">
        <strong>
          {shared
            ? 'Shared with Project viewers'
            : 'Not shared with Project viewers'}
        </strong>
        <p>
          Project members can read the brief and all past and future messages
          from people. {!shared && 'Check for sensitive text before sharing.'}
        </p>
        <details>
          <summary>What stays private?</summary>
          <p>
            Your private Sessions, tool events and attachment details stay
            hidden.
          </p>
        </details>
      </div>
      {publication.kind === 'shared' &&
        (compact ? (
          <MemberLink
            key={publication.publication.shareId}
            publication={publication.publication}
            invite={invite}
          />
        ) : (
          invite
        ))}
      {shared && (
        <p className="task-sharing__removal">
          Revoking hides this Task. Project membership stays the same.
        </p>
      )}
      {!shared && reviewAudience ? (
        <ReviewTaskAudience
          key={JSON.stringify([expected.project, task.title])}
          authority={authority}
          expected={expected}
          title={task.title}
          pending={change.pending}
          publish={publish}
        />
      ) : (
        <Button
          variant={shared ? 'danger' : 'primary'}
          pending={change.pending}
          onClick={() => void publish()}
        >
          {shared ? 'Revoke sharing' : 'Share Task'}
        </Button>
      )}
      <WriteOutcome
        state={change.state}
        onCheck={() => void change.check()}
        onRetry={() => void change.retry()}
      />
    </div>
  );
  return (
    <>
      {surface(
        shared ? 'Shared' : 'Share',
        content,
        shared ? 'Shared with Project viewers' : 'Private Task',
      )}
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

// Only mounted in the open review. Personal Tasks and the closed header
// never request an administration view just to construct a link.
function MemberLink({
  publication,
  invite,
}: {
  publication: ProjectSharedTaskSummary;
  invite: ReactNode;
}) {
  const authority = useHostRequestAuthorityScope();
  const { project, shareId } = publication;
  const { query } = useProjectAccess(project.localProjectSlug, authority);
  const [copied, setCopied] = useState<{ href: string; ok: boolean }>();
  if (!authority?.isCurrent() || !query.isSuccess) return invite;
  const { scope, invitationOrigin } = query.data;
  if (
    !invitationOrigin ||
    !URL.canParse('/account', invitationOrigin) ||
    scope.stationId !== project.stationId ||
    scope.localProjectId !== project.localProjectId ||
    scope.localProjectSlug !== project.localProjectSlug ||
    scope.portableProjectId !== project.portableProjectId
  )
    return invite;
  const url = new URL('/account', invitationOrigin);
  if (
    url.origin !== invitationOrigin ||
    !['http:', 'https:'].includes(url.protocol)
  )
    return invite;
  url.hash = new URLSearchParams({
    project: project.localProjectId,
    share: shareId,
  }).toString();
  const href = url.href;
  const local = isLoopbackOrigin(url.origin);
  return (
    <div className="task-sharing__member-link">
      <p>Copy a link for existing members or invite someone to the Project.</p>
      {local && <SharingAddressAction />}
      <ResponsiveSurfaceActions className="task-sharing__actions">
        <Button
          onClick={async () => {
            if (!authority.isCurrent()) return;
            const ok = await copyToClipboard(href);
            if (authority.isCurrent()) setCopied({ href, ok });
          }}
        >
          <CopyGlyph /> Copy link
        </Button>
        {invite}
      </ResponsiveSurfaceActions>
      {copied?.href === href &&
        (copied.ok ? (
          <p role="status">Member link copied.</p>
        ) : (
          <label>
            Copy member link manually
            <input
              readOnly
              value={href}
              onFocus={(event) => event.target.select()}
            />
          </label>
        ))}
    </div>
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
