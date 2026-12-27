import type {
  TelemetryPublisherStatus,
  TelemetryTier,
} from '@kontourai/station-contracts/product-telemetry';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { PageCallout } from '../../../components/PageCallout';
import { PageRow } from '../../../components/PageRow';
import { SkeletonBlock } from '../../../components/state';
import {
  canChooseTelemetryTier,
  DailyReportContents,
  DetailedContents,
  KontourAddressNote,
  SharingChoice,
  type SharingDisclosure,
  type TelemetryChoiceAuthority,
  TelemetryChoiceLimit,
} from '../../../components/UsageSharingChoices';
import type { TelemetryStatus } from '../../../hooks/useTelemetryStatus';
import type { UsageReceiver } from '../../../hooks/useUsageSharing';
import type { AppConfig } from '../../../types';
import { InstallationAnalytics } from '../InstallationAnalytics';
import { SettingsSection } from '../SettingsSection';
import { settingsRow } from '../settings-catalog';
import { kontourLine, sharingAnswer } from './privacy-sentences';
import { SentReports } from './SentReports';

export interface UsageChoiceProps {
  status: TelemetryStatus | undefined;
  /** What is in force could not be read: only sending nothing is offered. */
  statusFailed: boolean;
  config: AppConfig;
  savedConfig: AppConfig;
  authority: TelemetryChoiceAuthority;
  onAuthorityRetry: () => void;
  disclosure: SharingDisclosure | undefined;
  readOnly: boolean;
  /** Receivers for which the next Save confirms Detailed. */
  detailedReviewed: readonly UsageReceiver[];
  /** Detailed was picked: what it adds is confirmed by the next Save. */
  onDetailedIntent: (receiver: UsageReceiver) => void;
  onChange: (config: AppConfig) => void;
}

/** The choice for one receiver, and what Detailed adds while it is picked. */
export function ReceiverChoice({
  receiver,
  label,
  status,
  statusFailed,
  config,
  savedConfig,
  authority,
  onAuthorityRetry,
  disclosure,
  readOnly,
  detailedReviewed,
  onDetailedIntent,
  onChange,
}: UsageChoiceProps & { receiver: UsageReceiver; label: string }) {
  const state: TelemetryPublisherStatus | undefined =
    status?.publishers[receiver] ??
    (statusFailed ? { tier: 'off', reason: 'default' } : undefined);
  const may = statusFailed && !status ? 'error' : authority;
  if (!state) return <SkeletonBlock count={1} label="Reading what is set" />;
  const draft = config.telemetryTier?.[receiver];
  const detailedAvailable = state.fullAvailable === true;
  const answer = sharingAnswer(state, draft);
  // A receiver that takes only the daily report gets only that.
  const value = answer === 'full' && !detailedAvailable ? 'lite' : answer;
  const dnt = state.reason === 'DNT';
  const waiting = value === 'full' && state.reason === 'disclosure' && !dnt;
  const confirming =
    value === 'full' && !dnt && detailedReviewed.includes(receiver);
  const choose = (tier: TelemetryTier) => {
    if (tier === 'full') onDetailedIntent(receiver);
    onChange({
      ...config,
      telemetryTier: { ...config.telemetryTier, [receiver]: tier },
    });
  };
  return (
    <>
      <SharingChoice
        label={label}
        value={value}
        disabled={readOnly || state.reason === 'managed'}
        detailedAvailable={detailedAvailable && disclosure !== undefined}
        selectable={(tier) =>
          canChooseTelemetryTier(
            may,
            tier,
            [receiver],
            savedConfig.telemetryTier,
            dnt,
          )
        }
        onChange={choose}
      />
      <TelemetryChoiceLimit authority={may} onRetry={onAuthorityRetry} />
      {(waiting || confirming) && disclosure && (
        <PageCallout
          calloutId={`usage-detailed-${receiver}`}
          ariaLabel="Detailed needs you to confirm"
          title={
            confirming
              ? 'Read this, then select Save to confirm'
              : 'Detailed isn’t confirmed, so only the daily report is sent'
          }
          action={
            confirming ? undefined : (
              <Button
                variant="secondary"
                disabled={readOnly}
                onClick={() => onDetailedIntent(receiver)}
              >
                Confirm this choice
              </Button>
            )
          }
        >
          <DetailedContents data={disclosure} />
        </PageCallout>
      )}
    </>
  );
}

/** Privacy › Usage numbers: what Kontour gets. */
export function UsageNumbersSection(choice: UsageChoiceProps) {
  const [showContents, setShowContents] = useState(false);
  const { status } = choice;
  const kontour = status?.publishers.kontour;
  const blocked =
    kontour?.reason === 'managed' ||
    kontour?.reason === 'DNT' ||
    kontour?.endpointConfigured === false;
  return (
    <SettingsSection icon="◉" title="Usage numbers" id="section-usage-numbers">
      <p className="privacy-note">
        Kontour makes Station. A report doesn’t say who you are and holds no
        messages or files.
      </p>
      <div
        {...settingsRow('usage-telemetry')}
        tabIndex={-1}
        className="privacy-stack"
      >
        {blocked && (
          <PageCallout
            calloutId="usage-numbers-blocked"
            ariaLabel="Nothing is sent"
          >
            {kontourLine(kontour).description}
            {kontour?.reason === 'DNT' && ', so nothing is sent'}
          </PageCallout>
        )}
        <ReceiverChoice
          {...choice}
          receiver="kontour"
          label="What Kontour gets"
        />
        <KontourAddressNote />
      </div>
      <SentReports receiver="kontour" />
      <PageRow
        {...settingsRow('usage-disclosure')}
        control={
          status?.liteInventory ? (
            <Button
              variant="secondary"
              aria-expanded={showContents}
              onClick={() => setShowContents((open) => !open)}
            >
              {showContents ? 'Close' : 'Show the list'}
            </Button>
          ) : undefined
        }
        opened={
          showContents &&
          status?.liteInventory && (
            <DailyReportContents counts={status.liteInventory} />
          )
        }
      />
      {kontour?.installationManagement && <InstallationAnalytics />}
    </SettingsSection>
  );
}
