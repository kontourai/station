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
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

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
        action={{ label: 'Retry', onClick: () => void status.refetch() }}
      />
    );
  const data = status.data;
  if (!data) return null;
  const busy = change.isPending || status.isFetching;
  return (
    <section className="content-stack" aria-label="Installation analytics">
      <h3>Installation analytics</h3>
      <p>
        A random code lets Kontour link this Station’s reports across days.
        These replace anonymous counts for Kontour.
      </p>
      <p>
        This covers everyone using this Station. Only agree if you can make this
        choice for them.
      </p>
      <ul>
        <li>
          Reports include the UTC day, first day of sharing, usage group,
          operating system, version and channel.
        </li>
        <li>
          We count completed, failed and canceled turns. No prompts, names or
          paths.
        </li>
        <li>
          Kontour keeps reports for up to 90 days. Deleted reports may remain in
          backups for 30 days.
        </li>
      </ul>
      <p>
        Stopping restores your saved sharing choice. To stop all automatic
        reports, select “Don’t share”.
      </p>
      {change.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t confirm the change. Check the status and try again."
        />
      )}
      {data.enrolled ? (
        <>
          <p>
            {data.active ? 'Sharing' : 'Stopped or paused'} · {data.population}{' '}
            · {data.pending} pending · {data.expired} expired
          </p>
          <details>
            <summary>
              Recent acknowledged reports ({data.history.length})
            </summary>
            {data.history.length === 0 ? (
              <Empty
                variant="compact"
                label="Reports appear here after Kontour confirms receipt"
              />
            ) : (
              <ul>
                {data.history.map((r) => (
                  <li key={r.day}>
                    {r.day} · {r.version} · {r.completed} completed · {r.failed}{' '}
                    failed · {r.aborted} canceled
                  </li>
                ))}
              </ul>
            )}
          </details>
          <ActionRow
            overflowLabel="Linked report actions"
            secondary={
              <Button
                type="button"
                disabled={busy}
                onClick={() => setErase(!erase)}
              >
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
          <label htmlFor={groupId}>
            Usage group{' '}
            <Select
              id={groupId}
              value={population}
              disabled={busy}
              onChange={(e) => setPopulation(e.target.value)}
            >
              <option value="external">Regular use</option>
              <option value="internal">Kontour internal</option>
              <option value="test">Testing</option>
            </Select>
          </label>
          <Button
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
