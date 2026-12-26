import type {
  ComputerAccessRequest,
  ComputerBinding,
} from '@kontourai/station-contracts/computer-access';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { LiveSurfaceCanvas } from '../../live-surface/LiveSurfaceCanvas';
import {
  COMPUTER_BLOCKER_COPY,
  ComputerAccessApiError,
  computerAccessApi,
  computerAccessKeys,
  describeComputerFailure,
} from './computerAccessApi';
import './ComputerAccessSection.css';
import { SettingDetails } from './SettingDetails';
import { SettingsSection } from './SettingsSection';
import { settingsRow } from './settings-catalog';

type Api = ReturnType<typeof computerAccessApi>;

function agentLabel(agent: ComputerAccessRequest['agent']) {
  return `${agent.projectSlug ?? 'Project'} · session ${agent.sessionId.slice(0, 8)}`;
}

/** Choose one exact running window for a pending request, then approve. */
function RequestApproval({
  api,
  apiBase,
  request,
}: {
  api: Api;
  apiBase: string;
  request: ComputerAccessRequest;
}) {
  const queryClient = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [control, setControl] = useState(false);
  const groupName = useId();
  const windows = useQuery({
    queryKey: computerAccessKeys.windows(apiBase),
    queryFn: ({ signal }) => api.windows(signal),
    enabled: choosing,
    retry: false,
    staleTime: 0,
  });
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: computerAccessKeys.status(apiBase),
    });
  const approve = useMutation({
    mutationFn: () => {
      const window = windows.data?.find(
        (candidate) => `${candidate.pid}:${candidate.windowId}` === picked,
      );
      if (!window) throw new Error('No window selected');
      return api.approve(request.requestId, {
        pid: window.pid,
        windowId: window.windowId,
        control,
      });
    },
    onSuccess: refresh,
  });
  const decline = useMutation({
    mutationFn: () => api.decline(request.requestId),
    onSuccess: refresh,
  });

  return (
    <li className="computer-access__item">
      <div className="computer-access__summary">
        <strong>{agentLabel(request.agent)}</strong>
        <span className="settings__field-hint">
          Asks to {request.wantsControl ? 'see and use' : 'see'} one window
          {request.reason ? `: “${request.reason}”` : ''}
        </span>
      </div>
      {choosing ? (
        <div className="computer-access__picker">
          {windows.isPending ? (
            <SkeletonBlock count={2} label="Loading open windows" />
          ) : windows.isError ? (
            <ErrorState
              variant="compact"
              title="Open windows could not be listed"
              description={describeComputerFailure(windows.error)}
              action={
                <Button size="sm" onClick={() => void windows.refetch()}>
                  Retry
                </Button>
              }
            />
          ) : windows.data.length === 0 ? (
            <p className="settings__field-hint">No open windows were found.</p>
          ) : (
            <fieldset className="computer-access__windows">
              <legend>Choose the window this session may use</legend>
              {windows.data.map((window) => {
                const key = `${window.pid}:${window.windowId}`;
                return (
                  <label key={key} className="computer-access__window">
                    <input
                      type="radio"
                      name={groupName}
                      checked={picked === key}
                      onChange={() => setPicked(key)}
                    />
                    <span>
                      <strong>{window.app || 'App'}</strong>{' '}
                      {window.title || 'Untitled window'}
                    </span>
                  </label>
                );
              })}
            </fieldset>
          )}
          {request.wantsControl ? (
            <label className="computer-access__window">
              <input
                type="checkbox"
                checked={control}
                onChange={(event) => setControl(event.target.checked)}
              />
              <span>
                Also allow clicking, scrolling and typing in this window
              </span>
            </label>
          ) : null}
          <div className="computer-access__actions">
            <Button
              size="sm"
              disabled={!picked || approve.isPending}
              onClick={() => approve.mutate()}
            >
              Approve
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void windows.refetch()}
            >
              Refresh windows
            </Button>
          </div>
        </div>
      ) : null}
      <div className="computer-access__actions">
        {choosing ? null : (
          <Button size="sm" onClick={() => setChoosing(true)}>
            Choose window
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          disabled={decline.isPending}
          onClick={() => decline.mutate()}
        >
          Decline
        </Button>
      </div>
      {approve.isError ? (
        <ErrorState
          variant="compact"
          title="Approval failed"
          description={describeComputerFailure(approve.error)}
        />
      ) : null}
    </li>
  );
}

/** An active binding: watch it live, take control, or revoke it. */
function BindingRow({
  api,
  apiBase,
  binding,
}: {
  api: Api;
  apiBase: string;
  binding: ComputerBinding;
}) {
  const queryClient = useQueryClient();
  const [watching, setWatching] = useState(false);
  const revoke = useMutation({
    mutationFn: () => api.revoke(binding.bindingId),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: computerAccessKeys.status(apiBase),
      }),
  });
  const title = `${binding.window.app || 'App'} — ${binding.window.title || 'Untitled window'}`;
  return (
    <li className="computer-access__item">
      <div className="computer-access__summary">
        <strong>{title}</strong>
        <span className="settings__field-hint">
          {agentLabel(binding.agent)} ·{' '}
          {binding.rights.control ? 'can see and use' : 'can see'} · until{' '}
          {new Date(binding.expiresAt).toLocaleTimeString()}
        </span>
      </div>
      <div className="computer-access__actions">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setWatching((value) => !value)}
          aria-expanded={watching}
        >
          {watching ? 'Hide window' : 'Watch'}
        </Button>
        <Button
          size="sm"
          disabled={revoke.isPending}
          onClick={() => revoke.mutate()}
        >
          Stop and revoke
        </Button>
      </div>
      {watching ? (
        <div className="computer-access__live">
          <LiveSurfaceCanvas
            apiBase={apiBase}
            surfaceId={binding.surfaceId}
            label={`Computer window: ${title}`}
            inputRequiresLease
          />
          <p className="settings__field-hint">
            Take control to pause the Agent and click or scroll yourself.
            Keyboard input is not sent from this view.
          </p>
        </div>
      ) : null}
      {revoke.isError ? (
        <ErrorState
          variant="compact"
          title="Revoke failed"
          description={describeComputerFailure(revoke.error)}
        />
      ) : null}
    </li>
  );
}

