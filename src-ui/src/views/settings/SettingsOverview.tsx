import { useConnections } from '@kontourai/station-connect';
import {
  type DeviceNameSource,
  deriveDefaultDeviceName,
} from '@kontourai/station-connect/device-label';
import {
  useAgentsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { agentRunnability } from '../../components/agent-runnability';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { useStationConditions } from '../../components/notifications/StationConditions';
import { openStationDetails } from '../../components/notifications/stationDetailsEvents';
import { PageCallout } from '../../components/PageCallout';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useFeatureSettings } from '../../hooks/useFeatureSettings';
import { useIsMobile } from '../../hooks/useIsMobile';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import {
  resolveThemeMode,
  subscribeSystemThemeMode,
} from '../../lib/theme-mode';
import { useDesktopSetup } from '../../platform/native/desktopSetup';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { chatRegion } from '../../regions/region-model';
import { SettingsScopeBadge } from './SettingsScopeBadge';
import { settingsStationAccess } from './SettingsStationAccess';
import { StationOverviewTable } from './StationOverviewTable';
import { SETTINGS_OVERVIEW_AREAS } from './settings-overview-areas';
import './SettingsOverview.css';

type AreaScope = 'account' | 'device' | 'station';

function AreaCards({
  scope,
  values,
}: {
  scope: AreaScope;
  values?: Record<string, ReactNode>;
}) {
  return (
    <PageGroupList>
      {scope === 'device' && <CurrentDeviceRow />}
      {SETTINGS_OVERVIEW_AREAS.filter((area) => area.scope === scope).map(
        ({ title, href }) => (
          <PageRow
            key={title}
            title={title}
            to={href}
            status={values?.[title]}
          />
        ),
      )}
    </PageGroupList>
  );
}

function CurrentDeviceRow() {
  const { isTauri, productName } = usePlatformProfile();
  const hostAppName = isTauri ? productName : undefined;
  const [label, setLabel] = useState<string>();
  useEffect(() => {
    let current = true;
    const { userAgent, userAgentData } = navigator as Navigator &
      DeviceNameSource;
    void deriveDefaultDeviceName({
      userAgent,
      userAgentData,
      hostAppName,
    }).then((name) => {
      if (current) setLabel(name);
    });
    return () => {
      current = false;
    };
  }, [hostAppName]);
  return <PageRow title="Device" status={label} />;
}

