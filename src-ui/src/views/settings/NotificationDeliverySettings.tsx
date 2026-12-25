import { type NotificationUrgency } from '@kontourai/station-contracts/notification';
import {
  type AgentNotificationLevel,
  DEFAULT_NOTIFICATION_SURFACE,
  defaultNotificationPreferences,
  type NotificationPreferencesPatch,
  type NotificationSurfacePreference,
} from '@kontourai/station-contracts/notification-preferences';
import {
  useNotificationPreferencesQuery,
  usePairedDevicesQuery,
  usePatchNotificationPreferencesMutation,
  useUpdateNotificationPreferencesMutation,
} from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { ToastSettings } from '../../components/notifications/ToastSettings';
import {
  ErrorState,
  ReadFailure,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../../components/state';
import { TimeField } from '../../components/TimeField';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import {
  describeFailedAction,
  describeReadFailure,
  describeStationFailure,
  describeWriteFailure,
} from '../../utils/stationFailure';
import { HiddenWarnings } from './HiddenWarnings';

const LEVELS: Array<{ value: AgentNotificationLevel; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'attention-only', label: 'Requests and failures' },
  { value: 'off', label: 'Off (inbox only)' },
];

const URGENCIES: Array<{ value: NotificationUrgency; label: string }> = [
  { value: 'info', label: 'Everything' },
  { value: 'done', label: 'Finished and above' },
  { value: 'failed', label: 'Failures and above' },
  { value: 'attention', label: 'Only when needed' },
];

const DEFAULT_QUIET_HOURS = {
  start: '22:00',
  end: '07:00',
  allowAttention: true,
};

