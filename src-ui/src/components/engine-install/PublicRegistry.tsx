/**
 * The public agent registry's part of Add engine: where the listing came from
 * and how fresh it is, a listed engine's provenance on its confirm step, and
 * an added engine's "the registry lists something else now" notice. Nothing
 * here changes a saved connection.
 */

import type {
  ACPConnectionRegistryEntry,
  ACPPublicRegistryListing,
  ACPPublicRegistrySourceStatus,
} from '@kontourai/station-contracts/acp';
import { useEffect, useId, useRef, useState } from 'react';
import {
  refreshACPPublicRegistrySource,
  useACPConnectionRegistry,
} from '../../hooks/useACPConnections';
import { openExternalLink } from '../../platform/openExternalLink';
import { relativeTimeAgo } from '../../utils/relativeTime';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import './PublicRegistry.css';

/**
 * The listing's exact command line, as connecting would run it. An argument
 * that is empty or holds a space or quote is shown quoted, so `["acp --x"]`
 * and `["acp", "--x"]` read differently.
 */
export function publicRegistryCommandLine(
  launch: NonNullable<ACPPublicRegistryListing['hostLaunch']>,
): string {
  return [launch.command, ...launch.args.map(displayArgument)].join(' ');
}

function displayArgument(arg: string): string {
  return /^[A-Za-z0-9._/:=@+,%-]+$/.test(arg) ? arg : JSON.stringify(arg);
}

/** The host a link goes to, shown beside its label. */
function linkHost(href: string): string {
  try {
    return new URL(href).host;
  } catch {
    return href;
  }
}

function ago(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? relativeTimeAgo(at, now) : null;
}

/** One sentence on where the listing below came from. */
function publicRegistrySourceSentence(
  status: ACPPublicRegistrySourceStatus,
  now: number,
): string {
  const checked = ago(status.checkedAt, now);
  const fetched = ago(status.fetchedAt, now);
  if (status.origin === 'none') {
    if (status.refreshing)
      return 'Station is downloading the public registry list now.';
    return status.lastError
      ? `Could not read the public registry: ${status.lastError}`
      : 'The public registry has not been checked yet.';
  }
  if (status.origin === 'network') {
    return `Registry checked ${checked ?? fetched ?? 'recently'}.`;
  }
  const saved = `Offline copy, downloaded ${fetched ?? 'earlier'}.`;
  return status.lastError && checked
    ? `${saved} Registry checked ${checked}: ${status.lastError}`
    : saved;
}

/** How often the line re-reads the status while a download is running. */
const REFRESHING_POLL_MS = 2_000;

/**
 * One quiet line under the registry's list: how fresh the list is, or that
 * reading it failed, and the button that asks Station to check again.
 */
export function PublicRegistrySourceLine({
  status,
  refetch,
  className,
}: {
  status: ACPPublicRegistrySourceStatus;
  refetch: () => unknown;
  className?: string;
}) {
  const { refetch: refetchEntries } = useACPConnectionRegistry() as {
    refetch: () => unknown;
  };
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Reading the catalogue starts a background download when the listing is
  // stale. Follow it, then re-read the entries it produced.
  const wasRefreshing = useRef(status.refreshing);
  useEffect(() => {
    if (wasRefreshing.current && !status.refreshing) void refetchEntries();
    wasRefreshing.current = status.refreshing;
    if (!status.refreshing) return;
    const timer = setTimeout(() => void refetch(), REFRESHING_POLL_MS);
    return () => clearTimeout(timer);
  }, [status, refetch, refetchEntries]);
  return (
    <div
      className={
        className
          ? `public-registry__source ${className}`
          : 'public-registry__source'
      }
      role="status"
    >
      <span>{publicRegistrySourceSentence(status, Date.now())}</span>
      <Button
        size="sm"
        variant="ghost"
        tone="link"
        disabled={checking || status.refreshing}
        onClick={() => {
          setChecking(true);
          setNotice(null);
          void refreshACPPublicRegistrySource()
            .then((result) => {
              if (result.status === 'not-permitted') {
                setNotice(
                  'This sign-in cannot ask Station to check the registry. The list shows the last copy Station has.',
                );
              }
            })
            .catch(() =>
              setNotice('Station could not check the registry just now.'),
            )
            .then(() => Promise.all([refetch(), refetchEntries()]))
            .finally(() => setChecking(false));
        }}
      >
        {checking ? 'Checking…' : 'Check registry'}
      </Button>
      {notice ? <p className="public-registry__notice">{notice}</p> : null}
    </div>
  );
}

