import type { StorageReportArchiveOffer } from '@kontourai/station-contracts/system-status';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import {
  useArchiveOlderConversationsMutation,
  useStorageReportQuery,
} from '@kontourai/station-sdk/storage-report';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { OutcomeChip } from '../../components/WriteOutcome';
import { userFacingErrorMessage } from '../../utils/errorText';
import { formatBytes } from '../../utils/formatBytes';
import { SettingsPageRow } from './SettingsPageRow';
import './StorageReport.css';

function formatGrowth(bytes: number | null) {
  if (bytes === null) return 'Waiting for sample';
  if (bytes === 0) return formatBytes(0);
  return `${bytes > 0 ? '+' : '−'}${formatBytes(Math.abs(bytes))}`;
}

/**
 * "Archive older conversations": offered by the report only when archiving
 * would free a meaningful amount, or while a run is going.
 */
function ArchiveOffer({
  apiBase,
  offer,
}: {
  apiBase: string;
  offer: StorageReportArchiveOffer;
}) {
  const archive = useArchiveOlderConversationsMutation(apiBase);
  const running = offer.running || archive.isPending;
  return (
    <SettingsPageRow
      label="Archive older conversations"
      description={`Could free up to ${formatBytes(offer.estimatedBytes)} from chats idle ${offer.days}+ days. They stay readable; a new message reopens one.`}
      outcome={
        archive.isError ? (
          <OutcomeChip
            tone="negative"
            chip="Not started"
            hover={`It said: ${userFacingErrorMessage(archive.error)}`}
          />
        ) : undefined
      }
      control={
        running ? (
          <StatusChip tone="active" running>
            Archiving
          </StatusChip>
        ) : (
          <Button variant="secondary" onClick={() => archive.mutate()}>
            Archive
          </Button>
        )
      }
    />
  );
}

export function StorageReportPanel({ apiBase }: { apiBase: string }) {
  const previews = useFeaturePreviewsQuery(apiBase);
  const enabled =
    previews.data?.some(
      (preview) => preview.id === 'storage-report' && preview.enabled,
    ) ?? false;
  const [open, setOpen] = useState(false);
  const region = useId();
  const report = useStorageReportQuery(apiBase, enabled && open);
  if (!enabled) return null;

  return (
    <>
      <SettingsPageRow
        label="Database storage"
        control={
          <DisclosureToggle
            expanded={open}
            controls={region}
            onToggle={() => setOpen((current) => !current)}
          >
            Storage report
          </DisclosureToggle>
        }
      />
      {open && (
        <div id={region} className="storage-report">
          {report.isPending && (
            <SkeletonList count={3} label="Reading database storage" />
          )}
          {report.isError && (
            <ErrorState
              variant="compact"
              title="Storage report unavailable"
              description={userFacingErrorMessage(report.error)}
              action={
                <button
                  type="button"
                  className="settings__secondary-btn"
                  onClick={() => void report.refetch()}
                >
                  Retry
                </button>
              }
            />
          )}
          {report.data && (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={report.isFetching}
                onClick={() => void report.refetch()}
              >
                Refresh report
              </Button>
              {report.data.archiveOffer && (
                <ArchiveOffer
                  apiBase={apiBase}
                  offer={report.data.archiveOffer}
                />
              )}
              {!report.data.inventoryComplete && (
                <p>Some database files could not be inspected.</p>
              )}
              {report.data.stores.length === 0 && (
                <Empty
                  variant="compact"
                  label="Station found no database files"
                />
              )}
              {report.data.stores.map((store) => (
                <details key={store.path}>
                  <summary>
                    {store.path} ·{' '}
                    {formatBytes(store.fileBytes + store.walBytes)}
                    {store.warnings.length > 0 && ' · Storage warning'}
                  </summary>
                  <dl>
                    <dt>Database file</dt>
                    <dd>{formatBytes(store.fileBytes)}</dd>
                    <dt>Write-ahead log</dt>
                    <dd>{formatBytes(store.walBytes)}</dd>
                    <dt>1-day growth</dt>
                    <dd>{formatGrowth(store.growth1DayBytes)}</dd>
                    <dt>7-day growth</dt>
                    <dd>{formatGrowth(store.growth7DaysBytes)}</dd>
                    <dt>SQLite pages</dt>
                    <dd>
                      {store.pages
                        ? `${store.pages.count.toLocaleString()} × ${formatBytes(store.pages.size)} · ${store.pages.freelistCount.toLocaleString()} free`
                        : 'Unavailable'}
                    </dd>
                  </dl>
                  {store.warnings.includes('size') && (
                    <p>Database and log exceed 2 GiB.</p>
                  )}
                  {store.warnings.includes('daily_growth') && (
                    <p>
                      Storage grew by more than 500 MiB since yesterday’s
                      sample.
                    </p>
                  )}
                  <p>Largest tables</p>
                  {store.largestTables === null ? (
                    <p>Table sizes and row counts unavailable.</p>
                  ) : (
                    <ul>
                      {store.largestTables.map((table) => (
                        <li key={table.name}>
                          {table.name} · {formatBytes(table.bytes)} ·{' '}
                          {table.rows.toLocaleString()} rows
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              ))}
              <details>
                <summary>Largest Sessions by stored event size</summary>
                {report.data.largestSessions === null ? (
                  <p>Session estimates unavailable.</p>
                ) : report.data.largestSessions.length === 0 ? (
                  <p>Station has stored no Session events yet.</p>
                ) : (
                  <ul>
                    {report.data.largestSessions.map((session) => (
                      <li key={session.sessionId}>
                        {session.sessionId} ·{' '}
                        {formatBytes(session.estimatedBytes)}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </>
          )}
        </div>
      )}
    </>
  );
}