/**
 * Settings › Advanced › Computer access: the operator's opt-in, setup state,
 * Agent requests and approved windows. Off by default; turning it off ends
 * every binding at once.
 */
export function ComputerAccessSection() {
  const { apiBase } = useApiBase();
  const api = useMemo(() => computerAccessApi(apiBase), [apiBase]);
  const queryClient = useQueryClient();
  const key = computerAccessKeys.status(apiBase);
  const [recheck, setRecheck] = useState(false);
  const status = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.status(recheck, signal),
    refetchInterval: (query) => (query.state.data?.enabled ? 5000 : false),
    retry: false,
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.setEnabled(enabled),
    onSuccess: (next) => queryClient.setQueryData(key, next),
  });
  const descriptionId = useId();

  // Not the operator: the routes refuse, and the section stays out of the way.
  if (
    status.error instanceof ComputerAccessApiError &&
    status.error.status === 403
  )
    return null;

  return (
    <SettingsSection
      icon="◉"
      title="Computer access"
      id="section-computer-access"
    >
      <div {...settingsRow('computer-access')} tabIndex={-1}>
        {status.isPending ? (
          <SkeletonBlock count={2} label="Loading window access" />
        ) : status.isError ? (
          <ErrorState
            variant="compact"
            title="Computer access could not be read"
            description={describeComputerFailure(status.error)}
            action={
              <Button size="sm" onClick={() => void status.refetch()}>
                Retry
              </Button>
            }
          />
        ) : (
          <div className="computer-access">
            <div className="computer-access__toggle">
              <span className="computer-access__copy">
                <strong>Let agents ask to use a window</strong>
                <span id={descriptionId} className="settings__field-hint">
                  You pick each window and can take control or revoke it.
                  Screenshots go to the agent’s model provider.
                </span>
              </span>
              <Toggle
                checked={status.data.enabled}
                disabled={toggle.isPending}
                describedBy={descriptionId}
                label="Let agents ask to use a window"
                onChange={(next) => toggle.mutate(next)}
                showStateLabel
              />
            </div>
            {toggle.isError ? (
              <ErrorState
                variant="compact"
                title="Computer access could not be changed"
                description={describeComputerFailure(toggle.error)}
              />
            ) : null}
            {status.data.host.blockers.length > 0 ? (
              <div className="computer-access__blockers" role="status">
                <strong>Not ready on the Station computer</strong>
                <ul>
                  {status.data.host.blockers.map((blocker) => (
                    <li key={blocker}>
                      {COMPUTER_BLOCKER_COPY[blocker].text}
                      {COMPUTER_BLOCKER_COPY[blocker].details && (
                        <SettingDetails>
                          <p>{COMPUTER_BLOCKER_COPY[blocker].details}</p>
                        </SettingDetails>
                      )}
                    </li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setRecheck(true);
                    void api
                      .status(true)
                      .then((next) => queryClient.setQueryData(key, next))
                      .finally(() => setRecheck(false));
                  }}
                >
                  Check again
                </Button>
              </div>
            ) : status.data.enabled ? (
              <div className="settings__field-hint">
                Ready.
                <SettingDetails>
                  <p>
                    {status.data.host.platform}, cua-driver{' '}
                    {status.data.host.driver.version ?? 'without a version'}
                  </p>
                </SettingDetails>
              </div>
            ) : null}
            {status.data.enabled ? (
              <>
                <h3 className="computer-access__heading">Requests</h3>
                {status.data.requests.length === 0 ? (
                  <p className="settings__field-hint">
                    No agent is asking right now.
                  </p>
                ) : (
                  <ul className="computer-access__list">
                    {status.data.requests.map((request) => (
                      <RequestApproval
                        key={request.requestId}
                        api={api}
                        apiBase={apiBase}
                        request={request}
                      />
                    ))}
                  </ul>
                )}
                <h3 className="computer-access__heading">Approved windows</h3>
                {status.data.bindings.filter((b) => b.state === 'active')
                  .length === 0 ? (
                  <p className="settings__field-hint">
                    No window is shared with an Agent.
                  </p>
                ) : (
                  <ul className="computer-access__list">
                    {status.data.bindings
                      .filter((binding) => binding.state === 'active')
                      .map((binding) => (
                        <BindingRow
                          key={binding.bindingId}
                          api={api}
                          apiBase={apiBase}
                          binding={binding}
                        />
                      ))}
                  </ul>
                )}
              </>
            ) : null}
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