/** Publisher, version and licence, as the registry states them. */
export function PublicRegistryFacts({
  listing,
}: {
  listing: ACPPublicRegistryListing;
}) {
  const parts = [
    `By ${listing.publishers.join(', ')}`,
    `version ${listing.version}`,
    ...(listing.license ? [listing.license] : []),
  ];
  return <div className="public-registry__facts">{parts.join(' · ')}</div>;
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        event.preventDefault();
        void openExternalLink(href);
      }}
    >
      {children}
    </a>
  );
}

/**
 * Where a listing came from, on the confirm step of every registry engine,
 * installed or not: who lists it, what connecting runs, and, closed, the rest
 * of what the registry says about it.
 */
export function PublicRegistryProvenance({
  entry,
}: {
  entry: ACPConnectionRegistryEntry;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const listing =
    entry.source === 'registry' ? entry.publicRegistry : undefined;
  if (!listing) return null;
  const launch = listing.hostLaunch;
  return (
    <div
      className="acp-add-dialog__confirm-registry"
      data-testid="public-registry-provenance"
    >
      <p>
        {entry.name} is listed in the public registry, not by Station. Station
        runs the copy of <code>{launch?.command}</code> it finds on the computer
        it runs on and does not download anything.
      </p>
      <PublicRegistryFacts listing={listing} />
      {listing.recommendedEnv ? (
        <p>
          The registry also recommends these settings, which Station does not
          apply:{' '}
          {Object.entries(listing.recommendedEnv)
            .map(([name, value]) => `${name}=${value}`)
            .join(', ')}
          .
        </p>
      ) : null}
      <div className="page-disclosure public-registry__disclosure">
        <DisclosureToggle
          expanded={open}
          onToggle={() => setOpen((value) => !value)}
          controls={detailsId}
        >
          About this listing
        </DisclosureToggle>
        {open ? (
          <div id={detailsId} className="public-registry__details">
            <dl>
              <dt>Registry id</dt>
              <dd>{listing.id}</dd>
              <dt>Ways it is distributed</dt>
              <dd>{listing.distributions.join(', ')}</dd>
              {listing.binaryPlatforms.length > 0 ? (
                <>
                  <dt>Builds for</dt>
                  <dd>{listing.binaryPlatforms.join(', ')}</dd>
                </>
              ) : null}
              {listing.packages?.map((pkg) => (
                <div key={`${pkg.kind}:${pkg.package}`}>
                  <dt>Package ({pkg.kind})</dt>
                  <dd>
                    <code>{pkg.package}</code>
                  </dd>
                </div>
              ))}
              {launch ? (
                <>
                  <dt>Connecting runs</dt>
                  <dd>
                    <code>{publicRegistryCommandLine(launch)}</code>
                  </dd>
                </>
              ) : null}
            </dl>
            <div className="public-registry__links">
              {listing.websiteUrl ? (
                <ExternalLink href={listing.websiteUrl}>
                  {`${entry.name} website (${linkHost(listing.websiteUrl)})`}
                </ExternalLink>
              ) : null}
              {listing.repositoryUrl ? (
                <ExternalLink href={listing.repositoryUrl}>
                  {`${entry.name} source (${linkHost(listing.repositoryUrl)})`}
                </ExternalLink>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * On an added engine: the public listing it came from now names another
 * version or command. Shown, never applied.
 */
export function PublicRegistryUpdateNotice({
  entry,
}: {
  entry: ACPConnectionRegistryEntry | undefined;
}) {
  const update = entry?.publicRegistry?.update;
  if (!entry || !update) return null;
  return (
    <div
      className="public-registry__update"
      role="status"
      data-testid="public-registry-update"
    >
      <strong>Update listed</strong>
      <span>
        The public registry now lists {entry.name} version {update.version}
        {update.command
          ? `, run as ${[update.command, ...(update.args ?? [])].join(' ')}`
          : ''}
        . Your saved connection is unchanged; update the program yourself, and
        change the connection's command if it should run something else.
      </span>
    </div>
  );
}
