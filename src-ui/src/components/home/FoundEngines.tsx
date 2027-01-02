import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { useConfig } from '../../contexts/ConfigContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import {
  type EngineRecheck,
  useEngineRecheck,
  useSystemStatus,
} from '../../hooks/useSystemStatus';
import { useUiLabels } from '../../i18n/UiMessages';
import { Button } from '../Button';
import { hostLabel } from '../host-action/host-action-copy';
import { LazyBoundary } from '../LazyBoundary';
import { ErrorState, SkeletonBlock, SkeletonList } from '../state';
import { buildFoundEngines, foundEnginesLede } from './found-engines';
import './FoundEngines.css';
import './HomeSlotNarrow.css';

/** What Station found, read once for the lede and the list beside it. */
export function useFoundEngines(enabled = true, canStart = false) {
  const connections = useEngineConnectionsQuery({ enabled });
  const systemStatus = useSystemStatus();
  const recheckEngines = useEngineRecheck();
  const status = systemStatus.data;
  const checkingAvailability =
    connections.isLoading ||
    (systemStatus.isFetching && !systemStatus.isFetchedAfterMount);
  const presentation = useDevicePresentation();
  const hostName = hostLabel(presentation, useUiLabels());
  const rows = connections.data
    ? buildFoundEngines({
        connections: connections.data,
        detected: status?.externalEngines ?? [],
      })
    : [];
  return {
    rows,
    hostName,
    loading: connections.isLoading,
    checkingAvailability,
    error: connections.isError,
    // Nothing is installed only when both reads answered: the connections are
    // what Station already added, and the status is where an engine that is
    // installed but not yet added shows up. Either one missing would read an
    // engine that is there as an engine that is not.
    nothingInstalled:
      enabled &&
      !checkingAvailability &&
      connections.isSuccess &&
      systemStatus.isSuccess &&
      rows.length === 0,
    refetch: () => void connections.refetch(),
    /**
     * Look for the programs again, then read the connections once more. What
     * the look saw comes back from the look itself, and is what the status shows
     * from then on: the host keeps its own last look for up to a minute, so
     * reading the status again right after an install could still say the
     * engine is missing. A look that saw nothing says so (`observed: false`),
     * and the caller does not take that for an engine that is not there.
     */
    recheck: async (): Promise<EngineRecheck> => {
      const seen = await recheckEngines();
      await connections.refetch();
      return seen;
    },
    lede: foundEnginesLede(rows, hostName, canStart),
  };
}

// Empty Home can offer setup and retry without loading account or default controls.
const loadRows = () =>
  import('./FoundEngineRows').then(({ FoundEngineRows }) => ({
    default: FoundEngineRows,
  }));
const loadDefault = () =>
  import('./FoundEngineRows').then(({ HomeChatDefault }) => ({
    default: HomeChatDefault,
  }));

/**
 * What Station found on the computer, with the one step each row needs, and
 * three plain ways on. It replaces the setup wizard, the launcher card and the
 * tour: nothing found is configured until the person adds it.
 */
export function FoundEngines({
  found,
  onAddProject,
  onConnectElse,
  installedHere,
  nothingInstalled,
}: {
  found: ReturnType<typeof useFoundEngines>;
  onAddProject: () => void;
  onConnectElse: () => void;
  /** The engine this page just installed: Station adds it by itself. */
  installedHere?: string;
  /**
   * Nothing is installed and the engine cards above ask for a choice: the links
   * are the two ways out of that choice, not the usual three.
   */
  nothingInstalled?: {
    onCheckAgain: () => void;
    checking: boolean;
    /** The last look could not be made: it says so, and the link tries again. */
    failed: boolean;
  };
}) {
  const stored = useConfig()?.newChatDefault;
  return (
    <section
      className="home-found"
      aria-label="What Station found"
      data-testid="home-found-engines"
    >
      {found.loading ? (
        <div className="home-found__list">
          <SkeletonList count={2} label="Looking for coding engines" />
        </div>
      ) : found.error ? (
        <ErrorState
          variant="compact"
          title="Station couldn't look for engines"
          description="Try again, or open Customize."
          action={<Button onClick={found.refetch}>Retry</Button>}
        />
      ) : found.rows.length ? (
        <LazyBoundary
          shareAcrossMounts
          load={loadRows}
          surface={{ id: 'found-engines', label: 'coding engines' }}
          pending={
            <div className="home-found__list">
              <SkeletonList
                count={found.rows.length}
                label="Loading engine actions"
              />
            </div>
          }
          componentProps={{ found, installedHere }}
        />
      ) : null}
      {nothingInstalled?.failed && !nothingInstalled.checking ? (
        <p className="home-found__detail home-found__note" role="status">
          {`Station couldn’t check for engines on ${found.hostName}.`}
        </p>
      ) : null}
      <nav className="home-found__links" aria-label="Next steps">
        {nothingInstalled ? (
          <Button
            variant="ghost"
            tone="link"
            onClick={nothingInstalled.onCheckAgain}
            disabled={nothingInstalled.checking}
          >
            {nothingInstalled.checking
              ? 'Checking…'
              : 'Already installed one? Check again'}
          </Button>
        ) : (
          <Button variant="ghost" tone="link" onClick={onAddProject}>
            Add a project
          </Button>
        )}
        <span className="home-found__dot" aria-hidden="true">
          ·
        </span>
        <Button variant="ghost" tone="link" onClick={onConnectElse}>
          {nothingInstalled
            ? 'See every engine Station supports'
            : 'Connect something else'}
        </Button>
      </nav>
      {stored && !nothingInstalled && !found.loading && !found.error && (
        <LazyBoundary
          shareAcrossMounts
          load={loadDefault}
          surface={{ id: 'home-chat-default', label: 'the new chat default' }}
          pending={<SkeletonBlock count={1} label="Loading chat default" />}
          componentProps={{ rows: found.rows }}
        />
      )}
    </section>
  );
}
