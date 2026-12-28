import type { SettingProvenanceEntry } from '@kontourai/station-contracts/settings-registry';
import type { OtelExportDeliveryStatus } from '@kontourai/station-contracts/telemetry-delivery';
import { PageCallout } from '../../../components/PageCallout';
import { PageRow } from '../../../components/PageRow';
import { LastingState } from '../../../components/state/LastingState';
import type { AppConfig } from '../../../types';
import { formatDateTime } from '../../../utils/relativeTime';
import { SettingsSection } from '../SettingsSection';
import { StationConfigSection } from '../StationConfigSection';
import { settingsRow } from '../settings-catalog';
import { useDeliveryStatus } from './PrivacySection';
import { collectorLine, heldBack, ownReceiverLine } from './privacy-sentences';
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
  const line = collectorLine(
    delivery.data,
    savedConfig.otelTelemetryEndpoint ?? undefined,
    now,
    delivery.isError,
  );
  const otel = delivery.data?.otel;
  const operator = status?.publishers.operator;
  const ownReceiver = ownReceiverLine(
    operator,
    delivery.data?.product,
    choice.disclosure?.additionalHost,
    now,
    choice.statusFailed,
  );
  // Said once, in the words of the overview, before the fields that would
  // otherwise look as if they could turn it on.
  // Until the collector was read, nothing is claimed about it.
  const collectorSends = line.mark !== 'none';
  const held = heldBack(operator, collectorSends);
  // A missing address is said in its own line: it can come with a save, and
  // there it moves nothing.
  const noAddress = held !== undefined && operator?.tier !== 'off';
  const reason = (noAddress ? undefined : held) ?? otel?.managedDenial;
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
        operatorAddresses={{
          // Before the restart it still names the address that was replaced.
          otelTelemetryEndpoint:
            otel?.phase === 'restart-required' ? undefined : otel?.host,
          productTelemetryEndpoint: choice.disclosure?.additionalHost,
        }}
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
      {reason && (
        <LastingState>
          <PageCallout
            calloutId="own-monitoring-held-back"
            ariaLabel="Held back"
          >
            {reason}
          </PageCallout>
        </LastingState>
      )}
      <PageRow
        {...settingsRow('otel-delivery')}
        description={line.description === reason ? undefined : line.description}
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
              </ul>
            </dd>
            <dt>Not sent</dt>
            <dd>Messages and the text of errors</dd>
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
          Usage numbers to your own receiver
          {ownReceiver.value &&
            ` · ${noAddress ? 'No address' : ownReceiver.value === 'Choose' ? 'Nothing chosen' : ownReceiver.value}`}
        </summary>
        <p className="privacy-note">
          {((!held || noAddress) && ownReceiver.description) ||
            'For teams that collect the numbers themselves'}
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
