import {
  INSTALLATION_PROTOCOL,
  type InstallationStatus,
} from '@kontourai/station-contracts/product-telemetry';
import { mutateJson } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import {
  CalendarGlyph,
  ChartGlyph,
  DatabaseGlyph,
  ShieldGlyph,
  TrashGlyph,
} from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';

import './InstallationAnalytics.css';

const groupNames = {
  external: 'Regular use',
  internal: 'Kontour internal',
  test: 'Testing',
};

function ReportSummary({ data }: { data: InstallationStatus }) {
  const { history } = data;
  const completed = history.reduce((n, r) => n + r.completed, 0);
  const failed = history.reduce((n, r) => n + r.failed, 0);
  const canceled = history.reduce((n, r) => n + r.aborted, 0);
  return (
    <>
      <dl className="installation-report-counts" aria-label="Linked reports">
        <div>
          <dt>Recent reports</dt>
          <dd>{history.length}</dd>
        </div>
        <div>
          <dt>Pending</dt>
          <dd>{data.pending}</dd>
        </div>
        <div>
          <dt>Expired</dt>
          <dd>{data.expired}</dd>
        </div>
      </dl>
      {history.length === 0 ? (
        <Empty
          variant="compact"
          label="Reports appear here once Kontour confirms them"
        />
      ) : (
        <div className="installation-outcomes">
          <strong>Turns in recent reports</strong>
          {completed + failed + canceled > 0 && (
            <div className="installation-outcomes__bar" aria-hidden="true">
              <span style={{ flexGrow: completed }} />
              <span style={{ flexGrow: failed }} />
              <span style={{ flexGrow: canceled }} />
            </div>
          )}
          <div className="installation-outcomes__legend">
            <span>{completed.toLocaleString()} completed</span>
            <span>{failed.toLocaleString()} failed</span>
            <span>{canceled.toLocaleString()} canceled</span>
          </div>
          <details>
            <summary>Daily reports · UTC</summary>
            <ul>
              {history
                .slice()
                .reverse()
                .map((r) => (
                  <li key={r.day}>
                    <strong>
                      {r.day} · v{r.version}
                    </strong>
                    <span>
                      {r.completed} completed · {r.failed} failed · {r.aborted}{' '}
                      canceled
                    </span>
                  </li>
                ))}
            </ul>
          </details>
        </div>
      )}
    </>
  );
}

function SharingDetails() {
  return (
    <div className="installation-privacy">
      <p>
        <DatabaseGlyph />
        <span>
          Completed, failed and canceled turns by UTC day, usage group, OS,
          version, channel and first sharing date.
        </span>
      </p>
      <p>
        <ShieldGlyph />
        <span>Excludes prompts, names and file paths.</span>
      </p>
      <p>
        <CalendarGlyph />
        <span>
          Up to 90 days of reports. Deleted data may stay in backups for 30
          days.
        </span>
      </p>
    </div>
  );
}

export function InstallationAnalytics() {
  const scope = useHostRequestAuthorityScope();
  return scope ? <Controls scope={scope} key={scope.authorityKey} /> : null;
}
function Controls({
  scope,
}: {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const client = useQueryClient();
  const groupId = useId();
  const { developerToolsEnabled } = useDeviceSettings();
  const [population, setPopulation] = useState('external');
  const [erase, setErase] = useState(false);
  const queryKey = [
    'installation-analytics',
    scope.apiBase,
    scope.authorityKey,
  ];
  async function request(
    action: string,
    signal?: AbortSignal,
  ): Promise<InstallationStatus | null> {
    const res = await mutateJson(
      `${scope.apiBase}/api/usage-telemetry/installation`,
      'POST',
      { requestScope: scope, signal },
      action === 'enroll'
        ? { action, population, revision: INSTALLATION_PROTOCOL }
        : { action },
    );
    if (action === 'status' && (res.status === 404 || res.status === 403))
      return null;
    if (!res.ok || !scope.isCurrent()) throw new Error('Request failed');
    return (await res.json()).data;
  }
  const status = useQuery({
    queryKey,
    queryFn: ({ signal }) => request('status', signal),
    retry: false,
  });
  const change = useMutation({
    mutationFn: (action: string) => request(action),
    retry: false,
    onSettled: () => {
      setErase(false);
      void client.invalidateQueries({ queryKey });
      void client.invalidateQueries({ queryKey: ['telemetry-status'] });
    },
  });
  if (status.isPending)
    return <SkeletonBlock count={1} label="Checking installation analytics" />;
  if (status.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t check installation analytics"
        onRetry={() => void status.refetch()}
        retrying={status.isFetching}
      />
    );
  const data = status.data;
  if (!data) return null;
  const busy = change.isPending || status.isFetching;
  return (
    <section
      className="installation-analytics"
      aria-label="Installation analytics"
    >
      <header>
        <ChartGlyph />
        <div>
          <h3>Installation analytics</h3>
          {data.enrolled && data.population && (
            <span>{groupNames[data.population]}</span>
          )}
        </div>
        <StatusChip tone={data.active ? 'positive' : 'neutral'}>
          {data.active ? 'Sharing' : data.enrolled ? 'Inactive' : 'Off'}
        </StatusChip>
      </header>
      {change.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t confirm the change. Check the status and try again."
        />
      )}
      {data.enrolled ? (
        <>
          <ReportSummary data={data} />
          <details>
            <summary>Privacy and storage</summary>
            <p>
              Kontour uses a random code to link daily reports for everyone on
              this Station. They replace the daily report.
            </p>
            <SharingDetails />
            <p>
              Stopping restores your previous choice. Select “Send nothing” to
              stop all reports to Kontour.
            </p>
          </details>
          {erase && (
            <strong>Stop sharing and delete all linked reports?</strong>
          )}
          <ActionRow
            overflowLabel="Linked report actions"
            secondary={
              <Button
                type="button"
                disabled={busy}
                onClick={() => setErase(!erase)}
              >
                {!erase && <TrashGlyph />}
                {erase ? 'Cancel' : 'Delete linked reports'}
              </Button>
            }
            primary={
              erase ? (
                <Button
                  type="button"
                  variant="danger"
                  disabled={busy}
                  onClick={() => change.mutate('erase')}
                >
                  Confirm deletion
                </Button>
              ) : (
                data.active && (
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => change.mutate('stop')}
                  >
                    Stop linked reports
                  </Button>
                )
              )
            }
          />
        </>
      ) : data.available ? (
        <>
          <p>
            A random code links daily reports to this Station for Kontour,
            replacing the daily report. Stopping restores your previous choice.
          </p>
          <SharingDetails />
          {/* Only Kontour's own people and testers belong to another group. */}
          {developerToolsEnabled && (
            <label htmlFor={groupId}>
              Usage group{' '}
              <Select
                id={groupId}
                value={population}
                disabled={busy}
                onChange={(e) => setPopulation(e.target.value)}
              >
                {Object.entries(groupNames).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <p>
            Only agree if you can consent for everyone using this Station. You
            can stop or delete reports here.
          </p>
          <Button
            variant="primary"
            type="button"
            disabled={busy}
            onClick={() => change.mutate('enroll')}
          >
            Agree and share linked reports
          </Button>
        </>
      ) : null}
    </section>
  );
}
