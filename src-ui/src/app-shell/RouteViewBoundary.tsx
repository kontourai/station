// Deep-imported from `/client` on purpose: this boundary is on the eager
// entry path, and the SDK's root barrel pulls its whole React surface with it.
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  Suspense,
  useEffect,
} from 'react';
import { ActionRow } from '../components/ActionRow';
import { Button } from '../components/Button';
import {
  addFailedPart,
  failedImport,
  failedLazyBoundaries,
} from '../components/LazyBoundary';
import { ErrorState } from '../components/state';
import { TroubleshootAction } from '../components/troubleshoot/TroubleshootAction';
import { useDegradedQueryState } from '../hooks/useDegradedQueryState';
import { useOnline } from '../hooks/useOnline';
import { type LocaleContextValue, useLocale } from '../i18n/LocaleContext';
import { openConnectionsModal } from '../lib/connectionModalEvents';
import { reloadStation } from '../lib/reload-station';
import { missingFile } from '../lib/startup-wait';
import { requestTroubleshoot } from '../lib/troubleshootEvents';
import { RoutePendingSkeleton } from './RoutePendingSkeleton';
import { routeTransitionStore } from './route-transition-store';

/**
 * What actually failed, derived from the thrown error rather than assumed
 * (SHELL-06). Every route failure used to render "Reload Station to retry the
 * route download" — a sentence that is only true for the first case, and that
 * discards all UI state for the other two.
 */
export type RouteFailureKind = 'chunk' | 'authority' | 'view';

const CHUNK_LOAD_MESSAGE =
  /dynamically imported module|importing a module script failed|chunkloaderror|failed to fetch dynamically|unable to preload css/i;

export function classifyRouteFailure(error: unknown): RouteFailureKind {
  // The page's own download, code or styles, whatever the browser called it.
  if (failedImport(error)) return 'chunk';
  // The status is the only fact that separates "you may not see this" from
  // "this broke": a 401/403 does not get better by retrying the same request
  // with the same credential.
  if (error instanceof StationHttpError) {
    return error.status === 401 || error.status === 403 ? 'authority' : 'view';
  }
  if (error instanceof Error) {
    if (
      error.name === 'ChunkLoadError' ||
      CHUNK_LOAD_MESSAGE.test(error.message)
    ) {
      return 'chunk';
    }
  }
  return 'view';
}

/**
 * The failure's code and message for the Troubleshoot action. The HTTP
 * status is the code a Station error has; anything else uses its error name.
 * The start flow keeps only the message's first line and redacts it.
 */
export function routeFailureTroubleshootRequest(error: unknown): {
  code?: string;
  message?: string;
} {
  if (error instanceof StationHttpError)
    return { code: `HTTP ${error.status}`, message: error.message };
  if (error instanceof Error)
    return { code: error.name || 'Error', message: error.message };
  return { code: 'view-failed' };
}

interface RouteErrorBoundaryState {
  error: unknown;
  gone: boolean;
}

/**
 * A page whose code did not download. Retry asks for it again in place, and
 * `recoverLazyBoundaries` does so once when the Station returns. Reloading
 * fetches the current build, which is what an updated Station needs. While
 * offline it would replace the whole workspace with the offline reader, so the
 * actions appear only once the browser has a network again.
 */
function RouteChunkFailure({
  message,
  gone,
  onRetry,
}: {
  message: LocaleContextValue['message'];
  /** The page belongs to an older version: only a reload brings it. */
  gone: boolean;
  /** Absent when the import belongs to something inside the page. */
  onRetry?: () => void;
}) {
  const online = useOnline();
  if (!online)
    return (
      <ErrorState
        title={message('route.chunk.offlineTitle')}
        description={message('route.chunk.offlineDescription', {
          product: 'Station',
        })}
      />
    );
  return (
    <ErrorState
      title={message('route.chunk.title')}
      description={
        gone
          ? message('route.chunk.goneDescription', { product: 'Station' })
          : message('route.chunk.description', { product: 'Station' })
      }
      action={
        <ActionRow
          overflowLabel={message('route.moreActions')}
          primary={
            onRetry && (
              <Button variant="primary" onClick={onRetry}>
                {message('route.retryAction')}
              </Button>
            )
          }
          secondary={
            <Button
              variant={onRetry ? 'secondary' : 'primary'}
              onClick={reloadStation}
            >
              {message('route.chunk.action')}
            </Button>
          }
        />
      }
    />
  );
}

class RouteErrorBoundary extends Component<
  {
    children: ReactNode;
    routeKey: string;
    message: LocaleContextValue['message'];
  },
  RouteErrorBoundaryState
