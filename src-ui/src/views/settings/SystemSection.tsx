import { ACCOUNT_PREFERENCE_KEYS } from '@kontourai/station-contracts/account-preferences';
import type { SettingProvenanceEntry } from '@kontourai/station-contracts/settings-registry';
import { DEFAULT_UPDATE_DOWNLOAD_POLICY } from '@kontourai/station-contracts/system-status';
import { useSystemStatusForApiBaseQuery } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { SettingsGlyph } from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { ChangelogPreference } from '../../components/updates/ChangelogPreference';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import type { AppConfig } from '../../types';
import {
  BuildProvenance,
  InstalledAppBuildProvenance,
} from './BuildProvenance';
import { ConnectedServerUpdates } from './ConnectedServerUpdates';
import { DesktopUpdateCheck } from './DesktopUpdateCheck';
import { DownloadPolicyOptions } from './DownloadPolicyOptions';
import { CopyValue, SettingDetails } from './SettingDetails';
import { ManagedFieldset, ManagedSettingBadge } from './SettingRowStatus';
import { SettingsSection } from './SettingsSection';
import { StationNameControl } from './StationNameControl';
import { settingsRow } from './settings-catalog';
import { buildDeviceResetPlan } from './station-reset';

export function SystemSection({
  apiBase,
  config,
  onChange,
  onExport,
  onImport,
  onResetToDefaults,
  hasUnsavedChanges = false,
  provenance,
}: {
  apiBase: string;
  config: AppConfig;
  onChange: (config: AppConfig) => void;
  onExport: () => void;
  onImport: (file: File) => Promise<void>;
  onResetToDefaults: () => void;
  /**
   * A reset writes what the server currently stores; the draft on screen is
   * not part of it. Pressing Save afterwards would re-store exactly the
   * values the reset just cleared, so the reset is refused until the form
   * agrees with the server.
   */
  hasUnsavedChanges?: boolean;
  /** #4517: per-setting provenance, for the managed policy's badge and lock. */
  provenance?: Record<string, SettingProvenanceEntry>;
}) {
  const importFile = useRef<HTMLInputElement>(null);
  const [buildDetailsOpen, setBuildDetailsOpen] = useState(false);
  const stationName = useThisStationName() ?? '';
  const platformProfile = usePlatformProfile();
  // #2144 slice 6 item F. Local state and local hooks: unlike the Station
  // reset, this needs neither the draft config nor a server request, so
  // threading it through the page would buy nothing.
  const deviceSettings = useDeviceSettings();
  const { resetDeviceSettings } = useDeviceSettingsActions();
  const [showDeviceResetModal, setShowDeviceResetModal] = useState(false);
  const account = useAccountPreferences();
  const deviceResetPlan = buildDeviceResetPlan(
    account.status === 'account'
      ? {
          ...deviceSettings,
          featureSettings:
            deviceSettingsStore.getEnvelope().values.featureSettings,
        }
      : deviceSettings,
    account.status === 'account' ? ACCOUNT_PREFERENCE_KEYS : [],
  );

  return (
    <SettingsSection
      icon={<SettingsGlyph />}
      title="System"
      id="section-system"
    >
      {platformProfile.isDesktop && (
        <div
          className="settings__field"
          {...settingsRow('desktop-app-updates')}
          tabIndex={-1}
        >
          <DesktopUpdateCheck title="Desktop app updates" />
        </div>
      )}

      <div {...settingsRow('station-name')} tabIndex={-1}>
        <StationNameControl currentName={stationName} />
      </div>

      <div {...settingsRow('show-release-notes')} tabIndex={-1}>
        <ChangelogPreference />
      </div>

      {/* The card's own "Server · {name}" heading labels this row; a row
          title above it would name the same server twice. */}
      <section
        className="settings__field"
        {...settingsRow('core-app-updates')}
        aria-labelledby="core-app-updates-heading"
        tabIndex={-1}
      >
        <ConnectedServerUpdates
          headingId="core-app-updates-heading"
          downloadPolicy={
            <div
              className="settings__field"
              {...settingsRow('server-update-download-policy')}
              tabIndex={-1}
            >
              <label
                className="settings__field-label"
                htmlFor="serverUpdateDownloadPolicy"
              >
                {settingsRow('server-update-download-policy').title}
              </label>
              <ManagedSettingBadge
                provenance={provenance?.serverUpdateDownloadPolicy}
              />
              <ManagedFieldset
                provenance={provenance?.serverUpdateDownloadPolicy}
              >
                <Select
                  id="serverUpdateDownloadPolicy"
                  value={
                    config.serverUpdateDownloadPolicy ??
                    DEFAULT_UPDATE_DOWNLOAD_POLICY
                  }
                  onChange={(event) =>
                    onChange({
                      ...config,
                      serverUpdateDownloadPolicy: event.target
                        .value as AppConfig['serverUpdateDownloadPolicy'],
                    })
                  }
                >
                  <DownloadPolicyOptions />
                </Select>
              </ManagedFieldset>
              <span className="settings__field-hint">
                For a Station service installed from a release archive: when it
                downloads an available update by itself. It never restarts
                without you.
              </span>
            </div>
          }
        />
      </section>

      <details
        {...settingsRow('deployed-build')}
        tabIndex={-1}
        onToggle={(event) => setBuildDetailsOpen(event.currentTarget.open)}
      >
        <summary>Build details</summary>
        {platformProfile.isTauri ? (
          <InstalledAppBuildProvenance
            build={platformProfile.clientBuild}
            development={platformProfile.isDevBuild}
          />
        ) : null}
        {buildDetailsOpen && <ConnectedBuildDetails apiBase={apiBase} />}
      </details>

      <div
        className="settings__field"
        {...settingsRow('log-level')}
        tabIndex={-1}
      >
        <label className="settings__field-label" htmlFor="logLevel">
          {settingsRow('log-level').title}
        </label>
        <ManagedSettingBadge provenance={provenance?.logLevel} />
        <ManagedFieldset provenance={provenance?.logLevel}>
          <Select
            id="logLevel"
            value={config.logLevel || 'info'}
            onChange={(event) =>
              onChange({
                ...config,
                logLevel: event.target.value as AppConfig['logLevel'],
              })
            }
          >
            <option value="error">Error</option>
            <option value="warn">Warning</option>
            <option value="info">Info</option>
            <option value="debug">Debug</option>
            <option value="trace">Trace</option>
          </Select>
        </ManagedFieldset>
        <span className="settings__field-hint">
          Choose how much detail Station logs.
        </span>
      </div>

      <div
        className="settings__field"
        {...settingsRow('backup-restore')}
        tabIndex={-1}
      >
        <span className="settings__field-label">
          {settingsRow('backup-restore').title}
        </span>
        <div className="settings__export-row">
          <Button variant="secondary" onClick={onExport}>
            Export Settings
          </Button>
          <Button
            variant="secondary"
            onClick={() => importFile.current?.click()}
          >
            Import Settings
          </Button>
          <input
            ref={importFile}
            type="file"
            accept=".json"
            aria-label="Settings file to import"
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (file) await onImport(file);
              event.target.value = '';
            }}
          />
        </div>
        <span className="settings__field-hint">
          Save the settings of this Station and this device to a file, or load
          them. Projects, chats and sign-ins are not in it.
        </span>
        <SettingDetails>
          <p>
            Your account preferences stay with your account. For a full backup,
            stop Station and run this command:
          </p>
          <CopyValue label="backup command" value="station home backup" />
        </SettingDetails>
      </div>

      {/* #2144 slice 6 item F. Its own control beside the Station reset,
          because the two clear different stores: the Station reset says in
          its own hint that settings on this device are not affected, and
          before this there was no way to undo a device's choices at all. */}
      <div
        className="settings__danger"
        {...settingsRow('reset-device-defaults')}
        tabIndex={-1}
      >
        {/* Shaped like its Station-scope sibling below: the button carries
            the row's visible name, and the hint explains it. A separate
            label span would have repeated the button's own words. */}
        <Button
          variant="danger"
          disabled={deviceResetPlan.keys.length === 0}
          onClick={() => setShowDeviceResetModal(true)}
        >
          Restore device defaults
        </Button>
        <span className="settings__field-hint">
          {deviceResetPlan.keys.length === 0
            ? // Scoped to what the plan computes: it considers
              // PREFERENCE_DEVICE_KEYS only, so "every setting on this
              // device" claimed more than it had looked at.
              'Every setting you can restore here is already at its default.'
            : `Restores ${deviceResetPlan.keys.length} setting${deviceResetPlan.keys.length === 1 ? '' : 's'} you have changed on this device. Window layout, panel sizes and guided-run progress are not touched, and nothing on the Station changes.`}
        </span>
      </div>

      <ConfirmModal
        isOpen={showDeviceResetModal}
        title="Restore device defaults"
        message={`This restores ${deviceResetPlan.keys.length} ${deviceResetPlan.keys.length === 1 ? 'setting on this device to its default' : 'settings on this device to their defaults'}: ${deviceResetPlan.labels.join(', ')}. Window layout, panel sizes and guided-run progress are left as they are, and no Station setting changes. This cannot be undone.`}
        confirmLabel="Restore"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => {
          setShowDeviceResetModal(false);
          // One envelope write for the whole plan: N sequential resets
          // published N partly-restored snapshots.
          resetDeviceSettings(deviceResetPlan.keys);
        }}
        onCancel={() => setShowDeviceResetModal(false)}
      />

      <div
        className="settings__danger"
        {...settingsRow('reset-defaults')}
        tabIndex={-1}
      >
        <Button
          variant="danger"
          disabled={hasUnsavedChanges}
          onClick={onResetToDefaults}
        >
          Reset Station settings
        </Button>
        <span className="settings__field-hint">
          Restores most Station settings to their defaults. Device settings are
          kept.
        </span>
        {hasUnsavedChanges && (
          <span className="settings__field-hint">
            Save or discard your changes first.
          </span>
        )}
      </div>
    </SettingsSection>
  );
}

function ConnectedBuildDetails({ apiBase }: { apiBase: string }) {
  const { data } = useSystemStatusForApiBaseQuery(apiBase, 60_000);
  return <BuildProvenance build={data?.build} />;
}
