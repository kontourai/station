import {
  describeStationFailure,
  describeWriteFailure,
} from '../../utils/stationFailure';
import { RelayOperatorPanel } from './RelayOperatorPanel';
/**
 * Computers — one list, one row shape, for every computer this Station knows
 * (lane design §4; audit CI-R9, CI-R13, CI-R14, CI-R21).
 *
 * It replaces `KnownEnvironmentsSection` + `SshEnvironmentsSection`, which
 * rendered two lists with two card grammars — and, because both folded the
 * same SSH profiles, listed an SSH computer twice. The fold below is the one
 * archive#1096 built (identity merge across paired/manual/SSH); what changed
 * is that a folded SSH row now carries the server's phase state and its
 * connect/stop action rather than a second, weaker copy of it.
 *
 * Rules this section keeps:
 * - Every row: name · kind chip · one server-derived state · one action.
 * - Loading is the shared `SkeletonList`, never a "Loading environments…"
 *   string (CI-R21); a failed read is `ErrorState` + Retry, never an empty
 *   list pretending there is nothing to show.
 * - No state word this client invented: a paired connection is "Authorized"
 *   or "Not authorized" from its own credential state, never "Ready" (which
 *   on this page means evidenced and currently reachable).
 */

import { useConnections } from '@kontourai/station-connect';
import {
  useConnectSshEnvironmentMutation,
  useDisconnectSshEnvironmentMutation,
  usePeerCredentialsQuery,
  useRemoveSshEnvironmentMutation,
} from '@kontourai/station-sdk';
import { useSystemInstanceQuery } from '@kontourai/station-sdk/developer-runtime';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageRow } from '../../components/PageRow';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyToClipboard } from '../../lib/clipboard';
import { sshLauncher } from '../../platform/native/sshLauncher';
// `.page-row` — the row primitive this section renders every computer
// through — lives in the shared page stylesheet, which no other component on
// this route imports. Without it the rows render as unstyled text.
import '../page-layout.css';
import './ComputersSection.css';
import { BrowserRelayRoutes } from './BrowserRelayRoutes';
import { type ComputerRowModel, isSshBusy } from './computer-rows';
import { knownEnvironmentRegistry } from './known-environment-registry';
import { PEER_CREDENTIAL_COMMAND } from './peer-credential-command';
import { RelayRouteProfiles } from './RelayRouteProfiles';
import {
  deriveSshForwardProbeState,
  sshForwardLifecycleLabel,
  sshForwardProvenanceWarning,
} from './sshForwardState';
import { useComputerRows } from './useComputerRows';

function SshForwardState({
  connection,
}: {
  connection: import('@kontourai/station-connect').SavedConnection;
}) {
  const forward = connection.sshForward;
  const instance = useSystemInstanceQuery(connection.url, {
    enabled: Boolean(forward),
  });
  // The launcher status is remote read state, so React Query owns its poll,
  // its in-flight lifecycle and its last-good value — this used to be a raw
  // five-second interval writing two pieces of local state, which is the
  // bespoke fetch lifecycle the UI scope rules out. The derivations below are
  // the same ones the effect wrote: a launcher that answers "not found" is
  // unknown, and the last observed phase survives a failed poll because query
  // data does.
  const launcher = useQuery({
    queryKey: ['ssh-launcher-status', forward?.launchId ?? ''],
    enabled: Boolean(forward),
    queryFn: () => sshLauncher.status(forward!.launchId),
    refetchInterval: 5_000,
    retry: false,
  });
  const launcherError =
    launcher.data?.phase === 'failed' ? launcher.data.error : undefined;
  const launcherUnknown = launcher.isError
    ? describeStationFailure(launcher.error).body.includes('not found')
    : false;
  if (!forward) return null;
  const warning = sshForwardProvenanceWarning(
    forward.provenance.sha,
    instance.data?.buildSha,
  );
  const lifecycle = sshForwardLifecycleLabel({
    transport: forward.transport,
    launcherError,
    launcherUnknown,
    // archive#3711: derived in sshForwardState, not here — a caller-side
    // ternary is exactly the shape that regressed to `isSuccess`-as-boolean.
    probe: deriveSshForwardProbeState(instance),
  });
  return (
    <>
      {warning && (
        <span className="connections-computers__alert" role="alert">
          {warning}
        </span>
      )}
      {lifecycle && (
        <span className="connections-computers__note">{lifecycle}</span>
      )}
    </>
  );
}

