import { useConnections } from '@kontourai/station-connect';
import { StationHttpError } from '@kontourai/station-sdk';
import { type ReactNode, useReducer } from 'react';
import { Button } from '../../components/Button';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import type { useScopedProjectPageViewQuery } from '../../contexts/ProjectsContext';
import { useDegradedQueryState } from '../../hooks/useDegradedQueryState';
import { errorText } from '../../utils/errorText';
import { COMPUTERS_PATH } from '../connections-hub/connection-sections';
import '../project-page-frame.css';
import '../ProjectPage.css';

export function useSelectedNativeRelay() {
  const { captureCredentialEvidence, isCredentialEvidenceCurrent } =
    useConnections();
  const evidence = captureCredentialEvidence();
  return Boolean(
    evidence?.nativeBrokerRoute && isCredentialEvidenceCurrent(evidence),
  );
}

export function ProjectLoadState({
  query,
}: {
  query: ReturnType<typeof useScopedProjectPageViewQuery>;
}) {
  const selectedNativeRelay = useSelectedNativeRelay();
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
  } else if (
    query.error instanceof StationHttpError &&
    [403, 404].includes(query.error.status)
  ) {
    // Station says 404 for a Project that is gone and for one that isn't this
    // person's, so the page can't say which. 403 is access that ended. Asking
    // again helps with neither.
    content = (
      <ErrorState
        title="This Project isn’t here any more"
        description="It was deleted, or you no longer have access."
        action={<Button onClick={() => navigate('/')}>Go home</Button>}
      />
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