> {
  state: RouteErrorBoundaryState = { error: null, gone: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, gone: missingFile(error) === 'gone' };
  }

  componentDidUpdate(previous: Readonly<{ routeKey: string }>) {
    if (previous.routeKey !== this.props.routeKey && this.state.error) {
      this.retry();
    }
  }

  componentWillUnmount() {
    this.renew();
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Route view failed to load:', error, info);
    const failed = failedImport(error);
    if (!failed) return;
    this.recovery = {
      props: { load: failed.load, retry: this.retry },
      // Its message offers the reload for any other reason as well.
      onNeedsReload: (needs) => this.setState({ gone: needs === true }),
    };
    addFailedPart(this.recovery, error);
  }

  private recovery?: Parameters<typeof addFailedPart>[0];

  /** The next mount asks for a page that failed instead of replaying it. */
  private renew() {
    failedImport(this.state.error)?.renew?.();
    if (this.recovery) failedLazyBoundaries.delete(this.recovery);
  }

  /**
   * Re-render the route rather than reload the document. React unmounted the
   * failed subtree when this boundary rendered its error state, so clearing
   * the error mounts the route again from scratch — while the shell, the
   * sidebar, every other open surface and the whole client cache survive.
   *
   * React caches a `lazy` rejection for the life of the component, so a page
   * whose import failed is renewed first (`routeLazy`). An import that failed
   * inside the page is not ours to renew, and gets no Retry.
   */
  retry = () => {
    this.renew();
    this.setState({ error: null, gone: false });
  };

  render() {
    if (this.state.error) {
      const kind = classifyRouteFailure(this.state.error);
      if (kind === 'chunk')
        return (
          <RouteChunkFailure
            message={this.props.message}
            gone={this.state.gone}
            onRetry={
              this.state.gone
                ? undefined
                : failedImport(this.state.error)?.renew && this.retry
            }
          />
        );
      if (kind === 'authority') {
        return (
          <ErrorState
            title={this.props.message('route.authority.title')}
            description={this.props.message('route.authority.description')}
            action={
              // #4470: two labelled actions at most (#3045); troubleshooting
              // a refusal is the less likely remedy, so it is in the menu.
              <ActionRow
                overflowLabel={this.props.message('route.moreActions')}
                primary={
                  <Button
                    variant="primary"
                    onClick={() => openConnectionsModal()}
                  >
                    {this.props.message('route.authority.reviewAction')}
                  </Button>
                }
                secondary={
                  <Button variant="secondary" onClick={this.retry}>
                    {this.props.message('route.retryAction')}
                  </Button>
                }
                overflow={[
                  {
                    key: 'troubleshoot',
                    label: this.props.message('route.troubleshootAction'),
                    onSelect: () =>
                      requestTroubleshoot(
                        routeFailureTroubleshootRequest(this.state.error),
                      ),
                  },
                ]}
              />
            }
          />
        );
      }
      return (
        <ErrorState
          title={this.props.message('route.generic.title')}
          description={this.props.message('route.generic.description')}
          action={
            <ActionRow
              overflowLabel={this.props.message('route.moreActions')}
              primary={
                <Button variant="primary" onClick={this.retry}>
                  {this.props.message('route.retryAction')}
                </Button>
              }
              secondary={
                <TroubleshootAction
                  request={routeFailureTroubleshootRequest(this.state.error)}
                >
                  {this.props.message('route.troubleshootAction')}
                </TroubleshootAction>
              }
            />
          }
        />
      );
    }
    return this.props.children;
  }
}

/**
 * The route outlet's pending state, and the only thing that publishes it.
 * Rendering this component IS the suspension — React mounts a Suspense
 * fallback if and only if its children are suspended — so the shell's nav
 * chrome reads a fact rather than a guess about how long a route takes.
 *
 * The surface comes in as a PROP, and the effect depends on it. The first
 * version read `window.location.pathname` inside a `[]` effect, which is
 * wrong for the case it exists to serve: navigate to a suspended route A,
 * then to a suspended route B, and React keeps this same fallback instance
 * mounted. A `[]` effect does not re-run, so the shell went on reporting A as
 * pending for the whole of B's load — the sidebar marked the row the user had
 * already left.
 */
function RouteViewPending({
  surfaceId,
  body,
  stationUnavailable,
}: {
  surfaceId: string | null;
  body: ReactNode;
  stationUnavailable: boolean;
}) {
  const { message } = useLocale();
  const pending = useDegradedQueryState({ isPending: true });
  const online = useOnline();
  useEffect(() => {
    if (!surfaceId) return;
    routeTransitionStore.setPending(surfaceId);
    return () => routeTransitionStore.clearPending(surfaceId);
  }, [surfaceId]);
  if (pending === 'loading') return <>{body}</>;
  const reviewConnection = stationUnavailable || !online;
  return (
    <ErrorState
      className="route-pending-recovery"
      title={
        reviewConnection
          ? message('route.pending.connectionTitle')
          : message('route.pending.title')
      }
      action={
        <Button
          variant="primary"
          onClick={
            reviewConnection ? () => openConnectionsModal() : reloadStation
          }
        >
          {reviewConnection
            ? message('route.authority.reviewAction')
            : message('route.chunk.action')}
        </Button>
      }
    />
  );
}

export function RouteViewBoundary({
  children,
  routeKey,
  pendingSurfaceId = null,
  pendingBody = <RoutePendingSkeleton />,
  stationUnavailable = false,
}: {
  children: ReactNode;
  routeKey: string;
  /**
   * The surface the outlet is loading, resolved by the caller from the same
   * registry the sidebar highlights from. Optional so a caller that does not
   * own a surface (tests, embedded outlets) simply publishes nothing.
   */
  pendingSurfaceId?: string | null;
  /**
   * What to show while the outlet is suspended. The caller builds it because
   * only the caller knows the route: the shell hands a `RoutePendingSkeleton`
   * bound to the arriving view and the SAME frame spec it hands `PageFrame`,
   * so the shape the placeholder holds and the shape the page arrives in are
   * one resolution rather than two. A caller with no route gets the unshaped
   * placeholder, which is what this boundary has always shown.
   */
  pendingBody?: ReactNode;
  stationUnavailable?: boolean;
}) {
  const { message } = useLocale();
  return (
    <RouteErrorBoundary routeKey={routeKey} message={message}>
      {/* Keyed as well as prop-driven: the key guarantees a fresh instance
          per route rather than relying on React reusing this position, and
          React runs every destroy before every create in a commit, so the
          outgoing surface releases before the incoming one publishes. */}
      <Suspense
        fallback={
          <RouteViewPending
            key={routeKey}
            surfaceId={pendingSurfaceId}
            body={pendingBody}
            stationUnavailable={stationUnavailable}
          />
        }
      >
        {children}
      </Suspense>
    </RouteErrorBoundary>
  );
}
