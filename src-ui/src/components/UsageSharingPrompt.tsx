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
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useOptionalRecoveryScope } from '../contexts/RecoveryQueryBoundary';
import {
  recoveryConfigKey,
  useRecoveryConfig,
} from '../hooks/useRecoveryConfig';
import { useTelemetryNotice } from '../hooks/useTelemetryNotice';
import { useTelemetryStatus } from '../hooks/useTelemetryStatus';
import { useUiMessages } from '../i18n/UiMessages';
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

/** One destination the card's first line reads. */
interface CardDestination {
  name: 'Kontour' | 'the additional destination';
  /** The saved choice for it. */
  choice: TelemetryTier;
  /** Detailed has a current acknowledgement here, so it sends Detailed. */
  confirmed: boolean;
  /** Anonymous counts may go there: a confirmed choice (an older host: a notice). */
  mayCount: boolean;
}

/**
 * The host could not put an earlier sharing choice back, so it sends nothing
 * until that is done (`telemetry_consent_recovery_pending`).
 */
const SHARING_RECOVERY_PENDING_WORDS =
  'Your sharing choice could not be saved or fully undone, so Station sends nothing until it is undone. Try again, or restart Station.';

class SharingRecoveryPendingError extends Error {
  constructor() {
    super(SHARING_RECOVERY_PENDING_WORDS);
    this.name = 'SharingRecoveryPendingError';
  }
}

/**
 * The card's first line, from what is true now. A destination is read only
 * when Station may send to it (not under Do Not Track, not turned off by a
 * managed policy), it has an address now and the status lists it. One that
 * does not count is ignored in every row, even if it still holds a receipt.
 * Detailed does not wait for the anonymous-counts notice, so a confirmed
 * Detailed destination never says nothing is sent; where Detailed is
 * confirmed for one destination and not the other, each is named and the
 * other's own notice decides what it sends.
 */
function usageSharingCardLede(
  text: ReturnType<typeof useUiMessages>,
  state: {
    choice: TelemetryTier | undefined;
    dnt: boolean;
    destinations: readonly CardDestination[];
  },
): string {
  const tail =
    ' ' +
    text('Choose once; you can change it in Settings → Privacy & sharing.');
  // With nothing in force the radio falls back to the two saved choices, and
  // an undefined choice here means those differ.
  const differ = state.choice === undefined;
  if (state.dnt)
    return differ
      ? text(
          'Do Not Track is on, so nothing is shared. Your choices for the two destinations differ; the one you save applies to both once it is off.',
        )
      : text(
          'Do Not Track is on, so nothing is shared. The choice you save applies if you turn it off.',
        );
  if (state.destinations.length === 0)
    return differ
      ? text(
          'Station has no usage destination here, so nothing is sent. Your choices for the two destinations differ; the one you save applies to both.',
        )
      : text(
          'Station has no usage destination here, so nothing is sent. The choice you save applies if one is configured.',
        );
  const noneMayCount = !state.destinations.some(
    (destination) => destination.mayCount,
  );
  switch (state.choice) {
    case undefined:
      return (
        text(
          'Your choices differ between the two destinations. Choosing an option changes both.',
        ) + tail
      );
    case 'off':
      return text('Station is set not to send usage.') + tail;
    case 'lite':
      return noneMayCount
        ? text(
            'Station is set to send anonymous usage counts, but nothing is sent until you save a choice.',
          ) + tail
        : text('Station is set to send anonymous usage counts.') + tail;
    case 'full': {
      const sending = state.destinations.find(
        (destination) => destination.confirmed,
      );
      const waiting = state.destinations.find(
        (destination) => !destination.confirmed,
      );
      if (!waiting)
        return text('Station is set to send detailed usage.') + tail;
      if (!sending)
        return noneMayCount
          ? text(
              'Detailed usage is chosen but not yet confirmed, and nothing is sent until you save a choice.',
            ) + tail
          : text(
              'Detailed usage is chosen but not yet confirmed, so Station is set to send only anonymous usage counts.',
            ) + tail;
      return waiting.mayCount
        ? text`Station is set to send detailed usage to ${text(sending.name)}. Detailed usage for ${text(waiting.name)} is not yet confirmed, so only anonymous usage counts are set to go there.` +
            tail
        : text`Station is set to send detailed usage to ${text(sending.name)}. Detailed usage for ${text(waiting.name)} is not yet confirmed, and nothing is sent there until you save a choice.` +
            tail;
    }
  }
}

