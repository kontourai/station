import './ProjectTaskSharingControl.css';
import type {
  ProjectSharedTaskPublication,
  ProjectSharedTaskPublicationExpectation,
  ProjectSharedTaskSummary,
  ProjectTaskShareExpectation,
  ProjectTaskShareReview,
} from '@kontourai/station-contracts/project-shared-task';
import {
  StationHttpError,
  StationRequestAuthorityError,
} from '@kontourai/station-sdk/client';
import {
  useProjectAccess,
  useProjectSharingEnablement,
} from '@kontourai/station-sdk/project-access';
import {
  getProjectSharedTaskPublication,
  shareProjectTask,
  unshareProjectTask,
} from '@kontourai/station-sdk/project-shared-tasks';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import {
  CopyGlyph,
  LockGlyph,
  PeopleGlyph,
} from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { copyToClipboard } from '../../lib/clipboard';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  AccessSection,
  SharingAddressAction,
} from '../project-settings/AccessSection';
import type { TaskAudienceProps } from './TaskAudienceDialog';

interface SharingProps {
  slug: string;
  compact?: boolean;
  projectId?: string;
  task: { id: string; createdAt: string; title: string };
}

export function ProjectTaskSharingControl(props: SharingProps) {
  const { slug, projectId, task } = props;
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
      {...props}
      key={identity}
      authority={authority}
    />
  );
}

function ProjectTaskSharingControlInner({
  authority,
  slug,
  projectId,
  task,
  compact = false,
}: SharingProps & {
  authority: ReturnType<typeof useHostRequestAuthorityScope>;
}) {
  useDecisionSurface('task-sharing');
  const client = useQueryClient();
  const reviewAudience = useSurfaceVisibilityFlags().has('task-collaboration');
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
  // A missing publication alone says nothing about Project access. Ask only
  // about the caller here. Opening Share separately verifies the Project.
  const checkSetup = Boolean(
    compact &&
      authority &&
      projectId &&
      query.error instanceof StationHttpError &&
      query.error.status === 404,
  );
  const setup = useProjectSharingEnablement(slug, authority, checkSetup);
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
              setNotice(undefined);
            }}
          >
            {body}
          </Dialog>
        )}
      </>
    );
  }
  if (
    checkSetup &&
    authority?.isCurrent() &&
    projectId &&
    setup.isSuccess &&
    (setup.data.enable === 'direct' || setup.data.enable === 'operator-passkey')
  ) {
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
  if (compact && reviewing && query.isPending)
    return surface('Share', <SkeletonBlock label="Checking Task sharing" />);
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
          pending={mutation.isPending}
          publish={change}
        />
      ) : (
        <Button
          variant={shared ? 'danger' : 'primary'}
          pending={mutation.isPending}
          onClick={() => void change()}
        >
          {shared ? 'Revoke sharing' : 'Share Task'}
        </Button>
      )}
      {notice ? <p>{notice}</p> : null}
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
