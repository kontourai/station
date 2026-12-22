import type {
  TelemetryFeedbackReason,
  TelemetryPublisherId,
  TelemetryPublisherStatus,
  TelemetryTier,
  TelemetryTierChoices,
} from '@kontourai/station-contracts/product-telemetry';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { PageCallout } from '../../components/PageCallout';
import { ErrorState } from '../../components/state';
import { TelemetryFeedbackPrompt } from '../../components/TelemetryFeedbackPrompt';
import {
  canChooseTelemetryTier,
  detailedConfirmation,
  kontourReceivesOnlyLite,
  SHARING_LABELS,
  type SharingCounts,
  type SharingDisclosure,
  type TelemetryChoiceAuthority,
  TelemetryChoiceLimit,
  UsageSharingChoices,
  UsageSharingIncluded,
} from '../../components/UsageSharingChoices';
import { telemetryPublisherLabel } from '../../hooks/useTelemetryStatus';
import { useUiMessages } from '../../i18n/UiMessages';
import type { AppConfig } from '../../types';
import { InstallationAnalytics } from './InstallationAnalytics';
import { SettingsPageRow } from './SettingsPageRow';
import { settingsRow } from './settings-catalog';
import { TelemetryOutbox } from './TelemetryOutbox';

export interface TelemetryStatusError {
  retry: () => void;
  retrying: boolean;
}

