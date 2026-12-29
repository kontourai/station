import { useConnections } from '@kontourai/station-connect';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/Button';
import {
  type AgentActivityController,
  type AgentActivityEnableOutcome,
  describeAgentActivityError,
} from '../../platform/native/agentActivity';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { SettingsToggle } from './feature-toggle';

type LoadController = () => Promise<AgentActivityController | null>;

const loadAgentActivityController: LoadController = () =>
  import('../../platform/native/agentActivityRuntime').then((module) =>
    module.agentActivityController(),
  );

const STATUS_QUERY_KEY = ['native', 'agent-activity-status'] as const;

/**
 * "Agent activity on this phone": the Android app's Live Update card, or the
 * iOS app's Live Activity, for the active Station. Renders nothing unless
 * this is the Android or iOS app and its host reports `remote-push` as
 * enabled: an Android build carrying a push configuration, or an iOS build
 * with the Live Activity half. On iOS, while this Station is off, it also
 * stays hidden until the plugin says the build is signed for push, since
 * nothing else there could ever turn it on. A
 * Station that is already on stays visible so it can be turned off.
 */
export function AgentActivitySetting({
  loadController = loadAgentActivityController,
}: {
  loadController?: LoadController;
}) {
  const { target } = usePlatformProfile();
  const phoneApp = target === 'android' || target === 'ios';
  const [controller, setController] = useState<AgentActivityController | null>(
    null,
  );
  useEffect(() => {
    // Only the phone plugins exist; nothing else is worth loading.
    if (!phoneApp) return;
    let live = true;
    loadController().then(
      (loaded) => {
        if (live) setController(loaded);
      },
      () => {
        if (live) setController(null);
      },
    );
    return () => {
      live = false;
    };
  }, [phoneApp, loadController]);
  if (!phoneApp || !controller) return null;
  return (
    <AgentActivityControl controller={controller} iosApp={target === 'ios'} />
  );
}

