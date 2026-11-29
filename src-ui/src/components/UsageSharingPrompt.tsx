import {
  PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
  type TelemetryTier,
  telemetrySendingForbidden,
} from '@kontourai/station-contracts/product-telemetry';
import {
  authenticatedFetch,
  mutateJson,
  useConfigQuery,
} from '@kontourai/station-sdk';
import { DEFAULT_CLIENT_REQUEST_TIMEOUT_MS } from '@kontourai/station-sdk/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  type Ref,
  type RefObject,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useOptionalRecoveryScope } from '../contexts/RecoveryQueryBoundary';
import {
  recoveryConfigKey,
  useRecoveryConfig,
} from '../hooks/useRecoveryConfig';
import { useTelemetryNotice } from '../hooks/useTelemetryNotice';
import { useTelemetryStatus } from '../hooks/useTelemetryStatus';
import { useDecisionSurface } from '../lib/custom-appearance/decision-surfaces';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { HomeCard } from './home/HomeCard';
import { ShieldGlyph } from './icons/Glyph';
import { PageCallout } from './PageCallout';
import { ResponsiveSurfaceActions } from './ResponsiveDialogSurface';
import {
  canChooseTelemetryTier,
  detailedConfirmation,
  kontourReceivesOnlyLite,
  type SharingDisclosure,
  TelemetryChoiceLimit,
  UsageSharingChoices,
  UsageSharingIncluded,
} from './UsageSharingChoices';

/**
 * The card's first line, from what is true now. "No notice" means no
 * publisher Station may send to holds a receipt for the current wording: a
 * publisher that is absent, has no destination, is under Do Not Track or is
 * turned off by a managed policy does not count. Detailed does not wait for that notice, so a
 * confirmed Detailed choice never says that nothing is sent.
 */
function usageSharingCardLede(state: {
  choice: TelemetryTier | undefined;
  dnt: boolean;
  noNotice: boolean;
  /** Detailed is saved but has no current acknowledgement. */
  unconfirmed: boolean;
}): string {
  const tail =
    ' Choose once; you can change it in Settings → Privacy & sharing.';
  if (state.dnt)
    return 'Do Not Track is on, so nothing is shared. The choice you save applies if you turn it off.';
  switch (state.choice) {
    case undefined:
      return `Your choices differ between the two destinations. Choosing an option changes both.${tail}`;
    case 'off':
      return `Station is set not to send usage.${tail}`;
    case 'lite':
      return state.noNotice
        ? `Station is set to send anonymous usage counts, but nothing is sent until you save a choice.${tail}`
        : `Station is set to send anonymous usage counts.${tail}`;
    case 'full':
      if (!state.unconfirmed)
        return `Station is set to send detailed usage.${tail}`;
      return state.noNotice
        ? `Detailed usage is chosen but not yet confirmed, and nothing is sent until you save a choice.${tail}`
        : `Detailed usage is chosen but not yet confirmed, so Station is set to send only anonymous usage counts.${tail}`;
  }
}

