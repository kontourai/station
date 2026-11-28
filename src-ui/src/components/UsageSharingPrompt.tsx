import {
  PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
  type TelemetryTier,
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
import { useTelemetryStatus } from '../hooks/useTelemetryStatus';
import { useDecisionSurface } from '../lib/custom-appearance/decision-surfaces';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { PageCallout } from './PageCallout';
import { ResponsiveSurfaceActions } from './ResponsiveDialogSurface';
import {
  canChooseTelemetryTier,
  detailedConfirmation,
  kontourReceivesOnlyLite,
  type SharingDisclosure,
  TelemetryChoiceLimit,
  UsageSharingChoices,
} from './UsageSharingChoices';

export function UsageSharingPrompt({
  data,
  onClose,
  onDecided,
  dialog = false,
  initialChoiceRef,
}: {
  data: SharingDisclosure & { inventoryRevision: string };
  onClose: () => void;
  onDecided: (apiBase: string, dnt: boolean) => void;
  dialog?: boolean;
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
    mutationFn: async (next: TelemetryTier) => {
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
      await write('/config/app?telemetryConfirmation=onboarding', 'PUT', {
        telemetryTier: {
          kontour: next,
          operator: next,
        },
      });
      return { ...target, dnt };
    },
    onError: () => {
      void client.invalidateQueries({
        queryKey: ['usage-telemetry-disclosure'],
      });
    },
    onSuccess: (target) => {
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
      data-testid={
        dialog ? 'usage-telemetry-disclosure-modal' : 'first-run-disclosure'
      }
    >
      <UsageSharingChoices
        firstRun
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
      {initialChoice === undefined && (
        <p>
          Your current choices differ between the two destinations. Choosing an
          option changes both. Not now keeps your current choices.
        </p>
      )}
      {save.isError && (
        <PageCallout
          calloutId="usage-sharing-error"
          tone="error"
          role="alert"
          ariaLabel="Sharing choice error"
        >
          Your sharing choice could not be saved. Try again.
        </PageCallout>
      )}
    </section>
  );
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
          if (choice !== undefined) save.mutate(choice);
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
  return dialog ? (
    <Dialog
      title="Usage sharing"
      eyebrow="Privacy & sharing"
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
