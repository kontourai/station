import { useConnections } from '@kontourai/station-connect';
import { StationHttpError } from '@kontourai/station-sdk';
import { type ReactNode, useReducer } from 'react';
import {
  AccountIdentityConflict,
  isAccountIdentityConflict,
} from '../../components/AccountIdentityConflict';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { UnsentProjectNotes } from '../../components/room/UnsentChannelNotes';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import type { useScopedProjectPageViewQuery } from '../../contexts/ProjectsContext';
import { useDegradedQueryState } from '../../hooks/useDegradedQueryState';
import { useDeviceWaitsForOwner } from '../../hooks/useStationPolicyReadOnly';
import { errorText } from '../../utils/errorText';
import { COMPUTERS_PATH } from '../connections-hub/connection-sections';
import '../project-page-frame.css';
import '../ProjectPage.css';

const loadWaitingNotice = () =>
  import('../home/HomeWaitingDeviceNotice').then((module) => ({
    default: module.HomeWaitingDeviceNotice,
  }));

export function useSelectedNativeRelay() {
  const { captureCredentialEvidence, isCredentialEvidenceCurrent } =
    useConnections();
  const evidence = captureCredentialEvidence();
  return Boolean(
    evidence?.nativeBrokerRoute && isCredentialEvidenceCurrent(evidence),
  );
}

export function ProjectLoadState({
  slug,
  query,
}: {
  slug: string;
  query: ReturnType<typeof useScopedProjectPageViewQuery>;
}) {
  const selectedNativeRelay = useSelectedNativeRelay();
  const awaitingOwner = useDeviceWaitsForOwner();
  const { navigate } = useNavigation();
  const [retrySequence, bumpRetry] = useReducer(
    (sequence: number) => sequence + 1,
    0,
  );
  const stage = useDegradedQueryState({
    isPending: query.isPending,
    resetKey: retrySequence,
  });

  let content: ReactNode;
  if (!query.requestScope?.isCurrent()) {
    if (selectedNativeRelay) {
      content = (
        <ErrorState
          title="Sign in to this Station account"
          description="A native relay route is selected. Sign in to its Station account before opening shared Projects."
          action={
            <Button onClick={() => navigate(COMPUTERS_PATH)}>
              Open Station connections
            </Button>
          }
        />
      );
    } else {
      content = (
        <ErrorState
          title="Station connection unavailable"
          description="Connect to a Station with current access to this Project."
        />
      );
    }
  } else if (awaitingOwner) {
    // A direct link can return the same 404 as a missing Project.
    content = (
      <LazyBoundary
        load={loadWaitingNotice}
        pending={null}
        surface={{ id: 'waiting-device', label: 'what this device waits for' }}
        componentProps={{}}
      />
    );
  } else if (isAccountIdentityConflict(query.error)) {
    content = (
      <AccountIdentityConflict
        apiBase={query.requestScope.apiBase}
        cause={query.error}
        onRecovered={() => void query.refetch()}
      />
    );
  } else if (
    query.error instanceof StationHttpError &&
    [403, 404].includes(query.error.status)
  ) {
    // Station says 404 for a Project that is gone and for one that isn't this
    // person's, so the page can't say which.
    content = (
      <>
        <ErrorState
          title="This Project can’t be opened here"
          description="It was deleted, or you don’t have access to it on this device."
          action={<Button onClick={() => navigate('/')}>Go home</Button>}
        />
        <UnsentProjectNotes
          slug={slug}
          partition={
            query.requestScope.draftRecoveryKey ??
            query.requestScope.authorityKey
          }
        />
      </>
    );
  } else if (query.isError) {
    content = (
      <ErrorState
        title="Couldn't load project"
        description={
          query.error instanceof StationHttpError && query.error.status === 401
            ? 'This Project is unavailable or your access has changed.'
            : errorText(query.error)
        }
        onRetry={() => void query.refetch()}
      />
    );
  } else if (stage === 'degraded') {
    content = (
      <ErrorState
        title="Project is taking longer than expected"
        description="This view hasn't loaded yet."
        onRetry={() => {
          bumpRetry();
          void query.refetch();
        }}
      />
    );
  } else {
    content = <SkeletonBlock count={3} label="Loading project" />;
  }

  return (
    <div className="project-page">
      <div className="project-page__inner">{content}</div>
    </div>
  );
}
