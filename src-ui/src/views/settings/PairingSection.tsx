import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { ManagedRemoteClientsNote } from '../../components/managed/ManagedRemoteClientsNote';
import { PageRow } from '../../components/PageRow';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useManagedRemoteClientsLimit } from '../../hooks/useManagedRemoteClientsRefusal';
import { useLocale } from '../../i18n/LocaleContext';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { hasLocalStationForProfile } from '../../platform/client-origin-surface';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { STATION_PATH, stationSectionPath } from '../station/station-sections';
import { SettingsToggle } from './feature-toggle';
import { OwnAccessTokensPanel } from './OwnAccessTokensPanel';
import { SettingsSection } from './SettingsSection';
import { localizedSettingsTargetLabel, settingsRow } from './settings-catalog';

export function PairingSection() {
  const locale = useLocale();
  const profile = usePlatformProfile();
  const { isMobile } = profile;
  const canInviteDevice = hasLocalStationForProfile(profile);
  // #4519: the Station's managed policy allows no remote clients.
  const policyLimit = useManagedRemoteClientsLimit();
  const managedRefusal = canInviteDevice ? policyLimit : undefined;
  const { openLastStationOnLaunch } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  return (
    // A glyph already on `ui-glyph-coverage-allowlist.json` rather than a new
    // one: that list is recorded debt (#1704 is shrinking it).
    <SettingsSection
      icon="▦"
      title={locale.ui('Pairing')}
      id="section-pairing"
      // #3557: the section's one action, compact on its header line. It
      // carries the catalog row, so a deep link lands on (and focuses) it.
      action={
        canInviteDevice ? undefined : (
          <Button
            {...locale.textProps}
            id="connect-phone"
            size="sm"
            className="settings__header-action"
            onClick={() => openConnectionsModal({ mode: 'pair-device' })}
          >
            {locale.ui('Connect phone')}
          </Button>
        )
      }
    >
      {/* Devices, people and other Stations live on the Station page; this is
          the way there. */}
      <PageRow
        {...settingsRow('station-page')}
        label="Station"
        description="Devices with access, people and other Stations are on the Station page."
        control={
          <InlineLink to={STATION_PATH} className="tap-target">
            {locale.ui('Open the Station page')}
          </InlineLink>
        }
      />
      {/* Moved to the Station page, beside the devices it lets find this one. */}
      {canInviteDevice && !managedRefusal && (
        <PageRow
          id="lan-discovery"
          data-catalog-id="lan-discovery"
          label={locale.ui('Let nearby devices find this Station')}
          description="On the Station page, under Devices with access."
          control={
            <InlineLink
              to={stationSectionPath('devices')}
              className="tap-target"
            >
              {locale.ui('Open Devices with access')}
            </InlineLink>
          }
        />
      )}
      {isMobile && (
        <div {...settingsRow('open-last-station')} tabIndex={-1}>
          <SettingsToggle
            className="settings__feature-toggle"
            checked={openLastStationOnLaunch}
            onChange={() =>
              setDeviceSetting(
                'openLastStationOnLaunch',
                !openLastStationOnLaunch,
              )
            }
            label={localizedSettingsTargetLabel('open-last-station', locale)}
            describedBy="open-last-station-description"
          >
            <div>
              <div {...locale.textProps} className="settings__toggle-name">
                {locale.ui('Open last Station on launch')}
              </div>
              <div
                className="settings__toggle-detail"
                id="open-last-station-description"
              >
                Reconnect to the Station you last selected when this phone
                opens. Turn off to open the default Station instead. Applies on
                the next launch.
              </div>
            </div>
          </SettingsToggle>
        </div>
      )}
      {managedRefusal ? (
        <ManagedRemoteClientsNote
          summary={managedRefusal}
          className="settings__section-note"
          id="pairing-managed-refusal"
        />
      ) : canInviteDevice ? null : (
        <p className="settings__section-note">
          Scan a QR code or enter a pairing code to connect this phone to
          another Station.
        </p>
      )}
      {/* #3557: a person's own tokens, beside the device they act from. It
          renders nothing unless this device is tied to a person. */}
      <OwnAccessTokensPanel />
    </SettingsSection>
  );
}