export function UsageSharingPrompt({
  data,
  onClose,
  onDecided,
  dialog = false,
  card = false,
  dismissNoticeRef,
  initialChoiceRef,
}: {
  data: SharingDisclosure & { inventoryRevision: string };
  onClose: () => void;
  onDecided: (apiBase: string, dnt: boolean) => void;
  dialog?: boolean;
  /**
   * Home's card. Closing it (the × beside its title) decides nothing: it
   * records no notice and writes no choice, so anonymous counts stay paused
   * until Save choice, here or in Settings, says otherwise.
   */
  card?: boolean;
  dismissNoticeRef?: Ref<() => void>;
  initialChoiceRef?: RefObject<HTMLInputElement | null>;
}) {
  useDecisionSurface('usage-sharing-prompt');
  const scope = useOptionalRecoveryScope();
  const { apiBase: protectedBase } = useApiBase();
  const apiBase = scope?.apiBase ?? protectedBase;
  const config = useConfigQuery({ enabled: !scope });
  const recovery = useRecoveryConfig();
  const settings = scope ? recovery.data : config.data;
  const status = useTelemetryStatus();
  const dnt = Object.values(status.data?.publishers ?? {}).some(
    (state) => state?.reason === 'DNT',
  );
  const notice = useTelemetryNotice(true);
  const savedChoice = (id: 'kontour' | 'operator') =>
    settings?.telemetryTier?.[id] ??
    status.data?.publishers[id]?.userChoice ??
    (status.data?.publishers[id]?.reason === 'DNT'
      ? 'lite'
      : status.data?.publishers[id]?.tier) ??
    'lite';
  const kontourLiteOnly = kontourReceivesOnlyLite(
    status.data?.publishers.kontour,
  );
  const savedKontourChoice = savedChoice('kontour');
  const kontourChoice =
    kontourLiteOnly && savedKontourChoice === 'full'
      ? 'lite'
      : savedKontourChoice;
  const additionalChoice = savedChoice('operator');
  const initialChoice =
    kontourChoice === additionalChoice ? kontourChoice : undefined;
  const selectionTarget = JSON.stringify([
    apiBase,
    scope?.identityKey,
    data.inventoryRevision,
    data.authorDisclosure?.destination,
    dnt,
    kontourLiteOnly,
    kontourChoice,
    additionalChoice,
  ]);
  const [showSent, setShowSent] = useState(false);
  const [selection, setSelection] = useState<{
    target: string;
    value: TelemetryTier;
  }>();
  const choice =
    selection?.target === selectionTarget ? selection.value : initialChoice;
  const setChoice = (value: TelemetryTier) =>
    setSelection({ target: selectionTarget, value });
  const client = useQueryClient();
  const internalChoiceRef = useRef<HTMLInputElement>(null);
  const choiceRef = initialChoiceRef ?? internalChoiceRef;
  useLayoutEffect(() => {
    // The native startup dialog makes body portals inert until handoff.
    if (initialStartupIsActive())
      return afterInitialStartup(() => choiceRef.current?.focus());
  }, [choiceRef]);
  const save = useMutation({
    mutationFn: async (action: {
      next: TelemetryTier;
      recordNotice: (() => Promise<void>) | undefined;
    }) => {
      const { next } = action;
      // Guarded recovery writes refuse rotation of the captured authority.
      const target = { apiBase, scope };
      const write = async (
        path: string,
        method: 'PUT' | 'POST',
        body: unknown,
      ) => {
        const response = target.scope
          ? await mutateJson(
              `${target.apiBase}${path}`,
              method,
              {
                timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
                ...(target.scope.requestScope
                  ? { requestScope: target.scope.requestScope }
                  : {}),
              },
              body,
            )
          : await authenticatedFetch(`${target.apiBase}${path}`, {
              method,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            });
        if (!response.ok)
          throw new Error('Your sharing choice could not be saved. Try again.');
        const result = await response.json();
        if (
          !result.success ||
          result.ignoredKeys?.some(
            (entry: { key: string }) => entry.key === 'telemetryTier',
          )
        )
          throw new Error('Your sharing choice could not be saved. Try again.');
      };
      if (next === 'full' && !dnt) {
        if (status.data?.authorEndpoint) {
          const author = data.authorDisclosure;
          if (
            !author ||
            author.inventoryRevision !== data.inventoryRevision ||
            author.destination !== status.data.authorEndpoint
          )
            throw new Error(
              'Sharing details changed. Review them and try again.',
            );
          await write(
            '/api/usage-telemetry/disclosure/acknowledgements',
            'POST',
            {
              publisher: 'kontour',
              destination: author.destination,
              inventoryRevision: author.inventoryRevision,
              acknowledgementProtocol:
                PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
            },
          );
        }
        await write(
          '/api/usage-telemetry/disclosure/acknowledgements',
          'POST',
          {
            acknowledgementProtocol: PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
            inventoryRevision: data.inventoryRevision,
          },
        );
      }
      await write('/config/app', 'PUT', {
        telemetryTier: {
          kontour: next,
          operator: next,
        },
      });
      let noticeSaved = true;
      try {
        await action.recordNotice?.();
      } catch {
        noticeSaved = false;
      }
      return { ...target, dnt, noticeSaved };
    },
    onError: () => {
      void client.invalidateQueries({
        queryKey: ['usage-telemetry-disclosure'],
      });
    },
    onSuccess: (target) => {
      if (!target.noticeSaved) return;
      void Promise.all([
        client.invalidateQueries({ queryKey: ['config'] }),
        client.invalidateQueries({ queryKey: ['usage-telemetry-disclosure'] }),
        client.invalidateQueries({ queryKey: ['telemetry-status'] }),
        ...(target.scope
          ? [
              client.invalidateQueries({
                queryKey: recoveryConfigKey(
                  target.apiBase,
                  target.scope.identityKey,
                ),
              }),
            ]
          : []),
      ]);
      onDecided(target.apiBase, target.dnt);
    },
  });
  useImperativeHandle(dismissNoticeRef, () => () => {
    // The owner may close while a Save is pending; that Save owns the notice.
    if (!save.isPending) void notice.recordShown().catch(() => {});
  });
  let host: string | undefined = data.additionalHost;
  try {
    if (!host && settings?.productTelemetryEndpoint)
      host = new URL(settings.productTelemetryEndpoint).host;
  } catch {
    /* Invalid addresses are handled by Settings validation. */
  }
  const body = (
    <section
      ref={notice.element}
      data-testid={
        dialog
          ? 'usage-telemetry-disclosure-modal'
          : card
            ? 'usage-sharing-card-choices'
            : 'first-run-disclosure'
      }
    >
      <UsageSharingChoices
        firstRun
        card={card}
        initialChoiceRef={choiceRef}
        value={choice}
        onChange={setChoice}
        disabled={save.isPending || !status.data}
        dnt={dnt}
        host={host}
        data={data}
        kontourLiteOnly={kontourLiteOnly}
        counts={status.data?.liteInventory}
        selectable={(tier) =>
          canChooseTelemetryTier(
            data.capabilities,
            tier,
            ['kontour', 'operator'],
            settings?.telemetryTier,
            dnt,
          )
        }
        confirmation={detailedConfirmation(data.capabilities)}
      />
      <TelemetryChoiceLimit authority={data.capabilities} />
      {initialChoice === undefined && !card && (
        <p>
          Your current choices differ between the two destinations. Choosing an
          option changes both. Not now keeps your current choices.
        </p>
      )}
      {(save.isError || notice.isError) && (
        <PageCallout
          calloutId="usage-sharing-error"
          tone="error"
          role="alert"
          ariaLabel="Sharing choice error"
        >
          {save.isError
            ? 'Your sharing choice could not be saved. Try again.'
            : save.data?.noticeSaved === false
              ? 'Your sharing choice was saved, but the notice could not be saved. Anonymous counts stay paused. Try Save choice again.'
              : 'The notice could not be saved. Anonymous counts stay paused until it is saved.'}
        </PageCallout>
      )}
    </section>
  );
  const close = () => {
    // Only a choice acts on the notice. A card closed with the choice
    // untouched is not consent to the setting it shows.
    const recordShown =
      save.isPending || card ? undefined : notice.prepareShown();
    onClose();
    void recordShown?.().catch(() => {});
    if (save.data?.noticeSaved === false) {
      void client.invalidateQueries({ queryKey: ['config'] });
      void client.invalidateQueries({ queryKey: ['telemetry-status'] });
    }
  };
  const actions = (
    <>
      <Button variant="secondary" onClick={close}>
        {save.isPending ? 'Close' : 'Not now'}
      </Button>
      <Button
        variant="secondary"
        onClick={() => {
          if (choice !== undefined)
            save.mutate({ next: choice, recordNotice: notice.prepareShown() });
        }}
        disabled={save.isPending || !status.data || choice === undefined}
      >
        Save choice
      </Button>
    </>
  );
  if (card) {
    const current = status.data;
    const eligible = (['kontour', 'operator'] as const).filter((id) => {
      const state = current?.publishers[id];
      return (
        state !== undefined &&
        !telemetrySendingForbidden(state) &&
        state.endpointConfigured !== false
      );
    });
    const noNotice =
      eligible.length > 0 &&
      eligible.every(
        (id) =>
          current?.liteNotices?.[id]?.inventoryRevision !==
          current?.liteInventoryRevision,
      );
    const unconfirmed = eligible.some((id) => {
      const state = current?.publishers[id];
      return state?.userChoice === 'full' && state.reason === 'disclosure';
    });
    const counts = status.data?.liteInventory;
    return (
      <HomeCard
        testId="usage-sharing-card"
        title="Usage sharing"
        icon={<ShieldGlyph />}
        dismissLabel="Dismiss usage sharing"
        dismissDisabled={save.isPending}
        onDismiss={close}
        below={
          <>
            {body}
            {choice === 'lite' && counts && showSent && (
              <UsageSharingIncluded counts={counts} bare />
            )}
            <div className="home-card__footer">
              {choice === 'lite' && counts ? (
                <Button
                  variant="link"
                  aria-expanded={showSent}
                  onClick={() => setShowSent((open) => !open)}
                >
                  See exactly what is sent
                </Button>
              ) : (
                <span />
              )}
              <Button
                variant="primary"
                onClick={() => {
                  if (choice !== undefined)
                    save.mutate({
                      next: choice,
                      recordNotice: notice.prepareShown(),
                    });
                }}
                disabled={
                  save.isPending || !status.data || choice === undefined
                }
              >
                Save choice
              </Button>
            </div>
          </>
        }
      >
        <p>
          {usageSharingCardLede({
            choice: initialChoice,
            dnt,
            noNotice,
            unconfirmed,
          })}
        </p>
      </HomeCard>
    );
  }
  return dialog ? (
    <Dialog
      title="Usage sharing"
      eyebrow="Privacy & sharing"
      closeLabel="Close usage sharing"
      onClose={close}
      size="lg"
      historyMode="none"
      panelClassName="usage-telemetry-disclosure"
      initialFocusRef={choiceRef}
      initialFocusPolicy="always"
      footer={actions}
    >
      {body}
    </Dialog>
  ) : (
    <>
      {body}
      <ResponsiveSurfaceActions className="first-run-chapter__actions">
        {actions}
      </ResponsiveSurfaceActions>
    </>
  );
}
