import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import './project-access.css';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import {
  getProjectSharingStepUpStatus,
  type ProjectAccessCommand,
  type ProjectSharingStepUp,
  projectAccessRefusal,
  useProjectAccess,
  useProjectSharingEnablement,
} from '@kontourai/station-sdk/project-access';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import {
  AccountIdentityConflict,
  isAccountIdentityConflict,
} from '../../components/AccountIdentityConflict';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { useInvitationRoutes } from '../../components/people/InvitationRoutes';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { AccessPanelView } from './AccessPanelView';
import {
  ENABLE_SHARING_FORBIDDEN,
  projectAccessErrorMessage,
} from './projectAccessErrorText';

const STEP_UP_OUTCOMES = {
  denied: 'Cancelled. Nothing was applied.',
  expired: 'The review expired. Nothing was applied.',
  target_changed: 'This changed since you asked. Nothing was applied.',
  session_ended: 'Your operator session ended. Nothing was applied.',
  unavailable: 'The review status is unavailable. Refresh access to check.',
} as const;

export function AccessSection({
  slug,
  projectId,
  allowEnableSharing = true,
  writeDisabledReason,
  invitationShareId,
  onSharingEnabled,
}: {
  slug: string;
  projectId: string;
  allowEnableSharing?: boolean;
  writeDisabledReason?: string;
  invitationShareId?: string;
  onSharingEnabled?: () => void;
}) {
  const authority = useHostRequestAuthorityScope();
  return (
    <AccessPanel
      key={`${slug}:${authority?.apiBase}:${authority?.authorityKey}`}
      slug={slug}
      projectId={projectId}
      authority={authority}
      allowEnableSharing={allowEnableSharing}
      invitationShareId={invitationShareId}
      onSharingEnabled={onSharingEnabled}
      writeDisabledReason={writeDisabledReason}
    />
  );
}

function useSharingSetup() {
  const { navigate } = useNavigationActions();
  const authority = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery(
    authority?.apiBase,
    undefined,
    authority,
  );
  const needsPreview =
    Array.isArray(previews.data) &&
    previews.data.some(
      (item) => item.id === 'project-sharing-setting' && !item.enabled,
    );
  return {
    pending: previews.isPending,
    needsPreview,
    open: () =>
      navigate(
        '/settings',
        needsPreview
          ? { view: 'feature-previews', highlight: 'feature-previews' }
          : { view: 'system' },
      ),
  };
}

export function SharingAddressAction() {
  const setup = useSharingSetup();
  return (
    <div className="project-access__local">
      <div>
        <strong>{`${currentDeviceNoun().stationComputerStart} only`}</strong>
        <p>
          {setup.needsPreview
            ? 'Enable Project sharing setting to change the sign-in address.'
            : 'Change the sign-in address for remote guests.'}
        </p>
      </div>
      <Button
        variant="ghost"
        tone="link"
        disabled={setup.pending}
        onClick={setup.open}
      >
        {setup.needsPreview ? 'Feature previews' : 'Sign-in address'}
      </Button>
    </div>
  );
}

function StationSharingActions({ refresh }: { refresh?: ReactNode }) {
  const { navigate } = useNavigationActions();
  const setup = useSharingSetup();
  return (
    <ResponsiveSurfaceActions className="project-access__setup-actions">
      <Button
        variant="ghost"
        tone="link"
        disabled={setup.pending}
        onClick={setup.open}
      >
        {setup.needsPreview ? 'Feature previews' : 'Sharing setup'}
      </Button>
      {refresh ?? (
        <Button onClick={() => navigate(INBOX_PATH)}>Browser requests</Button>
      )}
    </ResponsiveSurfaceActions>
  );
}

/** The section frame for every state that has no administration view to show. */
function AccessFrame({ children }: { children: ReactNode }) {
  return (
    <PageSection
      id="section-access"
      className="project-access"
      title="People and access"
    >
      {children}
    </PageSection>
  );
}

