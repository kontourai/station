import {
  REQUIRED_SLOT_DEFAULTS,
  type RequiredSlot,
  resolveRequiredSlot,
} from '@kontourai/station-contracts/required-slots';
import { useQuery } from '@tanstack/react-query';
import {
  lazy,
  type ReactNode,
  Suspense,
  useLayoutEffect,
  useState,
} from 'react';
import { Button } from '../components/Button';
import { StationConnectingScreen } from '../components/StationConnectingScreen';
import { ErrorState, SkeletonBlock } from '../components/state';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import { initialStartupIsActive } from '../lib/startup-presentation';
import { missingFile, untilHere } from '../lib/startup-wait';
import { loadBuiltinChat, loadBuiltinHome } from './builtinViewLoaders';
import { RequiredSlotRecoveryKernel } from './RequiredSlotRenderRecovery';
import {
  SAFE_MODE_PATH,
  setShellPluginAdmission,
  shellNeedsCleanRecoveryDocument,
} from './shellBootAdmission';
import { useShellRecovery } from './useShellRecovery';

const SafeModeView = lazy(() =>
  untilHere(() =>
    import('../views/SafeModeView').then(({ SafeModeView }) => ({
      default: SafeModeView,
    })),
  ),
);

// A verified Station can keep its boot decision across credential refreshes,
// including when the authority provider replaces its query client.
let admittedConnection: string | undefined;

async function unavailableRequiredSlot(): Promise<RequiredSlot | null> {
  // Check the actual module imports before admitting plugins, so the recovery
  // screen can still open in a document that has never run a plugin bundle.
  // A file that did not arrive is the connection's doing, not a broken slot:
  // it is waited for, and only code that is here and wrong opens Safe mode. One
  // that never comes is the slot's own to say, with a reload, in the App.
  const defaults = await Promise.allSettled([
    untilHere(loadBuiltinHome).then(
      (module) =>
        typeof module.HomeView === 'function' &&
        module.isBuiltinHomeSelected(false),
    ),
    untilHere(loadBuiltinChat).then(
      (module) => typeof module.ChatWorkspacePane === 'function',
    ),
  ]);
  const slots = ['home', 'chat'] as const;
  return (
    slots.find((slot, index) => {
      const result = defaults[index];
      return (
        resolveRequiredSlot(slot, {
          id: REQUIRED_SLOT_DEFAULTS[slot],
          available:
            result.status === 'fulfilled'
              ? result.value
              : Boolean(missingFile(result.reason)),
          value: slot,
        }).state === 'safe-mode'
      );
    }) ?? null
  );
}

export function ShellBootBoundary({
  children,
  pluginBootstrap,
}: {
  children: ReactNode;
  pluginBootstrap: ReactNode;
}) {
  const { apiBase, connectionId } = useApiBase();
  const scope = useHostRequestAuthorityScope();
  const recovery = useShellRecovery(scope);
  const connection = JSON.stringify([connectionId, apiBase]);
  const [openedConnection, setOpenedConnection] = useState<string>();
  const [renderRecovery, setRenderRecovery] = useState(false);
  const previouslyAdmitted = admittedConnection === connection;
  const explicit = window.location.pathname === SAFE_MODE_PATH;
  const bootRequested =
    recovery.data?.kind === 'supported' && recovery.data.bootRequested;
  const defaults = useQuery({
    queryKey: ['required-shell-modules'],
    queryFn: unavailableRequiredSlot,
    staleTime: Infinity,
    enabled: !explicit && !bootRequested && !previouslyAdmitted,
  });
  const safeMode =
    explicit || bootRequested || Boolean(defaults.data) || renderRecovery;
  const needsFreshDocument =
    renderRecovery || (safeMode && shellNeedsCleanRecoveryDocument());
  const admitBundles =
    !safeMode &&
    (previouslyAdmitted || (defaults.isSuccess && Boolean(recovery.data)));

  useLayoutEffect(() => {
    admittedConnection = admitBundles ? connection : undefined;
    setShellPluginAdmission(admitBundles);
    return () => setShellPluginAdmission(false);
  }, [admitBundles, connection]);

  useLayoutEffect(() => {
    if (needsFreshDocument) window.location.replace(SAFE_MODE_PATH);
  }, [needsFreshDocument]);

  if (needsFreshDocument) return <SkeletonBlock label="Loading Safe mode" />;

  if (safeMode)
    return (
      <Suspense fallback={<SkeletonBlock label="Loading Safe mode" />}>
        <SafeModeView failedSlot={defaults.data ?? null} />
      </Suspense>
    );

  const unanswered = !previouslyAdmitted && recovery.unanswered;
  const checkingRecovery = Boolean(scope) && recovery.isPending;
  const waitingForShell = defaults.isPending || checkingRecovery;
  const canOpenApp = previouslyAdmitted || !waitingForShell;
  const showApp = canOpenApp || openedConnection === connection;

  if (canOpenApp && openedConnection !== connection)
    setOpenedConnection(connection);

  // Loading Home and Chat, and at launch the recovery check too, are steps of
  // opening Station like those before them: the launch splash keeps covering
  // them, and offers a way out after the same delay. The recovery screen,
  // with its way out at once, is for a check that goes on unanswered and for
  // switching Stations, when no splash covers the wait.
  if (
    !showApp &&
    !unanswered &&
    (!checkingRecovery || initialStartupIsActive())
  )
    return (
      <StationConnectingScreen
        key={connection}
        step="Loading Station"
        answered
      />
    );

  if (!showApp)
    return (
      <StationConnectingScreen
        key={connection}
        recovery={
          unanswered
            ? "This Station can't open yet. It keeps trying."
            : 'Loading Station…'
        }
        onRetry={unanswered ? () => void recovery.askNow() : undefined}
      />
    );

  return (
    <>
      {unanswered && (
        <ErrorState
          variant="compact"
          title="Plugins aren't loaded yet. Station keeps trying."
          action={
            <Button onClick={() => void recovery.askNow()}>Try now</Button>
          }
        />
      )}
      <RequiredSlotRecoveryKernel enterSafeMode={() => setRenderRecovery(true)}>
        {children}
      </RequiredSlotRecoveryKernel>
      {admitBundles && pluginBootstrap}
    </>
  );
}
