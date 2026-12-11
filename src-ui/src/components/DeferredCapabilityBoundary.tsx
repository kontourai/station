import { useConnectionStatus } from '@kontourai/station-connect';
import {
  Component,
  type ComponentType,
  type ErrorInfo,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { buildInfo } from '../build-info';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  bannerStore,
} from '../contexts/banner-store';
import { toastStore } from '../contexts/ToastContext';
import { checkServerHealth, probeServerConnection } from '../lib/serverHealth';
import { useWarningVisibility } from './notifications/hidden-warnings';

interface DeferredCapabilityCopy {
  failureTitle: string;
  failure: string;
}

class DeferredCapabilityErrorBoundary extends Component<
  {
    connectionHealthy: boolean;
    children: ReactNode;
    onFailureClassified: (failure: 'consequence' | 'defect') => void;
  },
  { failure: 'pending' | 'consequence' | 'defect' | null }
> {
  state: { failure: 'pending' | 'consequence' | 'defect' | null } = {
    failure: null,
  };

  static getDerivedStateFromError() {
    return { failure: 'pending' as const };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // The visible diagnostic is deliberately durable. Logging here would only
    // duplicate React's development error reporting without repairing a chunk.
    const failure = this.props.connectionHealthy ? 'defect' : 'consequence';
    this.setState({ failure });
    this.props.onFailureClassified(failure);
  }

  render() {
    if (this.state.failure) return null;
    return this.props.children;
  }
}

type DeferredCapabilityModule = Promise<{ default: ComponentType }>;

function createCapabilityAttempt(
  load: () => DeferredCapabilityModule,
  _attempt: number,
  connectionHealthy: () => boolean,
) {
  // `_attempt` is the retry identity for useMemo; React.lazy itself only needs
  // the loader. A new identity is what discards React.lazy's cached rejection.
  return lazy(() =>
    load().catch((error) => {
      if (connectionHealthy()) return load();
      throw error;
    }),
  );
}

/**
 * Loads an optional shell capability without allowing its import to blank the
 * already-mounted Station workspace. Healthy-connection imports retry once before a persistent failure is reported;
 * failures caught before health is confirmed stay quiet and are retried with a
 * fresh React.lazy identity when the shared connection recovers.
 */
export function DeferredCapabilityBoundary({
  children,
  copy,
  id,
  load,
  failurePresentation = 'banner',
}: {
  children?: ReactNode;
  failurePresentation?: 'banner' | 'notification';
  copy: DeferredCapabilityCopy;
  /** Stable instance id; sibling boundaries must never overwrite each other. */
  id: string;
  /** Loader form permits a failed React.lazy import to be attempted again after reconnect. */
  load?: () => DeferredCapabilityModule;
}) {
  const { status } = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  const connectionHealthy = status === 'connected';
  const connectionHealthyRef = useRef(connectionHealthy);
  connectionHealthyRef.current = connectionHealthy;
  const [failure, setFailure] = useState<'consequence' | 'defect' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const bannerId = `${BANNER_IDS.deferredCapability}:${id}`;

  const { hidden, onHide } = useWarningVisibility(
    bannerId,
    failure === 'defect' && failurePresentation === 'banner'
      ? {
          label: copy.failureTitle,
          fingerprint: JSON.stringify([buildInfo.commit, copy.failure]),
        }
      : undefined,
  );

  useEffect(() => {
    if (failure !== 'defect' || hidden) {
      bannerStore.dismiss(bannerId);
      return;
    }

    if (failurePresentation === 'notification') {
      bannerStore.dismiss(bannerId);
      const noticeId = toastStore.show(
        `${copy.failureTitle}. ${copy.failure}`,
        undefined,
        9000,
        [{ label: 'Reload Station', onClick: () => window.location.reload() }],
        undefined,
        'warning',
      );
      return () => toastStore.dismiss(noticeId);
    }

    bannerStore.present({
      id: bannerId,
      priority: BANNER_PRIORITY.capabilityFailure,
      tone: 'error',
      badge: copy.failureTitle,
      message: copy.failure,
      occurrence: `${id}:${attempt}`,
      actions: [
        {
          label: 'Reload Station',
          onClick: () => window.location.reload(),
        },
        ...(onHide
          ? [{ label: 'Hide until it changes', onClick: onHide }]
          : []),
      ],
      dismissible: false,
    });

    return () => bannerStore.dismiss(bannerId);
  }, [
    attempt,
    bannerId,
    copy.failure,
    copy.failureTitle,
    failure,
    id,
    failurePresentation,
    hidden,
    onHide,
  ]);

  useLayoutEffect(() => {
    if (!connectionHealthy || failure !== 'consequence') return;
    setAttempt((current) => current + 1);
    setFailure(null);
  }, [connectionHealthy, failure]);

  const LoadedCapability = useMemo(
    () =>
      load
        ? createCapabilityAttempt(
            load,
            attempt,
            () => connectionHealthyRef.current,
          )
        : null,
    [load, attempt],
  );
  const content = LoadedCapability ? <LoadedCapability /> : children;

  return (
    <DeferredCapabilityErrorBoundary
      key={attempt}
      connectionHealthy={connectionHealthy}
      onFailureClassified={setFailure}
    >
      <Suspense
        fallback={<span aria-hidden="true" data-deferred-capability-pending />}
      >
        {content}
      </Suspense>
    </DeferredCapabilityErrorBoundary>
  );
}