export function TelemetryTierSettings({
  config,
  savedChoices,
  statusError,
  onChange,
  publishers,
  onFeedback,
  showOutbox = false,
  disclosure,
  advancedContent,
  counts,
  onDetailedIntent,
  choiceAuthority,
  onChoiceRetry,
}: {
  onChoiceRetry?: () => void;
  /**
   * What the server says this caller may choose. `'loading'` offers nothing;
   * `'error'` offers only Don't share (see `TelemetryChoiceAuthority`); absent
   * is an older host (or a caller that does not gate).
   */
  choiceAuthority?: TelemetryChoiceAuthority;
  config: AppConfig;
  disclosure?: SharingDisclosure;
  advancedContent?: ReactNode;
  counts?: SharingCounts;
  onDetailedIntent?: (publisher?: 'kontour' | 'operator') => void;
  savedChoices?: TelemetryTierChoices;
  statusError?: TelemetryStatusError;
  onChange: (config: AppConfig) => void;
  publishers?: Partial<Record<TelemetryPublisherId, TelemetryPublisherStatus>>;
  onFeedback?: (
    publisher: TelemetryPublisherId,
    reason: TelemetryFeedbackReason,
  ) => void;
  showOutbox?: boolean;
}) {
  const text = useUiMessages();
  const sharingRow = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<{
    publisher: TelemetryPublisherId;
    tier: TelemetryTier;
    trigger: HTMLSelectElement;
  }>();
  // #4521: the machine's managed policy turned telemetry off. No choice can
  // take effect and the server refuses a raise, so none is offered.
  const managedDenial = Object.values(publishers ?? {}).find(
    (state) => state?.reason === 'managed',
  )?.managedDenial;
  if (managedDenial !== undefined)
    return (
      <div
        {...settingsRow('usage-telemetry')}
        tabIndex={-1}
        className="telemetry-sharing"
      >
        <section aria-label="Usage sharing choices">
          <PageCallout
            calloutId="usage-sharing-managed"
            ariaLabel="Usage sharing is managed"
            title="Usage sharing is off"
          >
            {managedDenial}
          </PageCallout>
        </section>
        {publishers?.kontour?.installationManagement && (
          <InstallationAnalytics />
        )}
        {advancedContent && (
          <details className="telemetry-advanced">
            <summary>Advanced</summary>
            <section>{advancedContent}</section>
          </details>
        )}
      </div>
    );
  let host: string | undefined = disclosure?.additionalHost;
  try {
    if (!host && config.productTelemetryEndpoint)
      host = new URL(config.productTelemetryEndpoint).host;
  } catch {
    /* Settings validates the address. */
  }
  const choices: TelemetryTierChoices | undefined = config.telemetryTier;
  const waitingForStatus = !publishers && !statusError;
  const savedChoice = (id: 'kontour' | 'operator') =>
    choices?.[id] ??
    publishers?.[id]?.userChoice ??
    (publishers?.[id]?.reason === 'DNT' ? 'lite' : publishers?.[id]?.tier);
  const kontourLiteOnly = kontourReceivesOnlyLite(publishers?.kontour);
  const savedKontourChoice = savedChoice('kontour');
  const kontourChoice =
    kontourLiteOnly && savedKontourChoice === 'full'
      ? 'lite'
      : savedKontourChoice;
  const additionalChoice = savedChoice('operator');
  const bothKnown =
    !waitingForStatus &&
    kontourChoice !== undefined &&
    additionalChoice !== undefined;
  const primaryChoice =
    bothKnown && kontourChoice === additionalChoice
      ? additionalChoice
      : undefined;
  const rank = { off: 0, lite: 1, full: 2 };
  const dnt = Object.values(publishers ?? {}).some(
    (state) => state?.reason === 'DNT',
  );
  // Compared against the SAVED choices, as the server compares a write; the
  // draft in `config` is what this page is about to send.
  const may = (tier: TelemetryTier, ids: readonly TelemetryPublisherId[]) =>
    canChooseTelemetryTier(choiceAuthority, tier, ids, savedChoices, dnt);
  const change = (
    publisher: TelemetryPublisherId,
    tier: TelemetryTier,
    reason: TelemetryFeedbackReason,
  ) => {
    onFeedback?.(publisher, reason);
    onChange({
      ...config,
      telemetryTier: { ...config.telemetryTier, [publisher]: tier },
    });
    setPending(undefined);
  };
  return (
    <div
      {...settingsRow('usage-telemetry')}
      ref={sharingRow}
      tabIndex={-1}
      className="telemetry-sharing"
    >
      <section aria-label="Usage sharing choices" aria-busy={waitingForStatus}>
        {publishers?.kontour?.installationManagement === 'active' && (
          <p>
            Linked installation reports are on for Kontour. Manage them in
            Advanced.
          </p>
        )}
        <UsageSharingChoices
          value={primaryChoice}
          disabled={waitingForStatus}
          confirmPreselectedLite={!choices?.kontour || !choices?.operator}
          onChange={(tier) => {
            setPending(undefined);
            onFeedback?.('kontour', 'skip');
            onFeedback?.('operator', 'skip');
            onChange({
              ...config,
              telemetryTier: {
                ...choices,
                kontour: tier,
                operator: tier,
              },
            });
          }}
          data={disclosure}
          kontourLiteOnly={kontourLiteOnly}
          counts={counts}
          onDetailedIntent={onDetailedIntent}
          detailedAvailable={
            !statusError &&
            !!disclosure &&
            !!publishers?.operator?.fullAvailable
          }
          dnt={Object.values(publishers ?? {}).some(
            (state) => state?.reason === 'DNT',
          )}
          host={host}
          selectable={(tier) => may(tier, ['kontour', 'operator'])}
          confirmation={detailedConfirmation(choiceAuthority)}
        />
        <TelemetryChoiceLimit
          authority={choiceAuthority}
          onRetry={onChoiceRetry}
        />
        {primaryChoice !== 'full' &&
          (kontourChoice === 'full' || additionalChoice === 'full') &&
          disclosure && (
            <UsageSharingIncluded
              data={disclosure}
              saveLabel="Save"
              dnt={dnt}
              confirmation={detailedConfirmation(choiceAuthority)}
            />
          )}
        {bothKnown && primaryChoice === undefined && (
          <p>
            Custom choices are set in Advanced. Choosing an option here applies
            to both destinations.
          </p>
        )}
        {statusError && (
          <ErrorState
            variant="compact"
            title="Couldn't load the sharing status"
            description="Detailed sharing is unavailable until it loads."
            action={
              <Button
                aria-label="Retry sharing status"
                pending={statusError.retrying}
                onClick={() => {
                  sharingRow.current?.focus({ preventScroll: true });
                  statusError.retry();
                }}
              >
                Retry
              </Button>
            }
          />
        )}
      </section>
      <details className="telemetry-advanced">
        <summary>Advanced</summary>
        <section aria-label="Advanced sharing controls">
          {publishers?.kontour?.installationManagement && (
            <InstallationAnalytics />
          )}
          {(
            [
              ...new Set([
                'kontour',
                'operator',
                ...Object.keys(publishers ?? {}),
                ...Object.keys(choices ?? {}),
              ]),
            ] as TelemetryPublisherId[]
          ).map((publisher) => {
            const label = `${telemetryPublisherLabel(publisher)} telemetry`;
            const status = publishers?.[publisher];
            const isPlugin = publisher.startsWith('publisher:');
            const choice = choices?.[publisher] ?? status?.userChoice ?? '';
            return (
              <div key={publisher} className="telemetry-publisher">
                <SettingsPageRow
                  label={label}
                  description={
                    isPlugin
                      ? "Plugin counts can encode identifiers. Detailed adds a monthly publisher ID. The plugin's own notice is still required."
                      : publisher === 'kontour' && kontourLiteOnly
                        ? 'Kontour receives anonymous counts for active days after you confirm.'
                        : publisher === 'kontour'
                          ? 'Sends counts for active days after you confirm. Detailed needs a Kontour destination.'
                          : 'Sends counts for active days after you confirm. Detailed adds a monthly installation code.'
                  }
                  control={
                    <select
                      className="editor-input"
                      aria-label={label}
                      value={
                        pending?.publisher === publisher ? pending.tier : choice
                      }
                      onChange={(event) => {
                        const tier = event.target.value as TelemetryTier;
                        if (
                          (publisher === 'operator' ||
                            publisher === 'kontour') &&
                          tier === 'full'
                        )
                          onDetailedIntent?.(publisher);
                        const previous =
                          savedChoices?.[publisher] ??
                          status?.userChoice ??
                          status?.tier ??
                          (isPlugin ? 'off' : 'lite');
                        if (
                          onFeedback &&
                          status?.reason !== 'DNT' &&
                          rank[tier] < rank[previous]
                        )
                          setPending({
                            publisher,
                            tier,
                            trigger: event.currentTarget,
                          });
                        else change(publisher, tier, 'skip');
                      }}
                    >
                      <option value="" disabled>
                        No saved choice
                      </option>
                      <option value="off" disabled={!may('off', [publisher])}>
                        {text(SHARING_LABELS.off)}
                      </option>
                      <option value="lite" disabled={!may('lite', [publisher])}>
                        {isPlugin
                          ? 'Plugin usage counts'
                          : text(SHARING_LABELS.lite)}
                      </option>
                      <option
                        value="full"
                        disabled={
                          !!statusError ||
                          !status?.fullAvailable ||
                          !may('full', [publisher])
                        }
                      >
                        {isPlugin
                          ? 'Detailed plugin usage'
                          : text(SHARING_LABELS.full)}
                        {!status?.fullAvailable ? ' (unavailable)' : ''}
                      </option>
                    </select>
                  }
                >
                  <span className="settings__field-hint">
                    {effectiveSummary(status, publisher)}
                  </span>
                </SettingsPageRow>
                {pending?.publisher === publisher &&
                  status?.reason !== 'DNT' && (
                    <TelemetryFeedbackPrompt
                      deferred
                      targetTier={pending.tier}
                      onCancel={() => {
                        pending.trigger.focus();
                        setPending(undefined);
                      }}
                      publisher={telemetryPublisherLabel(publisher)}
                      onChoose={(reason) => {
                        const { tier, trigger } = pending;
                        change(publisher, tier, reason);
                        trigger.focus();
                      }}
                    />
                  )}
                {pending?.publisher === publisher &&
                  status?.reason === 'DNT' && (
                    <p>
                      DO_NOT_TRACK is active. Choose a tier again to save
                      without feedback.
                    </p>
                  )}
                {showOutbox && (
                  <details className="telemetry-outbox-disclosure">
                    <summary>
                      What was sent to {telemetryPublisherLabel(publisher)}
                    </summary>
                    <TelemetryOutbox publisher={publisher} />
                  </details>
                )}
              </div>
            );
          })}
          {advancedContent}
        </section>
      </details>
    </div>
  );
}

