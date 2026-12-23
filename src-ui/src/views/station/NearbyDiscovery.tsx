import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type {
  LanDiscoveryStatus,
  LanListenerStatus,
} from '@kontourai/station-contracts/config';
import {
  useConfigProvenanceQuery,
  useConfigQuery,
  useConfirmLanListenerNetworkMutation,
  useUpdateConfigMutation,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { SkeletonBlock } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  isManagedLock,
  ManagedSettingBadge,
} from '../settings/SettingRowStatus';

/**
 * "Let nearby devices find this Station": the Station's existing discovery
 * setting, on the page where its devices are. It makes the Station's name and
 * local address visible to devices on the same network; it grants nothing, and
 * connecting still needs approval. It is a different thing from "Find nearby"
 * on Stations you can open, which looks for other Stations from this browser.
 *
 * A Station that accepts only local connections (the desktop app) says so
 * whether or not the setting is on: nearby devices can find it only through
 * its one HTTPS app address, and otherwise Connect a device is the way in.
 * Because that address is its tailnet name, its consent wording says the
 * setting may share it with the local network on any Wi-Fi the computer joins.
 *
 * With the Wi-Fi connections preview (#6048), such a Station first offers
 * "Accept connections from this Wi-Fi": its own saved setting, which opens
 * an unencrypted listener on this computer's private address on the network
 * it was turned on for. On another network it is `paused`, and "Use this
 * network" confirms the new one. The server reports `lanListenerStatus` only
 * while the preview is on and the listener is local-only, so without it this
 * page is exactly what it was.
 */
export function NearbyDiscovery({ stationName }: { stationName: string }) {
  const query = useConfigQuery({ refetchInterval: 2000 });
  const update = useUpdateConfigMutation();
  const confirmNetwork = useConfirmLanListenerNetworkMutation();
  const status: LanDiscoveryStatus | undefined = query.data?.lanDiscoveryStatus;
  const enabled = query.data?.lanDiscoveryEnabled === true;
  // #4517: the managed policy may lock this setting.
  const provenance = useConfigProvenanceQuery(undefined, {
    refetchOnMount: true,
  }).data;
  const managed = provenance?.lanDiscoveryEnabled;
  const listener: LanListenerStatus | undefined = query.data?.lanListenerStatus;
  const offersListener =
    listener !== undefined && listener.state !== 'not-needed';
  const listenerEnabled = query.data?.lanListenerEnabled === true;
  const listenerManaged = provenance?.lanListenerEnabled;
  // Settings and the phone call it "Let nearby devices find this Station".
  const label = `Let nearby devices find ${stationName}`;
  const pointedTo =
    status?.state === 'published-app-origin' ? status.appOrigin : undefined;
  // Off, or On with nothing to advertise: the listener is the whole story.
  const localOnly =
    status?.localOnly === true &&
    (!enabled || status.state === 'loopback-only');
  const description =
    status?.localOnly === true
      ? `It may share the tailnet address of ${currentDeviceNoun().stationComputer} with the local network, on any Wi-Fi it joins.`
      : 'Phones and laptops on the same Wi-Fi see it in their list of nearby Stations.';
  const listenerLabel = 'Accept connections from this Wi-Fi';
  return (
    <div className="station-nearby">
      {offersListener ? (
        <PageRow
          id="lan-listener"
          className="page-row--control-inline"
          title={listenerLabel}
          description="Devices on the same network can reach this Station over unencrypted HTTP. Connecting still needs a code or your approval."
          status={<ManagedSettingBadge provenance={listenerManaged} />}
          control={
            <Toggle
              checked={listenerEnabled}
              showStateLabel
              label={listenerLabel}
              disabled={
                query.isPending ||
                query.isError ||
                update.isPending ||
                listener.managedPolicy === true ||
                isManagedLock(listenerManaged)
              }
              onChange={(next) => update.mutate({ lanListenerEnabled: next })}
            />
          }
        />
      ) : null}
      <PageRow
        id="lan-discovery"
        className="page-row--control-inline"
        data-catalog-id="lan-discovery"
        title={label}
        description={description}
        status={<ManagedSettingBadge provenance={managed} />}
        control={
          <Toggle
            checked={enabled}
            showStateLabel
            label={label}
            disabled={
              query.isPending ||
              query.isError ||
              update.isPending ||
              isManagedLock(managed)
            }
            onChange={(next) => update.mutate({ lanDiscoveryEnabled: next })}
          />
        }
      />
      {offersListener &&
      !query.isPending &&
      !query.isError &&
      (listenerEnabled || listener.managedPolicy === true) ? (
        <>
          <p className="station-devices__note" role="status">
            {listener.message}
          </p>
          {listener.state === 'paused' && listenerEnabled ? (
            <Button
              size="sm"
              className="station-nearby__action"
              disabled={confirmNetwork.isPending || update.isPending}
              onClick={() => confirmNetwork.mutate()}
            >
              Use this network
            </Button>
          ) : null}
          {confirmNetwork.isError ? (
            <p role="alert" className="station-devices__error">
              {refusalSentence(confirmNetwork.error) ??
                describeStationFailure(confirmNetwork.error).body}
            </p>
          ) : null}
        </>
      ) : null}
      {query.isPending ? (
        <SkeletonBlock count={1} label="Reading discovery status" />
      ) : query.isError ? (
        <p className="station-devices__note" role="status">
          Discovery status could not be refreshed.
        </p>
      ) : localOnly ? (
        // Said On or Off: turning the setting on alone changes nothing here.
        <>
          <p className="station-devices__note" role="status">
            {`${currentDeviceNoun().stationComputerStart} only accepts local connections, so nearby devices can’t reach it directly.`}
          </p>
          <Button
            size="sm"
            className="station-nearby__action"
            onClick={() => openConnectionsModal({ mode: 'pair-host' })}
          >
            Connect a device
          </Button>
        </>
      ) : pointedTo ? (
        <p className="station-devices__note" role="status">
          Nearby devices are pointed to {pointedTo} (they must be on your
          tailnet).
        </p>
      ) : enabled && status?.state !== 'published' ? (
        // Said only when something is worth saying: it is On but not yet found
        // by neighbours. Off, and found, say nothing.
        <p className="station-devices__note" role="status">
          {status?.message ?? 'Discovery status is unavailable.'}
        </p>
      ) : null}
      {update.isError ? (
        <p role="alert" className="station-devices__error">
          {describeStationFailure(update.error).body}
        </p>
      ) : null}
      {query.isError ? (
        <Button size="sm" onClick={() => void query.refetch()}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

/**
 * "Use this network" answers its refusals (403, 404, 409) in sentences for
 * the person: not the local operator, a managed policy, the preview off, or
 * no usable network. Anything else is described as any failure is.
 */
function refusalSentence(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('status' in error)) return undefined;
  return error.status === 403 || error.status === 404 || error.status === 409
    ? error.message
    : undefined;
}
