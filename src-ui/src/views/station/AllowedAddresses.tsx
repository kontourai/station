import {
  type AllowedAddress,
  useAllowedAddressesQuery,
} from '@kontourai/station-sdk';
import { Input } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { GlobeGlyph } from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { ErrorState, SkeletonList } from '../../components/state';
import { describeStationFailure } from '../../utils/stationFailure';
import { DeviceAdminError, type useDeviceAdmin } from './device-admin';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** What the Station says an address is, in the person's words. */
function describeAddress(address: AllowedAddress): string {
  if (address.kind === 'added') {
    const when = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
    }).format(address.addedAt);
    return `Added by you · ${when}`;
  }
  if (address.kind === 'startup') return 'Set when Station started';
  return LOOPBACK_HOSTS.has(new URL(address.origin).hostname)
    ? 'This computer'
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
 * because it lets pages on that address call this Station; removing one only
 * narrows who may.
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
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const data = query.data;
  const limit = data?.limit ?? 0;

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
        setProblem(
          changeFailure(
            response.status,
            typeof body?.error === 'string' ? body.error : undefined,
            limit,
          ),
        );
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

  let body: React.ReactNode;
  if (query.isPending)
    body = <SkeletonList count={3} label="Loading addresses" />;
  else if (query.isError || !data)
    body = (
      <ErrorState
        variant="compact"
        title="Allowed addresses could not be loaded"
        description="Reading them needs Manage device access. Ask the Station operator to review this device."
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
              icon={<GlobeGlyph />}
              title={<code className="station-address">{address.origin}</code>}
              description={describeAddress(address)}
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
            <form
              className="station-address-add"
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
                placeholder="Add an address, e.g. https://laptop.example.net"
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
          ) : null}
        </PageGroupList>
        {problem ? (
          <p role="alert" className="station-devices__error">
            {problem}
          </p>
        ) : null}
        <p className="station-devices__note">
          {data.viewerCanChange
            ? 'A device whose page is on another address is refused until you add it here.'
            : 'Only the Station’s operator can change this list.'}
        </p>
      </>
    );

  return (
    <PageGroup
      id="allowed-addresses"
      label="Allowed addresses"
      description={`Web addresses ${stationName} accepts a sign-in request from`}
    >
      {body}
      <ConfirmModal
        isOpen={confirmRemove !== null}
        title="Stop allowing this address?"
        message={
          confirmRemove
            ? `Devices on ${confirmRemove} are refused until you add it again.`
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
