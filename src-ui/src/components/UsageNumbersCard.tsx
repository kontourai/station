import type { TelemetryTier } from '@kontourai/station-contracts/product-telemetry';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useTelemetryStatus } from '../hooks/useTelemetryStatus';
import type { UsageReceiver } from '../hooks/useUsageSharing';
import { useUiLabels } from '../i18n/UiMessages';
import { useDecisionSurface } from '../lib/custom-appearance/decision-surfaces';
import { Button } from './Button';
import { HomeCard } from './home/HomeCard';
import { ShieldGlyph } from './icons/Glyph';
import { ErrorState } from './state';
import { DailyReportContents, KontourAddressNote } from './UsageSharingChoices';

/**
 * Home's one question about usage numbers. Nothing is marked beforehand and
 * nothing is sent until somebody answers. Closing it decides nothing: Station
 * remembers only that it was closed, and does not ask by itself again. The
 * choice stays in Settings.
 */
export function UsageNumbersCard({
  question,
  askedAgain,
  host,
  onClose,
}: {
  question: readonly UsageReceiver[];
  askedAgain: boolean;
  /** The team's own receiver, when it is asked about. */
  host?: string;
  onClose: () => void;
}) {
  useDecisionSurface('usage-numbers-card');
  const { apiBase } = useApiBase();
  const status = useTelemetryStatus();
  const client = useQueryClient();
  const [showContents, setShowContents] = useState(false);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['config'] });
    void client.invalidateQueries({ queryKey: ['telemetry-status'] });
    void client.invalidateQueries({ queryKey: ['usage-telemetry-disclosure'] });
  };
  const choose = useMutation({
    mutationFn: async (tier: TelemetryTier) => {
      const response = await authenticatedFetch(
        `${apiBase}/config/app?telemetryConfirmation=onboarding`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          // Only what was asked: an answer given before stays as it is.
          body: JSON.stringify({
            telemetryTier: Object.fromEntries(question.map((id) => [id, tier])),
          }),
        },
      );
      const result = response.ok ? await response.json() : undefined;
      if (
        !result?.success ||
        result.ignoredKeys?.some(
          (entry: { key: string }) => entry.key === 'telemetryTier',
        )
      )
        throw new Error('The choice was not saved');
    },
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const close = () => {
    onClose();
    const revision = status.data?.liteInventoryRevision;
    if (!revision) return;
    // So that it stays closed on the person's other devices as well. If this
    // fails, it stays closed on this one.
    void Promise.allSettled(
      question.map((publisher) =>
        authenticatedFetch(`${apiBase}/api/usage-telemetry/lite-notices`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ publisher, inventoryRevision: revision }),
        }),
      ),
    ).then(refresh);
  };
  const counts = status.data?.liteInventory;
  const text = useUiLabels();
  const names = question.map((id) =>
    id === 'kontour'
      ? 'Kontour'
      : host
        ? text`your own receiver (${host})`
        : text('your own receiver'),
  );
  // "Nothing" is true only while no other receiver was given a yes before.
  // With two possible recipients, an existing approval leaves only one to name.
  const othersGetIt = (['kontour', 'operator'] as const).some((id) => {
    const other = status.data?.publishers[id];
    return (
      !question.includes(id) &&
      other?.endpointConfigured === true &&
      other.tier !== 'off' &&
      other.confirmationTier !== undefined
    );
  });
  return (
    <HomeCard
      testId="usage-numbers-card"
      title="Send usage numbers?"
      icon={<ShieldGlyph />}
      dismissLabel="Close without choosing"
      dismissDisabled={choose.isPending}
      onDismiss={close}
      below={
        <>
          {choose.isError && (
            <ErrorState
              variant="compact"
              title="Your choice wasn’t saved, and nothing is sent"
              description="Try again."
            />
          )}
          <div className="home-card__footer">
            {counts ? (
              <Button
                variant="ghost"
                tone="link"
                aria-expanded={showContents}
                onClick={() => setShowContents((open) => !open)}
              >
                What’s in a report
              </Button>
            ) : (
              <span />
            )}
            <div className="usage-numbers-card__choices">
              {(['off', 'lite'] as const).map((tier) => (
                <Button
                  key={tier}
                  variant="secondary"
                  pending={choose.isPending && choose.variables === tier}
                  disabled={choose.isPending}
                  onClick={() => choose.mutate(tier)}
                >
                  {tier === 'off' ? 'Send nothing' : 'Send the daily report'}
                </Button>
              ))}
            </div>
          </div>
          {/* Below the answers, so that nothing moves under the finger. */}
          {showContents && counts && (
            <div className="usage-numbers-card__contents">
              {question.includes('kontour') && <KontourAddressNote />}
              <DailyReportContents counts={counts} />
            </div>
          )}
        </>
      }
    >
      {askedAgain && (
        <p>
          You said yes when this was called “anonymous”. That promised too much.
        </p>
      )}
      <p>
        {othersGetIt
          ? text`Nothing is sent to ${names[0]} until you choose.`
          : text('Nothing is sent until you choose.')}
      </p>
      <p>
        {names.length > 1
          ? text`If you say yes, ${names[0]} and ${names[1]} get a small report for each day you use Station.`
          : text`If you say yes, ${names[0]} gets a small report for each day you use Station.`}{' '}
        {text('It doesn’t say who you are and holds no messages or files.')}
      </p>
    </HomeCard>
  );
}