/** Quiet hours are read in the person's zone on the server; this is it. */
function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Station-wide delivery preferences (#2586): how far notifications may
 * interrupt beyond the inbox. Every change saves at once as a PATCH of
 * that one field; there is no draft state to lose.
 */
export default function NotificationDeliverySettings() {
  const { namespace } = useAuthorityPersistence();
  const inbox = useSurfaceVisibilityFlags().has('notification-inbox');
  return (
    <>
      {inbox && <ToastSettings />}
      <NotificationDeliveryPreferences />
      {namespace && <HiddenWarnings />}
    </>
  );
}

function NotificationDeliveryPreferences() {
  const id = useId();
  const [devicesOpen, setDevicesOpen] = useState(false);
  const preferences = useNotificationPreferencesQuery();
  const update = useUpdateNotificationPreferencesMutation();
  const patch = usePatchNotificationPreferencesMutation();
  const devices = usePairedDevicesQuery();
  const deviceFailure = useRetainedReadFailure(devices);

  if (preferences.isLoading) {
    return <SkeletonBlock count={1} label="Loading notification delivery" />;
  }
  if (preferences.error || !preferences.data) {
    // Only a saved file the server cannot read is replaced by a reset; a
    // transient failure (offline, 5xx) must never offer to wipe the
    // person's choices. The SDK sends the unreadable revision as If-Match,
    // so the reset loses to anyone who repaired the file meanwhile.
    const unreadable =
      (preferences.error as { code?: string } | null)?.code ===
      'preferences_unreadable';
    return (
      <ErrorState
        title={
          unreadable && update.error
            ? "Couldn't reset notification delivery"
            : "Couldn't load the notification delivery settings"
        }
        description={
          unreadable && update.error
            ? describeWriteFailure(update.error)
            : describeReadFailure(preferences.error)
        }
        action={
          unreadable ? (
            <Button
              size="sm"
              pending={update.isPending}
              onClick={() => update.mutate(defaultNotificationPreferences())}
            >
              Reset to defaults
            </Button>
          ) : (
            <Button size="sm" onClick={() => void preferences.refetch()}>
              Retry
            </Button>
          )
        }
      />
    );
  }

  const current = preferences.data;
  // One field at a time, applied server-side: a mute made elsewhere in the
  // meantime is never overwritten by this screen's older copy.
  const save = (next: NotificationPreferencesPatch) => patch.mutate(next);
  const disabled = patch.isPending || update.isPending;
  const quiet = current.quietHours;
  const activeDevices = (devices.data ?? []).filter(
    (device) => device.revokedAt === null,
  );

  const failedDevice =
    devicesOpen &&
    activeDevices.find(
      (device) => patch.variables?.perSurface?.[`device:${device.id}`],
    );
  const saveFailure = patch.error && (
    <ErrorState
      variant="compact"
      mark="glyph"
      title={
        'code' in patch.error && patch.error.code === 'invalid_preferences'
          ? 'Check the saved settings or update Station.'
          : describeFailedAction(
              "Couldn't confirm the change.",
              describeStationFailure(
                patch.error,
                undefined,
                undefined,
                undefined,
                { kind: 'write' },
              ),
            )
      }
      action={
        <Button
          size="sm"
          pending={preferences.isFetching}
          onClick={() => {
            patch.reset();
            void preferences.refetch();
          }}
        >
          Reload settings
        </Button>
      }
    />
  );

  return (
    <fieldset
      className="settings__notification-sounds"
      data-testid="notification-delivery"
    >
      <legend>Notification delivery</legend>
      <p className="settings__notification-sounds-help">
        All notifications stay in your inbox.
      </p>
      <div className="settings__notification-delivery">
        <label
          htmlFor={`${id}-agents`}
          className="settings__notification-field"
        >
          <span>Agent notifications</span>
          <Select
            id={`${id}-agents`}
            value={current.agentNotifications}
            disabled={disabled}
            onChange={(event) =>
              save({
                agentNotifications: event.currentTarget
                  .value as AgentNotificationLevel,
              })
            }
          >
            {LEVELS.map((level) => (
              <option key={level.value} value={level.value}>
                {level.label}
              </option>
            ))}
          </Select>
        </label>
        <Checkbox
          checked={quiet !== undefined}
          disabled={disabled}
          onChange={(enabled) =>
            save({
              quietHours: enabled
                ? { ...DEFAULT_QUIET_HOURS, timeZone: browserTimeZone() }
                : null,
            })
          }
        >
          Quiet hours
        </Checkbox>
        {quiet && (
          <>
            <div className="settings__notification-sounds-grid">
              <label
                htmlFor={`${id}-start`}
                className="settings__notification-field"
              >
                <span>Quiet hours start</span>
                <TimeField
                  id={`${id}-start`}
                  value={quiet.start}
                  disabled={disabled}
                  refuse={(next) =>
                    next === quiet.end
                      ? 'Start and end can’t be the same time.'
                      : undefined
                  }
                  onChange={(start) => save({ quietHours: { start } })}
                />
              </label>
              <label
                htmlFor={`${id}-end`}
                className="settings__notification-field"
              >
                <span>Quiet hours end</span>
                <TimeField
                  id={`${id}-end`}
                  value={quiet.end}
                  disabled={disabled}
                  refuse={(next) =>
                    next === quiet.start
                      ? 'Start and end can’t be the same time.'
                      : undefined
                  }
                  onChange={(end) => save({ quietHours: { end } })}
                />
              </label>
            </div>
            <Checkbox
              checked={quiet.allowAttention}
              disabled={disabled}
              onChange={(allowAttention) =>
                save({ quietHours: { allowAttention } })
              }
            >
              Let urgent requests through during quiet hours
            </Checkbox>
          </>
        )}
      </div>
      {!failedDevice && saveFailure}
      {deviceFailure && (
        <ReadFailure
          failure={deviceFailure}
          thing="paired devices"
          onRetry={() => void devices.refetch()}
        />
      )}
      {activeDevices.length > 0 && (
        <>
          <DisclosureToggle
            className="settings__device-alerts"
            expanded={devicesOpen}
            onToggle={() => setDevicesOpen(!devicesOpen)}
            controls={devicesOpen ? `${id}-devices` : undefined}
          >
            Device alerts ({activeDevices.length})
          </DisclosureToggle>
          {devicesOpen && (
            <div
              id={`${id}-devices`}
              className="settings__notification-delivery"
            >
              {activeDevices.map((device) => {
                const surface = `device:${device.id}`;
                const surfacePrefs =
                  current.perSurface[surface] ?? DEFAULT_NOTIFICATION_SURFACE;
                const setSurface = (
                  next: Partial<NotificationSurfacePreference>,
                ) => save({ perSurface: { [surface]: next } });
                return (
                  <div key={device.id} className="settings__notification-field">
                    <span>{device.name}</span>
                    <Select
                      aria-label={`${device.name}: interrupt for`}
                      value={surfacePrefs.minUrgency}
                      disabled={disabled}
                      onChange={(event) =>
                        setSurface({
                          minUrgency: event.currentTarget
                            .value as NotificationUrgency,
                        })
                      }
                    >
                      {URGENCIES.map((urgency) => (
                        <option key={urgency.value} value={urgency.value}>
                          {urgency.label}
                        </option>
                      ))}
                    </Select>
                    <Checkbox
                      checked={surfacePrefs.hideContent}
                      disabled={disabled}
                      onChange={(hideContent) => setSurface({ hideContent })}
                    >
                      Hide content on the lock screen{' '}
                      <span className="sr-only">for {device.name}</span>
                    </Checkbox>
                    {device === failedDevice && saveFailure}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
