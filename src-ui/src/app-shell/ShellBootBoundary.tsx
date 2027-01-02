import {
  REQUIRED_SLOT_DEFAULTS,
  type RequiredSlot,
  resolveRequiredSlot,
} from '@kontourai/station-contracts/required-slots';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { Button } from '../components/Button';
import { StationConnectingScreen } from '../components/StationConnectingScreen';
import { ErrorState, SkeletonBlock } from '../components/state';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import { initialStartupIsActive } from '../lib/startup-presentation';
import { missingFile, untilHere } from '../lib/startup-wait';
import { SafeModeView } from '../views/SafeModeView';
import {
  loadBuiltinChat,
  loadBuiltinHome,
  preloadDirectDestination,
} from './builtinViewLoaders';
import { RequiredSlotRecoveryKernel } from './RequiredSlotRenderRecovery';
import {
  SAFE_MODE_PATH,
  setShellPluginAdmission,
  shellNeedsCleanRecoveryDocument,
} from './shellBootAdmission';
import { useShellRecovery } from './useShellRecovery';

// A verified Station can keep its boot decision across credential refreshes,
// including when the authority provider replaces its query client.
let admittedConnection: string | undefined;

/**
 * The slot when its built-in code is broken, `null` otherwise. A file that did
 * not arrive is the connection's doing, not a broken slot: it is waited for,
 * and only code that is here and wrong opens Safe mode. One that never comes is
 * the slot's own to say, with a reload, in the App.
 */
async function brokenSlot<T>(
  slot: RequiredSlot,
  load: () => Promise<T>,
  works: (module: T) => boolean,
  check: { over: boolean },
): Promise<RequiredSlot | null> {
  const available = await untilHere(load, () => check.over)
    // The check itself runs the slot's code, which may be what is broken.
    .then(works)
    .catch((error) => Boolean(missingFile(error)));
  return resolveRequiredSlot(slot, {
    id: REQUIRED_SLOT_DEFAULTS[slot],
    available,
    value: slot,
  }).state === 'safe-mode'
    ? slot
    : null;
}

async function unavailableRequiredSlot(): Promise<RequiredSlot | null> {
  // Check the actual module imports before admitting plugins, so the recovery
  // screen can still open in a document that has never run a plugin bundle.
  const check = { over: false };
  const slots = [
    brokenSlot(
      'home',
      loadBuiltinHome,
      (module) =>
        typeof module.HomeView === 'function' &&
        module.isBuiltinHomeSelected(false),
      check,
    ),
    brokenSlot(
      'chat',
      loadBuiltinChat,
      (module) => typeof module.ChatWorkspacePane === 'function',
      check,
    ),
  ];
  // One that is broken decides at once: the other may be waited for in vain.
  const first = await new Promise<RequiredSlot | null>((resolve, reject) => {
    for (const slot of slots)
      slot.then((broken) => broken && resolve(broken), reject);
    void Promise.all(slots).then(() => resolve(null), reject);
  });
  check.over = true;
  return first;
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
    queryFn: () => {
      // Start the requested page first. Its own boundary handles a missing
      // page, while the two required modules still decide Safe mode.
      void preloadDirectDestination(window.location.pathname).catch(() => {});
      return unavailableRequiredSlot();
    },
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

  // No late part: where code is broken or files are missing, this has to open.
  if (safeMode) return <SafeModeView failedSlot={defaults.data ?? null} />;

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
