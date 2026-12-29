import { useServerLogsQuery } from '@kontourai/station-sdk/developer-runtime';
import { Input, Select } from '@kontourai/ui/react';
import { useEffect, useId, useState } from 'react';
import { DEVELOPER_TOOLS_FLAG } from '../../app-shell/destination-registry';
import { Button } from '../../components/Button';
import { DateField } from '../../components/DateField';
import { HostAction } from '../../components/host-action/HostAction';
import { LazyBoundary } from '../../components/LazyBoundary';
import {
  Empty,
  ErrorState,
  LastingState,
  Skeleton,
} from '../../components/state';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

const loadEventCapture = () =>
  import('./EventCapture').then((module) => ({ default: module.EventCapture }));

const LEVELS = ['', 'debug', 'info', 'warn', 'error', 'fatal'] as const;

export default function LogsTab() {
  const id = useId();
  const developerTools = useSurfaceVisibilityFlags().has(DEVELOPER_TOOLS_FLAG);
  const { apiBase } = useApiBase();
  // archive#3843. redacts this read for any principal that did not prove home
  // possession, and it is right to. What was missing is the sentence: a page
  // that quietly serves `[REDACTED]` reads as a broken page rather than as a
  // correct boundary. The read itself is remote-safe — the host performs it
  // and this device only asks — so the affordance stays and the host is named
  // beside it, which is exactly `HostAction`'s remote-safe branch. Note it
  // does NOT claim the entries in view were redacted: the projection says
  // which device is asking, and that is all it says.
  const devicePresentation = useDevicePresentation();
  const [level, setLevel] = useState<(typeof LEVELS)[number]>('');
  const [q, setQuery] = useState('');
  const [settledQuery, setSettledQuery] = useState(q);
  useEffect(() => {
    const timer = setTimeout(() => setSettledQuery(q), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const [limit, setLimit] = useState(100);
  const [refresh, setRefresh] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [range, setRange] = useState<{ since?: string; until?: string }>({});
  const { data, error, isLoading, isFetching, dataUpdatedAt, refetch } =
    useServerLogsQuery(
      apiBase,
      {
        ...(level ? { level } : {}),
        ...(settledQuery ? { q: settledQuery } : {}),
        limit,
        ...range,
      },
      { refetchInterval: refresh ? 5_000 : undefined },
    );

  return (
    <section className="developer-tab" aria-label="Logs">
      {developerTools && (
        <LazyBoundary
          load={loadEventCapture}
          componentProps={{}}
          pending={<Skeleton variant="line" />}
          surface={{ id: 'developer-event-capture', label: 'event capture' }}
        />
      )}
      <div className="developer-tab__header-row">
        <span className="developer-tab__hint">
          {dataUpdatedAt
            ? `Last read ${new Date(dataUpdatedAt).toLocaleTimeString()}`
            : 'Reading server logs…'}
        </span>
        <div className="developer-tab__controls">
          <Button
            size="sm"
            aria-pressed={refresh}
            onClick={() => setRefresh(!refresh)}
          >
            {refresh ? 'Pause refresh' : 'Refresh every 5s'}
          </Button>
          <Button
            size="sm"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            Refresh now
          </Button>
        </div>
      </div>
      <div className="developer-tab__controls">
        <label htmlFor={`${id}-level`}>
          Minimum level
          <Select
            id={`${id}-level`}
            value={level}
            onChange={(event) => setLevel(event.target.value as typeof level)}
          >
            <option value="">All levels</option>
            {LEVELS.slice(1).map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
        </label>
        <label htmlFor={`${id}-query`}>
          Search
          <Input
            id={`${id}-query`}
            value={q}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search logs"
          />
        </label>
        <label htmlFor={`${id}-limit`}>
          Limit
          <Select
            id={`${id}-limit`}
            value={limit}
            onChange={(event) => setLimit(Number(event.target.value))}
          >
            {[50, 100, 200, 500].map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <details className="developer-tab__time-range">
        <summary>Time bounds</summary>
        <form
          className="developer-tab__controls"
          onSubmit={(event) => {
            event.preventDefault();
            setRange({
              ...(start ? { since: new Date(start).toISOString() } : {}),
              ...(end ? { until: new Date(end).toISOString() } : {}),
            });
          }}
        >
          <label htmlFor={`${id}-start`}>
            From
            <DateField
              id={`${id}-start`}
              type="datetime-local"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </label>
          <label htmlFor={`${id}-end`}>
            Until
            <DateField
              id={`${id}-end`}
              type="datetime-local"
              min={start || undefined}
              value={end}
              onChange={(event) => setEnd(event.target.value)}
            />
          </label>
          <Button size="sm" type="submit">
            Apply bounds
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setStart('');
              setEnd('');
              setRange({});
            }}
          >
            Clear bounds
          </Button>
        </form>
      </details>
      {isLoading ? <Skeleton variant="block" /> : null}
      {error ? (
        // A transient outage's error must not read as a permanently broken
        // tab (owner report; live diagnosis 2026-08-14: server + scope
        // healthy, the cached error simply had no way out).
        <ErrorState
          variant="compact"
          title="Couldn't load server logs."
          action={
            <button
              type="button"
              className="button"
              onClick={() => void refetch()}
            >
              Retry
            </button>
          }
        />
      ) : null}
      {data?.journalOwnerMismatch ? (
        <LastingState>
          <ErrorState
            variant="compact"
            title="Station couldn't record this start."
            description="A different Windows account or the Administrators group owns the file."
            action={
              <details>
                <summary>Details</summary>
                <p>
                  On the computer running Station, rename the file named in the
                  startup message, then restart Station.
                </p>
              </details>
            }
          />
        </LastingState>
      ) : null}
      {data?.notKept ? (
        <LastingState>
          <ErrorState
            variant="compact"
            title="Station isn't keeping this log."
            description="Others on Station's computer could read it, and Station couldn't change that. It tries again every minute."
            action={
              <details>
                <summary>Details</summary>
                <p>
                  If Station ran as administrator earlier today, today's file
                  belongs to the administrators. Tomorrow's is yours again.
                </p>
              </details>
            }
          />
        </LastingState>
      ) : null}
      {!isLoading && !error ? (
        <HostAction id="developer-logs" presentation={devicePresentation}>
          {data?.entries.length ? (
            <ul className="developer-tab__logs" aria-label="Server logs">
              {data.entries.map((entry, index) => (
                <li key={`${entry.timestamp ?? 'unknown'}-${index}`}>
                  <code>
                    {entry.timestamp ?? 'unknown time'}{' '}
                    {entry.level ?? 'unknown'}{' '}
                    {entry.msg ?? JSON.stringify(entry)}
                  </code>
                  <details>
                    <summary>Structured record</summary>
                    <pre className="developer-tab__pre">
                      {JSON.stringify(entry, null, 2)}
                    </pre>
                  </details>
                </li>
              ))}
            </ul>
          ) : (
            <Empty variant="compact" label="No matching logs available." />
          )}
        </HostAction>
      ) : null}
      {data?.truncated ? (
        <p className="developer-tab__hint">
          Showing a bounded log scan. Narrow the time bounds to inspect older
          records.
        </p>
      ) : null}
      {data &&
        (data.unreadableFiles > 0 ||
          data.skippedMalformedLines > 0 ||
          data.scanBudgetExhausted) && (
          <p role="status" className="developer-tab__hint">
            Partial scan: {data.unreadableFiles} unreadable files,{' '}
            {data.skippedMalformedLines} malformed lines
            {data.scanBudgetExhausted ? ', scan budget reached' : ''}.
          </p>
        )}
    </section>
  );
}