export function ComputersSection() {
  const isMobile = useIsMobile();
  const { connections } = useConnections();
  // An SSH forward is bound to this Station's loopback device. Showing that
  // URL on a phone implies the phone can open it, though its own 127.0.0.1 is
  // a different machine. This only changes a row's DETAIL text, never the row
  // set — which is why the rail can share the same derivation without knowing
  // anything about viewport.
  const hideEndpoint = useCallback(
    (endpointUrl: string, kind: string) =>
      isMobile &&
      (kind === 'ssh-forward' ||
        connections.some(
          (connection) =>
            Boolean(connection.sshForward) && connection.url === endpointUrl,
        )),
    [connections, isMobile],
  );
  const { rows, environments, sshEnvironments, isLoading, isError, refetch } =
    useComputerRows({ hideEndpoint });
  const registry = knownEnvironmentRegistry();
  // archive#settings-revamp: outbound peer credentials' one UI home,
  // read-only — the CLI stays the whole provisioning mechanism. `GET
  // /api/environments/peers` is `access:manage`-gated for a REMOTE caller, so
  // a non-operator browser session can 403; render this only on success.
  const peerCredentialsQuery = usePeerCredentialsQuery();
  const connect = useConnectSshEnvironmentMutation();
  const disconnect = useDisconnectSshEnvironmentMutation();
  const remove = useRemoveSshEnvironmentMutation();
  const [actions, setActions] = useState(
    () =>
      new Map<string, { pending?: 'connect' | 'disconnect'; error?: string }>(),
  );
  const [removal, setRemoval] = useState<{
    target: ComputerRowModel;
    error?: string;
  } | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  const priorForwardIds = useRef(new Set<string>());
  useEffect(() => {
    const current = new Set(
      connections.flatMap((connection) =>
        connection.sshForward ? [connection.sshForward.launchId] : [],
      ),
    );
    for (const launchId of priorForwardIds.current) {
      if (!current.has(launchId))
        void sshLauncher.cancel(launchId).catch(() => undefined);
    }
    priorForwardIds.current = current;
  }, [connections]);

  async function runSshAction(id: string, action: 'connect' | 'disconnect') {
    setActions((current) => new Map(current).set(id, { pending: action }));
    try {
      await (action === 'connect' ? connect : disconnect).mutateAsync(id);
      setActions((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
    } catch (cause) {
      const error = describeWriteFailure(
        cause,
        action === 'connect'
          ? 'connect to the SSH computer'
          : 'stop this connection',
      );
      setActions((current) => new Map(current).set(id, { error }));
    }
  }

  async function confirmRemove() {
    if (!removal) return;
    const request = { target: removal.target };
    setRemoval(request);
    const { sshEnvironmentId, removableManualEntryId } = request.target;
    try {
      if (sshEnvironmentId) {
        await remove.mutateAsync(sshEnvironmentId);
      } else if (removableManualEntryId) {
        registry.remove(removableManualEntryId);
      }
      // A dismissed request cannot close or report into a later confirmation.
      setRemoval((current) => (current === request ? null : current));
    } catch (cause) {
      const error = describeWriteFailure(cause, 'remove the selected computer');
      setRemoval((current) =>
        current === request ? { ...request, error } : current,
      );
    }
  }

  async function copyPeerCommand() {
    const ok = await copyToClipboard(PEER_CREDENTIAL_COMMAND);
    setCopied(ok);
    setCopyFailed(!ok);
    window.setTimeout(() => {
      setCopied(false);
      setCopyFailed(false);
    }, 2_000);
  }

  function sshControl(row: ComputerRowModel) {
    const view = sshEnvironments.find(
      (candidate) => candidate.profile.id === row.sshEnvironmentId,
    );
    if (!view) return null;
    const pendingAction = actions.get(view.profile.id)?.pending;
    const busy = Boolean(pendingAction) || isSshBusy(view.state);
    const connected = view.state.phase === 'connected';
    return (
      <Button
        size="sm"
        disabled={busy}
        pending={busy}
        pendingLabel={pendingAction === 'disconnect' ? 'Stopping…' : 'Working…'}
        onClick={() =>
          void runSshAction(
            view.profile.id,
            connected ? 'disconnect' : 'connect',
          )
        }
      >
        {connected
          ? 'Stop'
          : view.profile.lastConnectedAt
            ? 'Resume'
            : 'Connect'}
      </Button>
    );
  }

  const loading = isLoading;
  const failed = isError;

  return (
    <>
      {/* The shared page wrapper: this is a single-subject section (design §3),
          so it takes page-layout's own width and padding rhythm rather than
          bleeding to the frame's edges. */}
      <div className="page page--narrow connections-computers">
        {loading ? (
          <SkeletonList count={2} label="Loading computers" />
        ) : failed ? (
          <ErrorState
            variant="compact"
            title="Computers could not be loaded"
            description="Station could not read the computers it can run work on."
            action={
              <Button size="sm" onClick={refetch}>
                Retry
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          /* empty-state action: the frame's "Add computer" is adjacent. */
          <Empty
            variant="compact"
            label="No other computers yet"
            description="Add a computer to connect a device, reach another Station, or run work over SSH."
          />
        ) : (
          rows.map((row) => {
            const actionError = row.sshEnvironmentId
              ? actions.get(row.sshEnvironmentId)?.error
              : undefined;
            const connection = connections.find(
              (candidate) =>
                candidate.id === row.id.replace(/^paired:/, '') ||
                (candidate.environmentId &&
                  candidate.environmentId ===
                    environments.find((entry) => entry.id === row.id)
                      ?.environmentId),
            );
            return (
              <PageRow
                key={row.id}
                className="connections-computers__row"
                label={
                  <>
                    {row.name}{' '}
                    <span className="connections-computers__chip">
                      {row.kind}
                    </span>
                  </>
                }
                description={row.detail}
                status={
                  <span
                    className={`connections-computers__state connections-computers__state--${row.state.tone}`}
                  >
                    {row.state.label}
                  </span>
                }
                control={
                  row.sshEnvironmentId ? (
                    sshControl(row)
                  ) : row.removableManualEntryId ? (
                    <Button
                      size="sm"
                      onClick={() => setRemoval({ target: row })}
                    >
                      Remove
                    </Button>
                  ) : null
                }
              >
                <span className="connections-computers__note">
                  {row.relationship}
                </span>
                {row.state.detail && (
                  <span className="connections-computers__note">
                    {row.state.detail}
                  </span>
                )}
                {actionError && (
                  <span className="connections-computers__alert" role="alert">
                    {actionError}
                  </span>
                )}
                {row.sshEnvironmentId && (
                  <details className="connections-computers__manage">
                    <summary>Manage computer</summary>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => setRemoval({ target: row })}
                    >
                      Remove this computer
                    </Button>
                  </details>
                )}
                {connection?.sshForward ? (
                  <SshForwardState connection={connection} />
                ) : null}
              </PageRow>
            );
          })
        )}
        {peerCredentialsQuery.isSuccess &&
          peerCredentialsQuery.data.map((peer) => (
            <PageRow
              key={peer.environmentId}
              className="connections-computers__row"
              label={
                <>
                  {peer.label ?? peer.environmentId}{' '}
                  <span className="connections-computers__chip">
                    Peer Station
                  </span>
                </>
              }
              description={`${peer.apiBase} · ${peer.scope}`}
              status={
                /* Derived from the row's existence: the peer list only
                   returns entries whose stored credential validated, and the
                   wire shape never carries the credential itself. Not
                   "Ready" — a saved credential proves nothing about
                   reachability, which is checked when work is sent. */
                <span className="connections-computers__state connections-computers__state--disabled">
                  Credential saved
                </span>
              }
            >
              <span className="connections-computers__note">
                This Station can delegate tasks here — choose it under Station
                in the Delegate dialog. It presents the saved credential when
                sending work; reachability is checked at dispatch.
              </span>
            </PageRow>
          ))}
        <RelayOperatorPanel />
        <RelayRouteProfiles />
        <BrowserRelayRoutes />
        {peerCredentialsQuery.isSuccess &&
          peerCredentialsQuery.data.length === 0 && (
            /*
             * CI-R13: provisioning a peer credential means obtaining a bearer
             * from the OTHER Station, which the CLI owns end to end. That is
             * an advanced, rarely needed task, so the command sits behind a
             * disclosure instead of a row on the normal path.
             */
            <details className="relay-route-profiles__setup">
              <summary>Advanced: delegate to another Station</summary>
              <p className="connections-computers__note">
                Station needs a credential from the other Station first. Add it
                from a terminal: <code>{PEER_CREDENTIAL_COMMAND}</code>
              </p>
              <Button
                size="sm"
                className={copyFailed ? 'copy-affordance--failed' : undefined}
                onClick={() => void copyPeerCommand()}
              >
                {copied ? 'Copied' : copyFailed ? "Can't copy" : 'Copy command'}
              </Button>
            </details>
          )}
      </div>

      <ConfirmModal
        isOpen={!!removal}
        overlayClassName="connections-computers__confirm"
        error={removal?.error}
        title="Remove computer?"
        message={
          removal
            ? `${removal.target.name} will be disconnected and removed from this Station. Your SSH configuration and remote files are not changed.`
            : ''
        }
        confirmLabel="Remove"
        pending={remove.isPending}
        onConfirm={confirmRemove}
        onCancel={() => setRemoval(null)}
        variant="danger"
      />
    </>
  );
}
