import type { SettingProvenanceEntry } from '@kontourai/station-contracts/settings-registry';
import type { OtelExportDeliveryStatus } from '@kontourai/station-contracts/telemetry-delivery';
import { PageRow } from '../../../components/PageRow';
import { SHARING_LABELS } from '../../../components/UsageSharingChoices';
import type { AppConfig } from '../../../types';
import { formatDateTime } from '../../../utils/relativeTime';
import { SettingsSection } from '../SettingsSection';
import { StationConfigSection } from '../StationConfigSection';
import { settingsRow } from '../settings-catalog';
import { useDeliveryStatus } from './PrivacySection';
import {
  failingSince,
  monitoringLine,
  sharingAnswer,
} from './privacy-sentences';
import { SentReports } from './SentReports';
import { ReceiverChoice, type UsageChoiceProps } from './UsageNumbersSection';

const taken = (sent: OtelExportDeliveryStatus) =>
  `${sent.accepted} taken, ${sent.failed} failed`;

/** Privacy › Your own monitoring: what goes to receivers the team runs. */
export function OwnMonitoringSection({
  provenance,
  ...choice
}: UsageChoiceProps & {
  provenance?: Record<string, SettingProvenanceEntry>;
}) {
  const delivery = useDeliveryStatus();
  const { config, savedConfig, status, readOnly, onChange } = choice;
  const now = Date.now();
  const line = monitoringLine(
    delivery.data,
    savedConfig.otelTelemetryEndpoint ?? undefined,
    now,
  );
  const otel = delivery.data?.otel;
  const product = delivery.data?.product;
  const answer = sharingAnswer(status?.publishers.operator);
  const productFailing = failingSince(product);
  const fields = (keys: readonly (keyof AppConfig & string)[]) => (
    <div className="privacy-fields">
      <StationConfigSection
        section="own-monitoring"
        settingKeys={keys}
        embedded
        config={config}
        provenance={provenance}
        onChange={onChange}
        readOnly={readOnly}
        containerScope="station"
      />
    </div>
  );
  const lastTaken = [otel?.metrics.lastAcceptedAt, otel?.traces.lastAcceptedAt]
    .filter((at): at is string => typeof at === 'string')
    .sort()
    .at(-1);
  return (
    <SettingsSection
      icon="◉"
      title="Your own monitoring"
      id="section-own-monitoring"
    >
      <PageRow
        {...settingsRow('otel-delivery')}
        description={
          otel?.managedDenial
            ? line.description
            : `${line.description} A new address or key counts after Station restarts.`
        }
        status={line.value}
        statusPlacement="label"
      >
        <details className="editor-disclosure">
          <summary>Details</summary>
          <dl className="privacy-counts">
            <dt>What is sent</dt>
            <dd>
              <ul>
                <li>How long requests took, and how they ended</li>
                <li>Token counts</li>
                <li>
                  Names of agents, tools, tool servers, skills, apps, models and
                  the servers Station asked
                </li>
                <li>No messages, and no text of errors</li>
              </ul>
            </dd>
            {otel?.endpointConfigured && (
              <>
                <dt>Measurements</dt>
                <dd>{taken(otel.metrics)}</dd>
                <dt>Request records</dt>
                <dd>{taken(otel.traces)}</dd>
                <dt>Taken last</dt>
                <dd>{formatDateTime(lastTaken, 'Not yet')}</dd>
              </>
            )}
          </dl>
          {otel?.endpointConfigured && (
            <p className="privacy-note">
              Counted since Station started. “Taken” says that the collector
              accepted it, not that it was stored.
            </p>
          )}
        </details>
      </PageRow>
      {fields(['otelTelemetryEndpoint', 'otelTelemetryKeyRef'])}
      <details
        {...settingsRow('own-usage-numbers')}
        className="editor-disclosure"
      >
        <summary>
          Usage numbers to your own receiver ·{' '}
          {answer === undefined
            ? 'Nothing chosen'
            : answer === 'off'
              ? 'Off'
              : SHARING_LABELS[answer]}
        </summary>
        <p className="privacy-note">
          {productFailing !== undefined
            ? `Your receiver hasn’t taken anything since ${formatDateTime(productFailing)}. Station keeps trying.`
            : 'For teams that collect the numbers themselves. What your receiver keeps is up to whoever runs it.'}
        </p>
        <ReceiverChoice
          {...choice}
          receiver="operator"
          label="What your own receiver gets"
        />
        {fields(['productTelemetryEndpoint', 'productTelemetryKeyRef'])}
        <SentReports receiver="operator" />
      </details>
    </SettingsSection>
  );
}