function AccessPanel({
  slug,
  projectId,
  authority,
  allowEnableSharing,
  writeDisabledReason,
  invitationShareId,
  onSharingEnabled,
}: {
  slug: string;
  projectId: string;
  authority?: ApiRequestScope;
  allowEnableSharing: boolean;
  writeDisabledReason?: string;
  invitationShareId?: string;
  onSharingEnabled?: () => void;
}) {
  const { query, mutation, change } = useProjectAccess(slug, authority);
  const routes = useInvitationRoutes(
    authority,
    query.data?.scope.stationId,
    writeDisabledReason === undefined && !onSharingEnabled
      ? query.data?.invitationOrigin
      : undefined,
  );
  const busy = mutation.isPending || query.isFetching;
  const [enableError, setEnableError] = useState<string>();
  const [review, setReview] = useState<ProjectSharingStepUp>();
  const refused =
    allowEnableSharing &&
    query.error instanceof StationHttpError &&
    query.error.status === 403;
  // #4306: how this caller may turn on sharing. An older host has no such
  // read; the failed query keeps the previous behavior (offer Enable).
  const enablement = useProjectSharingEnablement(slug, authority, refused);
  const ability =
    enablement.isError &&
    enablement.error instanceof StationHttpError &&
    enablement.error.status === 404
      ? 'direct'
      : enablement.data?.enable;
  const reviewStatus = useQuery({
    queryKey: ['project-sharing-step-up', authority?.apiBase, review?.id],
    queryFn: () =>
      getProjectSharingStepUpStatus(authority!.apiBase, review!.id, {
        requestScope: authority,
      }),
    enabled: !!authority && !!review,
    gcTime: 0,
    retry: false,
    refetchInterval: 2000,
  });
  const reviewOutcome = reviewStatus.isError
    ? 'unavailable'
    : reviewStatus.data;
  useEffect(() => {
    if (!reviewOutcome || reviewOutcome === 'pending') return;
    setReview(undefined);
    if (reviewOutcome === 'approved') {
      if (onSharingEnabled) onSharingEnabled();
      else void query.refetch();
    } else setEnableError(STEP_UP_OUTCOMES[reviewOutcome]);
  }, [reviewOutcome, query.refetch, onSharingEnabled]);
  const [identityConflict, setIdentityConflict] = useState<unknown>();

  async function enable() {
    setEnableError(undefined);
    // Open during the click, before the request yields user activation.
    const reviewWindow =
      ability === 'operator-passkey'
        ? window.open('about:blank', '_blank')
        : null;
    try {
      const result = await change({
        kind: 'enable',
        localProjectId: projectId,
      });
      if (result.kind !== 'step-up-required') {
        reviewWindow?.close();
        if (
          result.kind === 'enabled' &&
          result.view.scope.localProjectId === projectId
        )
          onSharingEnabled?.();
        return;
      }
      reviewWindow?.location.replace(result.transaction.reviewUrl);
      setReview(result.transaction);
    } catch (cause) {
      reviewWindow?.close();
      if (isAccountIdentityConflict(cause)) setIdentityConflict(cause);
      else
        setEnableError(
          projectAccessErrorMessage(cause, ENABLE_SHARING_FORBIDDEN),
        );
    }
  }

  async function apply(command: ProjectAccessCommand) {
    try {
      return await change(command);
    } catch (cause) {
      if (isAccountIdentityConflict(cause)) setIdentityConflict(cause);
      throw cause;
    }
  }

  if (!authority) {
    return <p>Connect to this Station to manage access.</p>;
  }
  if (identityConflict || isAccountIdentityConflict(query.error)) {
    return (
      <AccountIdentityConflict
        apiBase={authority.apiBase}
        cause={identityConflict ?? query.error}
        onRecovered={() => {
          setIdentityConflict(undefined);
          void query.refetch();
        }}
      />
    );
  }
  if (query.isPending) {
    return <SkeletonList count={2} />;
  }
  if (query.isError) {
    const error = query.error;
    const refusal = projectAccessRefusal(error);
    const enableButton = (
      <Button
        variant="primary"
        pending={mutation.isPending || !!review}
        onClick={() => void enable()}
      >
        Enable sharing
      </Button>
    );
    const enableAlert = enableError && (
      <p role="alert" className="project-access__error">
        {enableError}
      </p>
    );
    if (error instanceof StationHttpError && error.status === 501)
      return (
        <AccessFrame>
          <Empty
            label="Set up this Station for invitations"
            description="Turn on Project sharing setting, then choose a sign-in address in System."
          />
          <StationSharingActions
            refresh={
              <Button disabled={busy} onClick={() => void query.refetch()}>
                Refresh access
              </Button>
            }
          />
        </AccessFrame>
      );
    if (refusal?.sharing === 'off') {
      const prompt = (
        <div className="project-access__enable">
          <strong>
            {onSharingEnabled ? 'Project sharing is off' : 'Sharing is off'}
          </strong>
          <p className="project-access__hint">
            {onSharingEnabled
              ? 'You become the Project owner. This Task stays private until you share it.'
              : allowEnableSharing
                ? 'Turn on sharing to invite people with a link. You become the Project owner.'
                : 'Sharing can be turned on from this Project’s settings.'}
          </p>
          {enablement.data?.enable === 'operator-sign-in' && (
            <p>
              <a
                href={enablement.data.signInUrl}
                target="_blank"
                rel="noreferrer"
              >
                Sign in as operator
              </a>{' '}
              to enable sharing.
            </p>
          )}
          {review && (
            <p role="status">
              Waiting for your passkey.{' '}
              <a href={review.reviewUrl} target="_blank" rel="noreferrer">
                Review sharing change
              </a>
            </p>
          )}
          {enableAlert}
          {allowEnableSharing &&
            (ability === 'direct' || ability === 'operator-passkey') &&
            enableButton}
        </div>
      );
      return onSharingEnabled ? prompt : <AccessFrame>{prompt}</AccessFrame>;
    }
    if (refusal)
      return (
        <AccessFrame>
          <Empty
            label="You can’t manage people for this Project from here"
            description={
              refusal.sharing === 'on'
                ? 'This Project is shared. Its Owner or an Admin manages who can access it.'
                : 'A Project Owner or Admin manages access. Only the Station operator can turn sharing on.'
            }
          />
          {refusal.sharing === 'undisclosed' &&
            enablement.data?.enable === 'operator-sign-in' && (
              <p>
                <a
                  href={enablement.data.signInUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Sign in as operator
                </a>{' '}
                to enable sharing.
              </p>
            )}
        </AccessFrame>
      );
    if (
      error instanceof StationHttpError &&
      error.status === 403 &&
      error.code === 'project_access_forbidden' &&
      !onSharingEnabled
    )
      // An older Station refuses without saying why, so the button stays
      // for the owner who can use it, and a refusal is explained in words.
      return (
        <AccessFrame>
          <Empty
            label="Sharing may be off"
            description="This Station didn’t say whether you can turn on sharing here."
            action={
              allowEnableSharing &&
              (ability === 'direct' || ability === 'operator-passkey')
                ? enableButton
                : undefined
            }
          />
          {enablement.data?.enable === 'operator-sign-in' && (
            <p>
              <a
                href={enablement.data.signInUrl}
                target="_blank"
                rel="noreferrer"
              >
                Sign in as operator
              </a>{' '}
              to enable sharing.
            </p>
          )}
          {review && (
            <p role="status">
              Waiting for your passkey.{' '}
              <a href={review.reviewUrl} target="_blank" rel="noreferrer">
                Review sharing change
              </a>
            </p>
          )}
          <Button disabled={busy} onClick={() => void query.refetch()}>
            Refresh access
          </Button>
          {enableAlert}
        </AccessFrame>
      );
    return (
      <AccessFrame>
        <ErrorState
          variant="compact"
          title="Project access is unavailable"
          description={projectAccessErrorMessage(error)}
          action={
            <Button disabled={busy} onClick={() => void query.refetch()}>
              Refresh access
            </Button>
          }
        />
      </AccessFrame>
    );
  }
  if (!query.data) return null;
  // Another window may have enabled the Project. Keep this dialog on the
  // original Task and never substitute the Project invitation form.
  if (onSharingEnabled)
    return (
      <Button pending={busy} onClick={() => onSharingEnabled()}>
        Review Task
      </Button>
    );
  return (
    <AccessPanelView
      view={query.data}
      routes={routes}
      busy={busy}
      apply={apply}
      invitationShareId={invitationShareId}
      writeDisabledReason={writeDisabledReason}
      stationActions={<StationSharingActions />}
      addressAction={invitationShareId ? <SharingAddressAction /> : undefined}
    />
  );
}