function AgentActivityControl({
  controller,
  iosApp,
}: {
  controller: AgentActivityController;
  iosApp: boolean;
}) {
  const { apiBase, activeConnection } = useConnections();
  const environmentId = activeConnection?.environmentId ?? null;
  const queryClient = useQueryClient();
  // The registration is device-local state the controller owns; re-read it
  // for the active Station and after every change.
  const [registration, setRegistration] = useState<ReturnType<
    AgentActivityController['registration']
  > | null>(null);
  const readRegistration = useCallback(() => {
    setRegistration(
      environmentId ? controller.registration(environmentId) : null,
    );
  }, [controller, environmentId]);
  useEffect(readRegistration, [readRegistration]);

  const status = useQuery({
    queryKey: STATUS_QUERY_KEY,
    queryFn: () => controller.status(),
    // The person may come back from Android settings having changed either
    // switch; read the phone again rather than trusting an old answer.
    refetchOnWindowFocus: 'always',
    staleTime: 0,
    retry: false,
  });

  const settle = () => {
    readRegistration();
    void queryClient.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
  };

  const [outcome, setOutcome] = useState<
    AgentActivityEnableOutcome['status'] | null
  >(null);
  const change = useMutation({
    mutationFn: async (turnOn: boolean) => {
      if (!environmentId) throw new Error('Connect to a Station first.');
      const target = { environmentId, apiBase };
      if (!turnOn) {
        await controller.disable(target);
        return null;
      }
      return (await controller.enable(target)).status;
    },
    onMutate: () => setOutcome(null),
    onSuccess: (result) => setOutcome(result),
    onSettled: settle,
  });

  const openSettings = useMutation({
    mutationFn: () => controller.openLiveUpdateSettings(),
  });

  const on = registration !== null;
  const phone = status.data;
  const iosUnavailable = phone?.platform === 'ios' && !phone.pushConfigured;
  // iOS: without a push-signed build there is nothing to offer,
  // so show nothing rather than a switch that can never turn on — unless
  // this Station is already on, which must stay visible so it can be turned
  // off. A status that failed still renders, so its error is seen.
  if (iosApp && !on && (status.isPending || iosUnavailable)) return null;
  const android = phone?.platform !== 'ios' ? phone : undefined;
  const ios = phone?.platform === 'ios' ? phone : undefined;
  // On iOS a build without push is `iosUnavailable` above; the outcome is
  // still reachable if `push_token` disagrees with `status`.
  const unconfigured =
    outcome === 'unconfigured' || (!ios && phone?.pushConfigured === false);
  const notificationsOff =
    outcome === 'notifications-disabled' ||
    (on && android?.notificationsEnabled === false);
  const promotionOff =
    on && android?.liveUpdatesSupported === true && !android.promotionAllowed;
  const cardOff =
    !iosUnavailable &&
    ios?.liveActivitiesSupported === true &&
    !ios.liveActivitiesEnabled;
  // The card alone alerts only while it can be seen.
  const alertsMissing =
    on && registration.platform === 'ios' && !registration.alertToken;

  const alertsOnly =
    !alertsMissing &&
    (cardOff ||
      ios?.liveActivitiesSupported === false ||
      (registration?.platform === 'ios' && !registration.token));

  const openSettingsButton = (
    <Button
      size="sm"
      pending={openSettings.isPending}
      onClick={() => openSettings.mutate()}
    >
      Open Settings
    </Button>
  );

  return (
    <div className="settings__notif-subscribe" data-testid="agent-activity">
      <SettingsToggle
        className="settings__toggle-row"
        checked={on}
        disabled={change.isPending || !environmentId || (!on && unconfigured)}
        onChange={() => change.mutate(!on)}
        describedBy="agent-activity-desc"
        label="Agent activity on this phone"
      >
        <div>
          <div className="settings__toggle-label">
            Agent activity on this phone
          </div>
          <div className="settings__toggle-desc" id="agent-activity-desc">
            {alertsOnly
              ? 'Alerts you when something needs you, even when Station is closed.'
              : iosApp && !alertsMissing
                ? 'Alerts you when something needs you, and shows running agents in a card, even when Station is closed.'
                : 'Shows running agents, and anything waiting on you, in a card on this phone even when Station is closed.'}
          </div>
        </div>
      </SettingsToggle>
      {!environmentId && (
        <div className="settings__toggle-desc">
          Connect to a Station to turn this on.
        </div>
      )}
      {unconfigured && (
        <div className="settings__toggle-desc">
          This build has no push configuration.
        </div>
      )}
      {notificationsOff && (
        <div className="settings__notif-error">
          Notifications for Station are off. Turn them on in{' '}
          {iosApp ? "the iPhone's Settings" : 'Android settings'}.
        </div>
      )}
      {promotionOff && (
        <div className="settings__notif-subscribed">
          <span className="settings__toggle-desc">
            Live Updates are off, so the card stays in the notification shade.
          </span>
          <Button
            size="sm"
            pending={openSettings.isPending}
            onClick={() => openSettings.mutate()}
          >
            Allow Live Updates
          </Button>
        </div>
      )}
      {on && iosUnavailable && (
        <div className="settings__toggle-desc">
          This build can no longer get alerts or a card. Turn this off to stop
          the Station sending them.
        </div>
      )}
      {cardOff && (
        <div className="settings__notif-subscribed">
          <span className="settings__toggle-desc">
            {alertsMissing
              ? "The lock-screen card is off in the iPhone's Settings, so nothing alerts you here yet."
              : "The lock-screen card is off in the iPhone's Settings. Alerts work without it."}
          </span>
          {openSettingsButton}
        </div>
      )}
      {alertsMissing && !iosUnavailable && (
        <div className="settings__notif-subscribed">
          <span className="settings__toggle-desc">
            {outcome === 'enabled'
              ? "Notifications for Station are off in the iPhone's Settings."
              : cardOff
                ? "Alerts aren't allowed on this iPhone yet."
                : "Alerts aren't allowed on this iPhone yet. Only the card alerts you."}
          </span>
          {outcome === 'enabled' ? (
            !cardOff && openSettingsButton
          ) : (
            <Button
              size="sm"
              pending={change.isPending}
              onClick={() => change.mutate(true)}
            >
              Allow notifications
            </Button>
          )}
        </div>
      )}
      {change.error && (
        <div className="settings__notif-error" role="alert">
          {describeAgentActivityError(change.error)}
        </div>
      )}
      {status.error && (
        <div className="settings__notif-error" role="alert">
          {describeAgentActivityError(status.error)}
        </div>
      )}
    </div>
  );
}
