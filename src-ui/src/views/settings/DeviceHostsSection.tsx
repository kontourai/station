import { inItsPlace, latePart } from '../../components/LazyBoundary';
import { Skeleton } from '../../components/state';
import { SettingsSection } from './SettingsSection';
import { settingsRow } from './settings-catalog';

/**
 * Settings › Device hosts (#1973): the section shell. Its anchor and heading
 * render with Settings; the panel (lists, forms, the connection test) is
 * lazy-loaded so it rides its own chunk.
 */
const DeviceHostsPanel = latePart(
  () =>
    import('./DeviceHostsPanel').then((module) => ({
      default: module.DeviceHostsPanel,
    })),
  inItsPlace('device hosts', <Skeleton variant="line" />),
);

export function DeviceHostsSection() {
  return (
    <SettingsSection icon="◉" title="Device hosts" id="section-device-hosts">
      <div {...settingsRow('device-hosts')} tabIndex={-1}>
        <DeviceHostsPanel />
      </div>
    </SettingsSection>
  );
}