export function SettingsOverview({
  access,
  hrefForSection,
}: {
  access: ReturnType<typeof settingsStationAccess>;
  hrefForSection: (section: string) => string;
}) {
  const isMobile = useIsMobile();
  const [setup] = useDesktopSetup(usePlatformProfile().isDesktop);
  const account = useAccountPreferences();
  const device = useDeviceSettings();
  const { settings: features } = useFeatureSettings();
  const regionModel = useRegionModelOptional();
  const dockPosition = regionModel
    ? chatRegion(regionModel.regions)
    : device.dockSlotPlacement;
  const resolvedTheme = useSyncExternalStore(subscribeSystemThemeMode, () =>
    resolveThemeMode(device.theme),
  );
  const accountValues = {
    Account:
      account.status === 'account'
        ? 'Signed in'
        : account.status === 'device'
          ? 'On this device'
          : account.status === 'loading'
            ? 'Loading'
            : 'Unavailable',
    Theme:
      device.theme === 'system'
        ? `System, ${resolvedTheme} now`
        : resolvedTheme === 'dark'
          ? 'Dark'
          : 'Light',
    'Chat and voice': plural(
      (
        account.data?.values.modelPickerPreferences ??
        device.modelPickerPreferences
      )?.favorites?.length ?? 0,
      'favorite',
    ),
  };
  const deviceValues = {
    'Show estimates': device.showEstimatedCosts ? 'On' : 'Off',
    Notifications: features.pushNotificationsEnabled ? 'Push on' : 'Push off',
    'Keyboard shortcuts': Object.keys(device.shortcutOverrides ?? {}).length
      ? 'Customized'
      : 'Defaults',
    'Chat layout': {
      bottom: 'Dock at the bottom',
      left: 'Dock on the left',
      right: 'Dock on the right',
    }[dockPosition ?? device.dockSlotPlacement],
    Sounds: Object.values(features.notificationSounds ?? {}).some(
      (sound) => sound !== 'none',
    )
      ? 'On'
      : 'Off',
    'Voice input': device.sttProvider ? 'Push to talk' : 'Off',
  };
  const { activeConnection } = useConnections();
  const name = useActiveStationName() ?? 'This Station';
  const condition = useStationConditions().find(({ tone }) => tone !== 'info');

  return (
    <div
      className="settings-overview content-stack"
      data-mobile={isMobile || undefined}
    >
      <p>
        What follows you, what stays on this device, and each Station you can
        reach.
      </p>
      {condition && (
        <PageCallout
          calloutId="settings-overview-attention"
          tone={condition.tone}
          title="Needs attention"
          ariaLabel="Needs attention"
          action={
            <Button
              size="sm"
              variant="ghost"
              tone="link"
              onClick={openStationDetails}
            >
              Review Station
            </Button>
          }
        >
          {condition.message}
        </PageCallout>
      )}
      <div className="settings-overview__scopes">
        <PageGroup
          label="You"
          description={
            <>
              {' '}
              <SettingsScopeBadge scope="account" />
            </>
          }
        >
          <AreaCards scope="account" values={accountValues} />
          <div className="settings-overview__group-action">
            <InlineLink to={hrefForSection('account-preferences')}>
              Open account
            </InlineLink>
          </div>
        </PageGroup>
        <PageGroup label="This device">
          <AreaCards scope="device" values={deviceValues} />
          <div className="settings-overview__group-action">
            <InlineLink to={hrefForSection('chat')}>
              Open layout and panes
            </InlineLink>
          </div>
        </PageGroup>
      </div>
      <div className="settings-overview__station-group">
        <PageGroup
          label="Your Stations"
          description={<SettingsScopeBadge scope="station" />}
        >
          <div className="settings-overview__connect">
            {setup && (
              <Button
                size="sm"
                onClick={() => openConnectionsModal({ mode: 'desktop-setup' })}
              >
                Set up on this computer
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => openConnectionsModal({ mode: 'connect-station' })}
            >
              Connect a Station
            </Button>
          </div>
          <StationOverviewTable name={name} access={access} />
          <p>Members can read Station settings. Owners can change them.</p>
          {activeConnection && (
            <PageGroup label={`Settings on ${name}`}>
              <AreaCards scope="station" />
            </PageGroup>
          )}
        </PageGroup>
      </div>
      {activeConnection && (
        <PageGroupList>
          <CustomizeSummary />
        </PageGroupList>
      )}
      <PageGroupList>
        <PageRow
          title="Feature previews"
          to={hrefForSection('feature-previews')}
        />
        <PageRow title="Help and about" to={hrefForSection('about')} />
      </PageGroupList>
    </div>
  );
}

function CustomizeSummary() {
  const { data: agents, catalogState } = useAgentsQuery();
  const { data: providers } = useModelConnectionsQuery();
  const { data: tools } = useIntegrationsQuery();
  const counts = [
    agents &&
      catalogState !== 'reconciling' &&
      `${plural(agents.filter((agent) => agentRunnability(agent).runnable).length, 'agent')} ready`,
    providers && plural(providers.length, 'provider'),
    tools && plural(tools.length, 'tool server'),
  ];
  return (
    <PageRow
      title="Customize"
      description={counts.filter(Boolean).join(' · ')}
      control={
        <InlineLink to="/customize" className="button button--secondary">
          Open Customize
        </InlineLink>
      }
    />
  );
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
