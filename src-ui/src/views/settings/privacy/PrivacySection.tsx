import type {
  TelemetryPublisherId,
  TelemetryPublisherStatus,
  TelemetryTier,
} from '@kontourai/station-contracts/product-telemetry';
import { useTelemetryDeliveryStatusQuery } from '@kontourai/station-sdk';
import { ChoiceMenu } from '../../../components/ChoiceMenu';
import { PageSection } from '../../../components/PageSection';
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
import { useLiveAnswerShares } from '../useLiveAnswerShares';
import { PrivacyRow } from './PrivacyRow';
import {
  collectorLine,
  kontourLine,
  linksLine,
  monitoringLine,
  ownReceiverLine,
} from './privacy-sentences';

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
  statusFailed,
  config,
  savedConfig,
  authority,
  ownReceiverHost,
  readOnly,
  hrefForSection,
  onChange,
}: {
  status: TelemetryStatus | undefined;
  statusFailed: boolean;
  config: AppConfig;
  savedConfig: AppConfig;
  authority: TelemetryChoiceAuthority;
  /** Where a receiver of one's own is, also when the environment names it. */
  ownReceiverHost?: string;
  readOnly: boolean;
  hrefForSection: (section: string) => string;
  onChange: (config: AppConfig) => void;
}) {
  const { developerToolsEnabled } = useDeviceSettings();
  const delivery = useDeliveryStatus();
  const shares = useLiveAnswerShares();
  const now = Date.now();
  const kontour = kontourLine(status?.publishers.kontour, statusFailed);
  const links = linksLine(shares.data, shares.isError);
  const monitoring = monitoringLine(
    collectorLine(
      delivery.data,
      savedConfig.otelTelemetryEndpoint ?? undefined,
      now,
      delivery.isError,
    ),
    ownReceiverLine(
      status?.publishers.operator,
      delivery.data?.product,
      ownReceiverHost,
      now,
      statusFailed,
    ),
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
    <PageSection
      id="section-telemetry"
      className="settings__section"
      title="Sent from this computer"
      bodyClassName="settings__section-body"
    >
      <PrivacyRow
        mark="depends"
        title="Your messages"
        description="To the engines and tools you use"
        to="/customize/engines"
      />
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
    </PageSection>
  );
}

/** What stays on the device this page is open on, whoever reads there. */
export function KeptOnDeviceSection() {
  return (
    <PageSection
      className="settings__section"
      title="Kept on this device"
      bodyClassName="settings__section-body"
    >
      <OfflineReadingRow />
    </PageSection>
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
        app.reason === 'managed'
          ? (app.managedDenial ?? 'Your organization turned this off.')
          : app.reason === 'DNT'
            ? 'Do Not Track is on, so nothing is sent'
            : app.reason === 'disclosure'
              ? 'Detailed waits for you to confirm it'
              : 'To the app’s maker. They can contain codes'
      }
      control={
        <ChoiceMenu
          label={`Reports of the app ${name}`}
          value={value}
          disabled={disabled}
          options={(['off', 'lite', 'full'] as const)
            .filter(
              (tier) =>
                tier === value ||
                (may(tier) && (tier !== 'full' || app.fullAvailable)),
            )
            .map((tier) => ({ id: tier, label: SHARING_LABELS[tier] }))}
          onChange={onChange}
        />
      }
    />
  );
}
