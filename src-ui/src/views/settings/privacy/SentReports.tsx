import type { TelemetryOutboxEntry } from '@kontourai/station-contracts/product-telemetry';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { PageRow } from '../../../components/PageRow';
import { ErrorState, SkeletonBlock } from '../../../components/state';
import { useApiBase } from '../../../contexts/ApiBaseContext';
import type { UsageReceiver } from '../../../hooks/useUsageSharing';
import { clockTime, formatDateTime } from '../../../utils/relativeTime';

const LIMIT = 50;

const NOT_SENT: Partial<Record<TelemetryOutboxEntry['reason'], string>> = {
  off: 'Not sent: it was turned off',
  DNT: 'Not sent: Do Not Track was on',
  disclosure: 'Not sent: Detailed was not confirmed',
  notice: 'Not sent: nobody had chosen yet',
  unconfigured: 'Not sent: there was no address',
  overflow: 'Not sent: too much was waiting',
  expired: 'Not sent: it was too old',
  transport: 'Didn’t arrive',
  rejected: 'The receiver refused it',
  invalid: 'Not sent: it was not valid',
};

function sentWhen(recordedAt: string): string {
  const at = new Date(recordedAt);
  const now = new Date();
  return at.toDateString() === now.toDateString()
    ? `Today, ${clockTime(at.getTime(), now.getTime())}`
    : formatDateTime(recordedAt);
}

const isSent = (entry: TelemetryOutboxEntry) => entry.outcome === 'sent';

/** What really went to a receiver, word for word, from this Station's record. */
export function SentReports({ receiver }: { receiver: UsageReceiver }) {
  const { apiBase } = useApiBase();
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: ['telemetry-outbox', apiBase, receiver],
    queryFn: async ({ signal }): Promise<TelemetryOutboxEntry[]> => {
      const response = await authenticatedFetch(
        `${apiBase}/api/usage-telemetry/outbox?publisher=${receiver}&limit=${LIMIT}`,
        { signal },
      );
      if (!response.ok) throw new Error('The record could not be read.');
      return (await response.json()).data;
    },
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: 60_000,
  });
  const entries = query.data
    ?.filter((entry) => entry.publisher === receiver)
    .toReversed();
  const last = entries?.find(isSent);
  const showReports = !last
    ? 'Show why'
    : entries && entries.length > 1
      ? 'Show the reports'
      : 'Show the report';
  return (
    <PageRow
      title="Sent last"
      description={
        query.isError
          ? 'This Station’s record can’t be read. It is tried again every minute.'
          : !entries
            ? 'Reading this Station’s record.'
            : last
              ? sentWhen(last.recordedAt)
              : 'Nothing has been sent.'
      }
      control={
        entries && entries.length > 0 ? (
          <Button
            variant="secondary"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? 'Close' : showReports}
          </Button>
        ) : undefined
      }
    >
      {open && query.isLoading && (
        <SkeletonBlock count={1} label="Reading this Station’s record" />
      )}
      {open && query.isError && !entries && (
        <ErrorState variant="compact" title="The record can’t be read" />
      )}
      {open && entries && (
        <ol className="sent-reports">
          {entries.map((entry, index) => (
            <li key={`${entry.recordedAt}:${index}`}>
              <details>
                <summary>
                  {formatDateTime(entry.recordedAt)} ·{' '}
                  {isSent(entry)
                    ? 'Sent'
                    : (NOT_SENT[entry.reason] ?? 'Not sent')}
                </summary>
                {isSent(entry) ? (
                  <pre>{JSON.stringify(entry.payload, null, 2)}</pre>
                ) : (
                  <p>What was not sent is not shown.</p>
                )}
              </details>
            </li>
          ))}
        </ol>
      )}
    </PageRow>
  );
}