function effectiveSummary(
  status: TelemetryPublisherStatus | undefined,
  publisher: TelemetryPublisherId,
): string {
  if (!status) return 'Effective state loads from this Station.';
  if (status.reason === 'DNT')
    return 'Effective: Off — DO_NOT_TRACK is active. Saved choices are not changed.';
  if (status.reason === 'managed')
    return 'Effective: Off — turned off by a managed policy.';
  if (publisher === 'kontour' && status.endpointConfigured === false)
    return 'No Kontour destination is configured.';
  if (
    !publisher.startsWith('publisher:') &&
    status.tier === 'lite' &&
    !status.userChoice &&
    !status.confirmationTier
  )
    return 'Waiting for your sharing choice.';
  if (publisher === 'kontour' && kontourReceivesOnlyLite(status))
    return status.tier === 'off'
      ? 'Usage sharing is off.'
      : 'Anonymous usage counts.';
  if (status.reason === 'disclosure')
    return publisher.startsWith('publisher:')
      ? "Detailed plugin sharing is waiting for this publisher's confirmation."
      : 'Effective: Lite — Full is awaiting disclosure acknowledgement.';
  if (status.reason === 'environment')
    return `Effective: ${status.tier} (environment). Environment defaults cannot enable Full.`;
  return `Effective: ${status.tier} (${status.reason})`;
}
