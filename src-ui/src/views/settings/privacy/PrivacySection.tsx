import type {
  TelemetryPublisherId,
  TelemetryPublisherStatus,
  TelemetryTier,
} from '@kontourai/station-contracts/product-telemetry';
import {
  useAnswerSharesQuery,
  useTelemetryDeliveryStatusQuery,
} from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { InlineLink } from '../../../components/InlineLink';
import {
  canChooseTelemetryTier,
  SHARING_LABELS,
  type TelemetryChoiceAuthority,
} from '../../../components/UsageSharingChoices';
import { useHostRequestAuthorityScope } from '../../../contexts/ApiBaseContext';
import { useDeviceSettings } from '../../../contexts/DeviceSettingsContext';
import type { TelemetryStatus } from '../../../hooks/useTelemetryStatus';
import type { AppConfig } from '../../../types';
import { OfflineReadingRow } from '../OfflineReadingSection';
import { SettingsSection } from '../SettingsSection';
import { PrivacyRow } from './PrivacyRow';
import { kontourLine, linksLine, monitoringLine } from './privacy-sentences';

/** Delivery status for the Station this page shows; its own server looks. */
export function useDeliveryStatus() {
  const scope = useHostRequestAuthorityScope();
  return useTelemetryDeliveryStatusQuery(scope?.apiBase ?? '', {
    requestScope: scope ?? undefined,
    enabled: scope !== null && scope !== undefined,
    refetchInterval: 60_000,
  });
}

/**
 * Privacy in one look: does anything leave this computer, and to whom? One row
 * for each receiver, and everything else one click further.
 */
export function PrivacySection({
  status,
  config,
  savedConfig,
  authority,
  readOnly,
  hrefForSection,
  onChange,
}: {
  status: TelemetryStatus | undefined;
  config: AppConfig;
  savedConfig: AppConfig;
  authority: TelemetryChoiceAuthority;
  readOnly: boolean;
  hrefForSection: (section: string) => string;
  onChange: (config: AppConfig) => void;
}) {
  const { developerToolsEnabled } = useDeviceSettings();
  const delivery = useDeliveryStatus();
  const shares = useAnswerSharesQuery();
  const now = Date.now();
  const kontour = kontourLine(status?.publishers.kontour);
  const links = linksLine(shares.data, now);
  const monitoring = monitoringLine(
    delivery.data,
    savedConfig.otelTelemetryEndpoint ?? undefined,
    now,
  );
  const ownReceiver =
    status?.publishers.operator?.endpointConfigured === true ||
    Boolean(savedConfig.productTelemetryEndpoint);
  const showMonitoring =
    developerToolsEnabled ||
    ownReceiver ||
    delivery.data?.otel.endpointConfigured === true ||
    Boolean(savedConfig.otelTelemetryEndpoint);
  const apps = Object.entries(status?.publishers ?? {}).filter(
    (entry): entry is [TelemetryPublisherId, TelemetryPublisherStatus] =>
      entry[0].startsWith('publisher:') &&
      entry[1]?.endpointConfigured === true,
  );
  return (
    <SettingsSection
      icon="◉"
      title="Sent from this computer"
      id="section-telemetry"
    >
      <PrivacyRow
        {...kontour}
        title="Usage numbers"
        to={hrefForSection('usage-numbers')}
      />
      <PrivacyRow
        {...links}
        title="Links to your answers"
        to={hrefForSection('answer-shares')}
      />
      {showMonitoring && (
        <PrivacyRow
          {...monitoring}
          title="Your own monitoring"
          to={hrefForSection('own-monitoring')}
        />
      )}
      {apps.map(([id, app]) => (
        <AppReportsRow
          key={id}
          id={id}
          app={app}
          choice={config.telemetryTier?.[id]}
          disabled={readOnly}
          may={(tier) =>
            canChooseTelemetryTier(
              authority,
              tier,
              [id],
              savedConfig.telemetryTier,
              app.reason === 'DNT',
            )
          }
          onChange={(tier) =>
            onChange({
              ...config,
              telemetryTier: { ...config.telemetryTier, [id]: tier },
            })
          }
        />
      ))}
      <h3 className="privacy-group">Kept on this device</h3>
      <OfflineReadingRow />
      <p className="privacy-note">
        Your messages go to the engine you pick for each chat, and elsewhere
        only if you set that up.{' '}
        <InlineLink to="/customize/engines">Your engines</InlineLink>
      </p>
    </SettingsSection>
  );
}

/** An app that can report to its own maker. Off until somebody turns it on. */
function AppReportsRow({
  id,
  app,
  choice,
  disabled,
  may,
  onChange,
}: {
  id: TelemetryPublisherId;
  app: TelemetryPublisherStatus;
  choice: TelemetryTier | undefined;
  disabled: boolean;
  may: (tier: TelemetryTier) => boolean;
  onChange: (tier: TelemetryTier) => void;
}) {
  const name = id.replace(/^publisher:(?:[a-f0-9]{24}\/)?/, '');
  const value = choice ?? app.userChoice ?? 'off';
  return (
    <PrivacyRow
      mark={app.tier === 'off' ? 'none' : 'out'}
      title={`Reports of the app ${name}`}
      description={
        app.reason === 'disclosure'
          ? 'Detailed waits for you to confirm what the app sends.'
          : 'They go to the app’s maker and can contain codes. Detailed adds a code that stays the same for a month.'
      }
      control={
        <Select
          aria-label={`Reports of the app ${name}`}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as TelemetryTier)}
        >
          {(['off', 'lite', 'full'] as const).map((tier) => (
            <option
              key={tier}
              value={tier}
              disabled={!may(tier) || (tier === 'full' && !app.fullAvailable)}
            >
              {SHARING_LABELS[tier]}
            </option>
          ))}
        </Select>
      }
    />
  );
}
