import type { TelemetryTier } from '@kontourai/station-contracts/product-telemetry';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useTelemetryStatus } from '../hooks/useTelemetryStatus';
import type { UsageReceiver } from '../hooks/useUsageSharing';
import { useDecisionSurface } from '../lib/custom-appearance/decision-surfaces';
import { Button } from './Button';
import { HomeCard } from './home/HomeCard';
import { ShieldGlyph } from './icons/Glyph';
import { PageCallout } from './PageCallout';
import { DailyReportContents, KontourAddressNote } from './UsageSharingChoices';

/** Who gets the report, in the words of the question. */
function receivers(ids: readonly UsageReceiver[], host?: string): string {
  const own = host ?? 'your own receiver';
  if (!ids.includes('operator')) return 'Kontour, who makes Station, gets';
  if (!ids.includes('kontour')) return `${own} gets`;
  return `Kontour, who makes Station, and ${own} each get`;
}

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
          {showContents && counts && (
            <div className="usage-numbers-card__contents">
              <DailyReportContents counts={counts} />
              {question.includes('kontour') && <KontourAddressNote />}
            </div>
          )}
          {choose.isError && (
            <PageCallout
              calloutId="usage-numbers-error"
              tone="error"
              role="alert"
              ariaLabel="Choice not saved"
            >
              Your choice wasn’t saved, and nothing is sent. Try again.
            </PageCallout>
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
        </>
      }
    >
      <p>
        If you say yes, {receivers(question, host)} one small report for each
        day you use Station. It doesn’t say who you are and holds no messages or
        files. Nothing is sent until you choose.
      </p>
      {askedAgain && (
        <p>
          You said yes before, when this was called “anonymous”. That word
          promised too much, so Station asks once more.
        </p>
      )}
    </HomeCard>
  );
}
