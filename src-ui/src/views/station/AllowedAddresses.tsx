import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  type AllowedAddress,
  StationHttpError,
  useAllowedAddressesQuery,
} from '@kontourai/station-sdk';
import { Input } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { ErrorState, SkeletonList } from '../../components/state';
import { describeStationFailure } from '../../utils/stationFailure';
import { DeviceAdminError, type useDeviceAdmin } from './device-admin';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * What the Station says an address is, in the person's words. Only the person
 * who may change the list can be told they added one: another reader sees when
 * it was added, not who by, and a date outside this year carries its year.
 */
function describeAddress(
  address: AllowedAddress,
  viewerCanChange: boolean,
): string {
  if (address.kind === 'added') {
    const added =
      address.addedAt === undefined ? null : new Date(address.addedAt);
    const when =
      added === null
        ? ''
        : new Intl.DateTimeFormat('en-US', {
            month: 'short',
            day: 'numeric',
            ...(added.getFullYear() === new Date().getFullYear()
              ? {}
              : { year: 'numeric' }),
          }).format(added);
    if (viewerCanChange)
      return when ? `Added by you · ${when}` : 'Added by you';
    return when ? `Added ${when}` : 'Added';
  }
  if (address.kind === 'startup') return 'Set when Station started';
  return LOOPBACK_HOSTS.has(new URL(address.origin).hostname)
    ? currentDeviceNoun().stationComputerStart
    : 'This Station’s own address';
}

/** What a refused or failed change says, by the Station's fixed answer. */
function changeFailure(
  status: number,
  code: string | undefined,
  limit: number,
): string {
  if (code === 'invalid_address')
    return 'Enter a web address such as https://laptop.example.net, with no path.';
  if (code === 'address_exists') return 'That address is already allowed.';
  if (code === 'address_limit_reached')
    return `This Station keeps up to ${limit} added addresses. Remove one first.`;
  if (code === 'address_fixed')
    return 'This address is set by the Station itself, so it stays.';
  if (code === 'address_not_found') return 'That address was already removed.';
  if (code === 'origin_forbidden')
    return 'Change allowed addresses from this Station’s own page.';
  if (status === 401) return 'Sign in again to change allowed addresses.';
  if (status === 403)
    return 'Only the Station’s operator can change the allowed addresses.';
  return `This Station refused the change (HTTP ${status}).`;
}

/**
 * The addresses whose pages this Station accepts sign-in requests from, with
 * add and remove. The Station's own addresses and those set when it started are
 * listed so the whole answer is in one place, but only addresses added here
 * can be removed here. Adding one asks for a passkey ("Confirm it's you"),
 * because it lets a device connect from pages on that address with a code;
 * removing one only narrows who may. Few people ever need it, so it stays
 * folded to its heading until opened or linked to (`#allowed-addresses`).
 */
export function AllowedAddresses({
  stationName,
  admin,
}: {
  stationName: string;
  /** The page's one device-admin channel, so one passkey step serves it all. */
  admin: ReturnType<typeof useDeviceAdmin>;
}) {
  const query = useAllowedAddressesQuery();
  const problemId = useId();
  const [open, setOpen] = useState(
    () => window.location.hash === '#allowed-addresses',
  );
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const data = query.data;
  const limit = data?.limit ?? 0;
  const stationDeclined =
    query.error instanceof StationHttpError &&
    [401, 403].includes(query.error.status);

  async function change(path: string, origin: string): Promise<boolean> {
    setProblem(null);
    setBusy(true);
    try {
      const response = await admin.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin }),
      });
      if (!response.ok) {
        const body: { error?: unknown } | null = await response
          .json()
          .catch(() => null);
        const code = typeof body?.error === 'string' ? body.error : undefined;
        setProblem(changeFailure(response.status, code, limit));
        // Another tab already took it away: the list on screen is stale.
        if (code === 'address_not_found') await query.refetch();
        return false;
      }
      await query.refetch();
      return true;
    } catch (error) {
      setProblem(
        error instanceof DeviceAdminError
          ? error.message
          : describeStationFailure(error).body,
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  // A reader this Station does not let read the list has nothing to do here.
  if (stationDeclined) return null;

  let body: React.ReactNode;
  if (query.isPending)
    body = <SkeletonList count={3} label="Loading addresses" />;
  else if (query.isError || !data)
    body = (
      <ErrorState
        variant="compact"
        title="Couldn't load allowed addresses"
        description={describeStationFailure(query.error).body}
        action={
          <Button size="sm" onClick={() => void query.refetch()}>
            Retry
          </Button>
        }
      />
    );
  else
    body = (
      <>
        <PageGroupList>
          {data.addresses.map((address) => (
            <PageRow
              key={address.origin}
              className="page-row--control-inline"
              title={<code className="station-address">{address.origin}</code>}
              description={describeAddress(address, data.viewerCanChange)}
              control={
                address.kind === 'added' && data.viewerCanChange ? (
                  <Button
                    variant="danger"
                    size="sm"
                    aria-label={`Remove ${address.origin}`}
                    disabled={busy}
                    onClick={() => setConfirmRemove(address.origin)}
                  >
                    Remove
                  </Button>
                ) : undefined
              }
            />
          ))}
          {data.viewerCanChange ? (
            // The field and what went wrong with it share one block inside the
            // card; the note below keeps its own slot.
            <div className="station-address-field">
              <form
                noValidate
                className="page__search-row"
                onSubmit={(event) => {
                  event.preventDefault();
                  const origin = draft.trim();
                  if (origin === '' || busy) return;
                  void change('/api/pairing/allowed-addresses', origin).then(
                    (added) => added && setDraft(''),
                  );
                }}
              >
                <Input
                  type="url"
                  inputMode="url"
                  aria-label="Add an address"
                  aria-describedby={problem ? problemId : undefined}
                  placeholder="https://laptop.example.net"
                  value={draft}
                  invalid={problem !== null}
                  disabled={busy}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={busy || draft.trim() === ''}
                >
                  Add
                </Button>
              </form>
              {problem ? (
                <p
                  id={problemId}
                  role="alert"
                  className="station-devices__error"
                >
                  {problem}
                </p>
              ) : null}
            </div>
          ) : null}
        </PageGroupList>
        {problem && !data.viewerCanChange ? (
          <p role="alert" className="station-devices__error">
            {problem}
          </p>
        ) : null}
        <p className="station-devices__note">
          {data.viewerCanChange
            ? 'A device whose page is on another address is refused until you add it here. Adding one asks for your passkey.'
            : 'Only the Station’s operator can change this list.'}
        </p>
      </>
    );

  return (
    <PageGroup
      id="allowed-addresses"
      label={
        <DisclosureToggle
          expanded={open}
          onToggle={() => setOpen((shown) => !shown)}
        >
          Allowed addresses
        </DisclosureToggle>
      }
      description={`Other web addresses whose Station pages may connect to ${stationName} with a code`}
    >
      {open ? body : null}
      <ConfirmModal
        isOpen={confirmRemove !== null}
        title="Stop allowing this address?"
        message={
          confirmRemove
            ? `Pages on ${confirmRemove} can no longer reach ${stationName}. Devices connected from there stop working until you add it again.`
            : ''
        }
        confirmLabel="Remove"
        variant="danger"
        overlayClassName="responsive-sheet"
        pending={busy}
        onConfirm={() => {
          const origin = confirmRemove;
          if (origin)
            void change('/api/pairing/allowed-addresses/remove', origin).then(
              () => setConfirmRemove(null),
            );
        }}
        onCancel={() => setConfirmRemove(null)}
      />
    </PageGroup>
  );
}