export function UsageSharingPrompt({
  data,
  onClose,
  onDecided,
  dialog = false,
  card = false,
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
  initialChoiceRef?: RefObject<HTMLInputElement | null>;
}) {
  const text = useUiMessages();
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
  // Only the card records a notice, and only its own Save choice remembers
  // that the choices were on screen. The dialog confirms by the choice itself.
  const notice = useTelemetryNotice(card, { remember: card });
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
  // The destinations the card reads (see `usageSharingCardLede`); the selected
  // radio reads the same set, so the line and the selection cannot disagree.
  const cardDestinations: CardDestination[] = (
    ['kontour', 'operator'] as const
  ).flatMap((id) => {
    const state = status.data?.publishers[id];
    if (
      !state ||
      telemetrySendingForbidden(state) ||
      state.endpointConfigured === false
    )
      return [];
    return [
      {
        name: id === 'kontour' ? 'Kontour' : 'the additional destination',
        choice: id === 'kontour' ? kontourChoice : additionalChoice,
        confirmed: state.tier === 'full',
        // A host that records confirmations sends on the strength of the
        // saved choice alone; an older one on the strength of the notice.
        mayCount:
          state.confirmationTier !== undefined ||
          (status.data?.bundledConsent !== true &&
            status.data?.liteNotices?.[id]?.inventoryRevision ===
              status.data?.liteInventoryRevision),
      },
    ];
  });
  const preselected =
    card && cardDestinations.length > 0
      ? cardDestinations.map((destination) => destination.choice)
      : [kontourChoice, additionalChoice];
  const initialChoice = preselected.every((value) => value === preselected[0])
    ? preselected[0]
    : undefined;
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
  // Whether the host takes a choice and its receipts in one request. An older
  // host would save the choice and drop the receipts, so the card then saves
  // the way Settings does and keeps itself open unless the receipts are stored.
  const bundled = status.data?.bundledConsent === true;
  const [showSent, setShowSent] = useState(false);
  /** Save was pressed while the choices had never been on screen. */
  const [notPresented, setNotPresented] = useState(false);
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
      recordNotice?: (() => Promise<void>) | undefined;
      /** The card's receipts, sent with its choice so both land or neither does. */
      notices?: Array<{
        publisher: 'kontour' | 'operator';
        inventoryRevision: string;
      }>;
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
        if (!response.ok) {
          // A rollback that could not finish is told apart by the response's
          // code, never by its wording.
          const failure = (await response.json().catch(() => undefined)) as
            | { code?: unknown }
            | undefined;
          throw failure?.code === 'telemetry_consent_recovery_pending'
            ? new SharingRecoveryPendingError()
            : new Error('Your sharing choice could not be saved. Try again.');
        }
        const result = await response.json();
        if (
          !result.success ||
          result.ignoredKeys?.some(
            (entry: { key: string }) =>
              entry.key === 'telemetryTier' || entry.key === 'telemetryConsent',
          )
        )
          throw new Error('Your sharing choice could not be saved. Try again.');
      };
      if (card && bundled) {
        // One request: the host applies the receipts and the preference as one
        // result, and puts every receipt back if the preference is refused or
        // cannot be written. Nothing is left that could authorize a send.
        const acknowledgements: Array<{
          publisher: 'kontour' | 'operator';
          destination?: string;
          inventoryRevision: string;
        }> = [];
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
            acknowledgements.push({
              publisher: 'kontour',
              destination: author.destination,
              inventoryRevision: author.inventoryRevision,
            });
          }
          acknowledgements.push({
            publisher: 'operator',
            inventoryRevision: data.inventoryRevision,
          });
        }
        const notices = action.notices ?? [];
        await write('/config/app?telemetryConfirmation=onboarding', 'PUT', {
          telemetryTier: { kontour: next, operator: next },
          ...(acknowledgements.length > 0 || notices.length > 0
            ? { telemetryConsent: { acknowledgements, notices } }
            : {}),
        });
        return { ...target, dnt, noticeSaved: true };
      }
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
      await write('/config/app?telemetryConfirmation=onboarding', 'PUT', {
        telemetryTier: {
          kontour: next,
          operator: next,
        },
      });
      // An older host cannot take the receipts with the choice: the card's
      // notice is written separately and must be able to be.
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
      {(save.isError || notice.isError || notPresented) && (
        <PageCallout
          calloutId="usage-sharing-error"
          tone="error"
          role="alert"
          ariaLabel="Sharing choice error"
        >
          {notPresented
            ? 'These choices were not on screen, so nothing was saved. Scroll to them and try again.'
            : save.isError
              ? save.error instanceof SharingRecoveryPendingError
                ? text(SHARING_RECOVERY_PENDING_WORDS)
                : card && bundled
                  ? 'Your sharing choice could not be saved, and nothing was changed. Try again.'
                  : 'Your sharing choice could not be saved. Try again.'
              : save.data?.noticeSaved === false
                ? 'Your sharing choice was saved, but the notice could not be saved. Anonymous counts stay paused. Try Save choice again.'
                : 'The notice could not be saved. Anonymous counts stay paused until it is saved.'}
        </PageCallout>
      )}
    </section>
  );
  const close = () => {
    onClose();
    if (save.data?.noticeSaved === false) {
      void client.invalidateQueries({ queryKey: ['config'] });
      void client.invalidateQueries({ queryKey: ['telemetry-status'] });
    }
  };
  const canSave = (tier: TelemetryTier) =>
    !save.isPending &&
    !!status.data &&
    canChooseTelemetryTier(
      data.capabilities,
      tier,
      ['kontour', 'operator'],
      settings?.telemetryTier,
      dnt,
    );
  // Two labelled actions (#3045). The confirm button names the selected
  // choice, so Lite is preselected but Off is one deliberate choice away, and
  // "Not now" records nothing.
  const actions = (
    <>
      <Button variant="secondary" onClick={onClose}>
        {save.isPending ? 'Close' : 'Not now'}
      </Button>
      <Button
        variant="secondary"
        onClick={() => {
          if (choice !== undefined) save.mutate({ next: choice });
        }}
        disabled={choice === undefined || !canSave(choice)}
      >
        {choice === 'off'
          ? 'Turn off'
          : choice === 'full'
            ? 'Share detailed usage'
            : 'Share anonymous counts'}
      </Button>
    </>
  );
  if (card) {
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
                  variant="ghost"
                  tone="link"
                  aria-expanded={showSent}
                  onClick={() => setShowSent((open) => !open)}
                >
                  See exactly what is sent
                </Button>
              ) : (
                <span />
              )}
              <Button
                variant="secondary"
                onClick={() => {
                  if (choice === undefined) return;
                  // A choice is confirmed only from choices the person was
                  // shown. If they were not on screen, nothing is saved.
                  const notices = notice.shownTargets();
                  // An older host cannot take the receipts with the choice, so
                  // the notice is written separately and must be able to be.
                  const record = bundled ? undefined : notice.prepareShown();
                  const savable =
                    notices !== undefined && (bundled || record !== undefined);
                  setNotPresented(!savable);
                  if (savable)
                    save.mutate({
                      next: choice,
                      recordNotice: record,
                      notices,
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
          {usageSharingCardLede(text, {
            choice: initialChoice,
            dnt,
            destinations: cardDestinations,
          })}
        </p>
      </HomeCard>
    );
  }
  return dialog ? (
    <Dialog
      title="Usage sharing"
      closeLabel="Close usage sharing"
      onClose={onClose}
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
