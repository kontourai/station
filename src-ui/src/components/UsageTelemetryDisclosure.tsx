import {
  PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
  type TelemetryChoiceCapabilities,
  type TelemetryFeedbackReason,
  type TelemetryPublisherId,
  type TelemetryPublisherStatus,
  type TelemetryTier,
} from '@kontourai/station-contracts/product-telemetry';
import {
  authenticatedFetch,
  getJson,
  mutateJson,
  useConfigQuery,
  useUpdateConfigMutation,
} from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
} from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useOptionalRecoveryScope } from '../contexts/RecoveryQueryBoundary';
import {
  recoveryConfigKey,
  useRecoveryConfig,
} from '../hooks/useRecoveryConfig';
import { useTelemetryStatus } from '../hooks/useTelemetryStatus';
import { useUiMessages } from '../i18n/UiMessages';
import { describeStationFailure } from '../utils/stationFailure';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { ResponsiveSurfaceActions } from './ResponsiveDialogSurface';
import { SkeletonBlock } from './state';
import { TelemetryFeedbackPrompt } from './TelemetryFeedbackPrompt';
import {
  kontourReceivesOnlyLite,
  SHARING_LABELS,
  type TelemetryChoiceAuthority,
} from './UsageSharingChoices';
import { UsageSharingPrompt } from './UsageSharingPrompt';
import './UsageTelemetryDisclosure.css';

type Disclosure = {
  acknowledged: boolean;
  inventoryRevision: string;
  /** Versioned envelope disclosure; older servers omit it. */
  envelope?: string;
  acknowledgementProtocol?: number;
  events: Record<
    string,
    {
      description: string;
      properties: Record<string, { domain: string | readonly string[] }>;
    }
  >;
  /**
   * Whether THIS host has a telemetry endpoint. Optional because a paired
   * peer may be running an older build that does not report it; the summary
   * below then drops the clause rather than guessing, because "nothing is
   * sent" is a claim about a host, not a general reassurance.
   */
  endpointConfigured?: boolean;
  additionalHost?: string;
  authorDisclosure?: Disclosure & { destination: string };
  /**
   * The EFFECTIVE `telemetryEnabled` setting — the stored value folded over
   * the `STATION_TELEMETRY_ENABLED` fallback and the default, which is what
   * actually governs emission. Read rather than derived from `AppConfig`
   * alone so the first-run step cannot offer to turn off something the
   * environment has already turned off.
   */
  telemetryEnabled?: boolean;
  publishers?: Partial<Record<TelemetryPublisherId, TelemetryPublisherStatus>>;
  /**
   * Which link of that chain won. `'env'` is the one that matters: the value
   * is in force but nothing durable records it, so keeping it has to write it
   * down or the choice evaporates when the variable does.
   */
  enabledSource?: 'config' | 'env' | 'default';
  /**
   * What THIS caller may do with the choice, as the server's own gates will
   * decide it. Absent on older hosts, which keep the behaviour they had.
   */
  capabilities?: TelemetryChoiceCapabilities;
};

/**
 * "Not now" — a dismissal that survives a reload.
 *
 * The dialog needs an exit that does not require the acknowledgement to
 * succeed — a revoked session, a 403, or an unwritable receipt path otherwise
 * traps the user behind a modal whose single action keeps failing, with the
 * connection-recovery UI it covers unreachable. But the
 * component re-mounts on every route, so component state would forget the
 * dismissal immediately; it lives here instead.
 *
 * The dismissal used to be page-lifetime only ("a reload shows it again
 * exactly as it does today"), which the #765 B1 re-verification proved is a
 * nag loop in practice: every full page load reset the module flag, so the
 * modal re-opened on every visit to `/` and followed the user to `/agents`,
 * where its focus trap swallowed the engine list. A declined disclosure is
 * therefore SNOOZED in localStorage (same pattern and reasoning as
 * `utils/activity-snooze-store.ts`): the modal stays away for
 * `SNOOZE_DURATION_MS`, then re-offers. It re-offers immediately when the
 * server publishes a different `inventoryRevision` — a changed inventory is
 * new information the user has not declined. The snooze is deliberately not a
 * substitute for a receipt or an explicit revision-bound local decision.
 */
export const USAGE_TELEMETRY_SNOOZE_STORAGE_KEY =
  'station.usage-telemetry-disclosure.snoozed';
/** A week: long enough to stop the every-visit nag, short enough that an unacknowledged inventory keeps resurfacing. */
export const USAGE_TELEMETRY_SNOOZE_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

type SnoozeRecord = {
  /** Epoch ms at which the snooze lapses. */
  until: number;
  /** The inventory the user declined; a different revision re-prompts. */
  inventoryRevision: string;
};

/** Read fresh on every check (cheap, and it is what makes a reload honest). */
function readSnoozeRecord(): SnoozeRecord | null {
  try {
    const raw = window.localStorage.getItem(USAGE_TELEMETRY_SNOOZE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const candidate = parsed as Record<string, unknown>;
    if (
      typeof candidate.until !== 'number' ||
      typeof candidate.inventoryRevision !== 'string'
    ) {
      return null;
    }
    return {
      until: candidate.until,
      inventoryRevision: candidate.inventoryRevision,
    };
  } catch {
    // No storage (privacy mode, opaque origin) — the in-memory page-lifetime
    // flag below still covers this session.
    return null;
  }
}

function isSnoozedFor(inventoryRevision: string | undefined): boolean {
  const record = readSnoozeRecord();
  return (
    record !== null &&
    record.until > Date.now() &&
    record.inventoryRevision === (inventoryRevision ?? '')
  );
}

/**
 * The page-lifetime half of the dismissal: it keeps this session honest even
 * when localStorage is unavailable or the write fails, and it is what the
 * `useSyncExternalStore` subscription below actually observes.
 */
let dismissedForPageLifetime = false;
let dismissedRevisionForPage: string | undefined;
const dismissalListeners = new Set<() => void>();

function subscribeToDismissal(listener: () => void): () => void {
  dismissalListeners.add(listener);
  return () => {
    dismissalListeners.delete(listener);
  };
}

function readDismissal(): string | undefined {
  return dismissedForPageLifetime ? dismissedRevisionForPage : undefined;
}

/**
 * Every dismissal route — "Not now", ✕, Escape, a backdrop click, and the
 * first-run chapter closing over the disclosure step — lands here.
 */
function dismissUsageTelemetryDisclosure(
  inventoryRevision: string | undefined,
): void {
  if (
    dismissedForPageLifetime &&
    dismissedRevisionForPage === inventoryRevision
  )
    return;
  dismissedForPageLifetime = true;
  dismissedRevisionForPage = inventoryRevision;
  try {
    const record: SnoozeRecord = {
      until: Date.now() + USAGE_TELEMETRY_SNOOZE_DURATION_MS,
      inventoryRevision: inventoryRevision ?? '',
    };
    window.localStorage.setItem(
      USAGE_TELEMETRY_SNOOZE_STORAGE_KEY,
      JSON.stringify(record),
    );
  } catch {
    // Best-effort: the snooze is a convenience, not state worth failing over.
  }
  for (const listener of dismissalListeners) listener();
}

// DNT saves and paired-device withdrawals can finish without a Full receipt.
// This is a local decision reminder, never a Full acknowledgement. Bind it to
// the API base and disclosure revision so another API base or new wording
// still prompts; two Stations behind one origin share it.
const DECISIONS_STORAGE_KEY =
  'station.usage-telemetry-disclosure.dnt-decisions';
const decisionsForPage = new Map<string, string>();

function readDisclosureDecision(apiBase: string): string | null {
  const pageRevision = decisionsForPage.get(apiBase);
  if (pageRevision) return pageRevision;
  try {
    const raw = window.localStorage.getItem(DECISIONS_STORAGE_KEY);
    const records: unknown = raw ? JSON.parse(raw) : null;
    if (records && typeof records === 'object' && !Array.isArray(records)) {
      const revision = (records as Record<string, unknown>)[apiBase];
      if (typeof revision === 'string') return revision;
    }
  } catch {
    // The page-lifetime record still closes Save when storage is unavailable.
  }
  return null;
}

function recordDisclosureDecision(
  apiBase: string,
  inventoryRevision: string,
): void {
  decisionsForPage.set(apiBase, inventoryRevision);
  try {
    const raw = window.localStorage.getItem(DECISIONS_STORAGE_KEY);
    const records: unknown = raw ? JSON.parse(raw) : {};
    window.localStorage.setItem(
      DECISIONS_STORAGE_KEY,
      JSON.stringify({
        ...(records && typeof records === 'object' && !Array.isArray(records)
          ? records
          : {}),
        [apiBase]: inventoryRevision,
      }),
    );
  } catch {
    // Best-effort persistence, with the same page-lifetime fallback as snooze.
  }
  for (const listener of dismissalListeners) listener();
}

/** Module state and the snooze outlive a test; each case needs its own page. */
export function resetUsageTelemetryDisclosureDismissal(): void {
  dismissedForPageLifetime = false;
  dismissedRevisionForPage = undefined;
  decisionsForPage.clear();
  try {
    window.localStorage.removeItem(DECISIONS_STORAGE_KEY);
    window.localStorage.removeItem(USAGE_TELEMETRY_SNOOZE_STORAGE_KEY);
  } catch {
    // Nothing persisted, nothing to clear.
  }
  for (const listener of dismissalListeners) listener();
}

/**
 * The disclosure route is mounted before `StationRuntime` finishes
 * constructing the service behind it, so a cold first paint legitimately meets
 * a 503. That is "not yet", not a failure — and the app's query defaults
 * (`retry: 1`, `refetchOnMount: false`, a five-minute `staleTime`) would cache
 * the resulting error state and withhold the disclosure for the whole session.
 * Distinguishing the status here is what lets the query keep asking.
 */
class UsageTelemetryNotReadyError extends Error {
  constructor() {
    super('Usage telemetry disclosure is not ready yet.');
    this.name = 'UsageTelemetryNotReadyError';
  }
}

/** ~10s of asking at a fixed interval; the service appears within a second. */
const NOT_READY_RETRY_LIMIT = 20;
const NOT_READY_RETRY_DELAY_MS = 500;

class UsageTelemetryProtocolUpdateRequiredError extends Error {}
class UsageTelemetryAcknowledgementForbiddenError extends Error {}

async function responseData(response: Response): Promise<Disclosure> {
  if (response.status === 426)
    throw new UsageTelemetryProtocolUpdateRequiredError(
      'Update this app to acknowledge the current usage telemetry inventory.',
    );
  if (response.status === 503) throw new UsageTelemetryNotReadyError();
  if (!response.ok)
    throw new Error("Couldn't load the usage telemetry disclosure.");
  return (await response.json()).data;
}

async function acknowledgementData(response: Response): Promise<Disclosure> {
  if (response.status === 403)
    throw new UsageTelemetryAcknowledgementForbiddenError(
      "This device can't turn on detailed usage telemetry. The Station operator can review it in Settings.",
    );
  return responseData(response);
}

/**
 * The one read of the inventory, shared by every surface in the SAME tree.
 *
 * React Query dedupes on the key, so surfaces asking together get the SAME
 * request — not two, and never two different answers. The recovery shell
 * and the protected tree deliberately do NOT share: the recovery read is
 * identity-scoped (a same-origin rotation must commit pending, never the
 * previous authority's inventory), while the protected read rides its own
 * per-authority client.
 */
export interface UsageTelemetryDisclosureState {
  data: Disclosure | undefined;
  /** The main read OR the Kontour author read failed. */
  isError: boolean;
  /**
   * The main disclosure read failed. The author read can fail on its own; it
   * says nothing about what this caller may choose.
   */
  readError: boolean;
  /** The query has answered — with an inventory or with a failure. */
  settled: boolean;
  pendingChoice: boolean;
  /** Do Not Track is on: nothing is sent, whatever is chosen. */
  dntActive: boolean;
  /** The choice can open automatically because the person has not snoozed it. */
  outstanding: boolean;
  /**
   * The choice can be offered to this caller and completed by it: a host that
   * reports per-destination tiers, a caller allowed to record a notice, and no
   * managed policy or missing destination that leaves nothing to decide. It
   * says nothing about whether the choice was already seen.
   */
  askable: boolean;
  dismissalRevision?: string;
}

/**
 * The recovery-scoped disclosure key, exported so recovery writers update
 * exactly what the recovery shell reads. The protected tree keeps the
 * bare `['usage-telemetry-disclosure', apiBase]` key below: the two
 * trees own different clients, so sharing one entry would let a
 * same-origin rotation serve the previous authority's inventory to the
 * recovery decision.
 */
export function recoveryDisclosureKey(apiBase: string, identityKey: string) {
  return [
    'usage-telemetry-disclosure',
    'recovery',
    apiBase,
    identityKey,
  ] as const;
}

export function useUsageTelemetryDisclosureState(): UsageTelemetryDisclosureState {
  const { apiBase } = useApiBase();
  // Dual owner: the recovery gate's first-run modal renders inside
  // `RecoveryQueryBoundary` (scoped read, below); the Settings section
  // and the first-run chapter render in the protected tree (bare key on
  // their own per-authority client, exactly as before). No throwing
  // scope read here — this hook must mount in both trees.
  const scope = useOptionalRecoveryScope();
  const scoped = scope !== null;
  const pageDismissed = useSyncExternalStore(
    subscribeToDismissal,
    readDismissal,
  );
  const decisionApiBase = scoped ? scope.apiBase : apiBase;
  const localDecision = useSyncExternalStore(subscribeToDismissal, () =>
    readDisclosureDecision(decisionApiBase),
  );
  const query = useQuery({
    queryKey: scoped
      ? recoveryDisclosureKey(scope.apiBase, scope.identityKey)
      : ['usage-telemetry-disclosure', apiBase],
    queryFn: ({ signal }) =>
      scoped
        ? getJson(`${scope.apiBase}/api/usage-telemetry/disclosure`, {
            signal,
            timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
            ...(scope.requestScope ? { requestScope: scope.requestScope } : {}),
          }).then(responseData)
        : authenticatedFetch(`${apiBase}/api/usage-telemetry/disclosure`, {
            signal,
          }).then(responseData),
    retry: (failureCount, error) =>
      error instanceof UsageTelemetryNotReadyError
        ? failureCount < NOT_READY_RETRY_LIMIT
        : failureCount < 1,
    retryDelay: (failureCount, error) =>
      error instanceof UsageTelemetryNotReadyError
        ? NOT_READY_RETRY_DELAY_MS
        : Math.min(1000 * 2 ** failureCount, 30_000),
  });
  const status = useTelemetryStatus(query.data?.publishers !== undefined);
  const authorCanReceiveFull =
    !!status.data?.authorEndpoint &&
    !kontourReceivesOnlyLite(status.data.publishers.kontour);
  const author = useQuery({
    queryKey: [
      'usage-telemetry-disclosure',
      decisionApiBase,
      scope?.identityKey,
      'kontour',
      status.data?.authorEndpoint,
    ],
    enabled: authorCanReceiveFull,
    queryFn: ({ signal }) =>
      scoped
        ? getJson(
            `${decisionApiBase}/api/usage-telemetry/disclosure?publisher=kontour`,
            {
              signal,
              timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
              ...(scope.requestScope
                ? { requestScope: scope.requestScope }
                : {}),
            },
          ).then(responseData)
        : authenticatedFetch(
            `${decisionApiBase}/api/usage-telemetry/disclosure?publisher=kontour`,
            { signal },
          ).then(responseData),
  });
  const dntActive = Object.values(status.data?.publishers ?? {}).some(
    (state) => state?.reason === 'DNT',
  );
  // Pin eligibility for this mounted choice: recording its visible notice must
  // not make it disappear before the person can save or dismiss it.
  const eligibility = useRef<{ target: string; outstanding: boolean } | null>(
    null,
  );
  const target = JSON.stringify([
    decisionApiBase,
    scope?.identityKey,
    query.data?.inventoryRevision,
    status.data?.liteInventoryRevision,
    status.data?.authorEndpoint,
    authorCanReceiveFull,
    author.data?.acknowledged,
    dntActive,
    status.data?.publishers.kontour?.confirmationTier,
    status.data?.publishers.operator?.confirmationTier,
  ]);
  if (
    query.data?.publishers &&
    status.data &&
    eligibility.current?.target !== target
  ) {
    eligibility.current = {
      target,
      outstanding: Object.entries(status.data.publishers).some(
        ([id, state]) =>
          (id === 'kontour' || id === 'operator') &&
          state &&
          (state.reason === 'DNT' ||
            (state.userChoice === 'full' &&
              (id === 'kontour'
                ? authorCanReceiveFull && !author.data?.acknowledged
                : !query.data?.acknowledged)) ||
            (state.tier === 'lite' &&
              !state.userChoice &&
              state.confirmationTier === undefined)),
      ),
    };
  }
  // The persisted snooze is checked against the CURRENT inventory revision:
  // a snooze recorded for an older inventory does not cover a new one. Read
  // in render rather than through the store subscription because it needs the
  // query's answer; the subscription still forces the re-render whenever a
  // dismissal happens on this page.
  const operator = query.data?.publishers?.operator;
  const decidedLocally =
    localDecision === query.data?.inventoryRevision &&
    (query.data?.publishers
      ? dntActive ||
        (operator?.userChoice === 'off' &&
          status.data?.publishers.kontour?.tier === 'off')
      : operator?.reason === 'DNT' ||
        operator?.userChoice === 'off' ||
        operator?.userChoice === 'lite');
  const inactiveWithoutEndpoint =
    query.data?.endpointConfigured === false &&
    !status.data?.authorEndpoint &&
    (query.data.publishers
      ? Object.values(query.data.publishers).every(
          (state) => state?.tier === 'off',
        )
      : query.data.telemetryEnabled === false);
  // Never prompt a caller for a decision it cannot complete: `actionable`
  // says whether this caller can finish a choice. Outside DNT a choice is
  // confirmed by writing it, which needs `raise`; closing the Home card
  // records nothing. Under DNT a kept or lowered choice resolves it locally,
  // which needs `lower`. A QR-paired phone has neither outside DNT, so no
  // card or dialog is offered to it, and no snooze is written. Settings still
  // shows the choice.
  const capabilities = query.data?.capabilities;
  const actionable =
    !capabilities || (capabilities.lower && (dntActive || capabilities.raise));
  const dismissalRevision = query.data?.publishers
    ? `${query.data.inventoryRevision}:${status.data?.liteInventoryRevision ?? ''}:${status.data?.authorEndpoint ?? ''}:${dntActive}`
    : query.data?.inventoryRevision;
  // #4521: a managed policy turned telemetry off; there is nothing to decide.
  const managedOff = Object.values(status.data?.publishers ?? {}).some(
    (state) => state?.reason === 'managed',
  );
  const snoozed =
    (pageDismissed !== undefined && pageDismissed === dismissalRevision) ||
    isSnoozedFor(dismissalRevision);
  const pendingChoice =
    !query.isLoading &&
    !!query.data?.events &&
    (query.data.publishers
      ? eligibility.current?.target === target &&
        eligibility.current.outstanding
      : !query.data.acknowledged) &&
    actionable &&
    !managedOff &&
    !inactiveWithoutEndpoint &&
    !decidedLocally;
  return {
    data: query.data
      ? {
          ...query.data,
          ...(authorCanReceiveFull && author.data
            ? {
                authorDisclosure: author.data as Disclosure & {
                  destination: string;
                },
              }
            : {}),
        }
      : undefined,
    dismissalRevision,
    isError: query.isError || (authorCanReceiveFull && author.isError),
    readError: query.isError,
    settled:
      !query.isLoading &&
      (!query.data?.publishers || !status.isLoading) &&
      (!authorCanReceiveFull || !author.isLoading),
    askable:
      !query.isLoading &&
      !!query.data?.events &&
      !!query.data.publishers &&
      actionable &&
      !managedOff &&
      !inactiveWithoutEndpoint,
    pendingChoice,
    dntActive,
    outstanding: pendingChoice && !snoozed,
  };
}

/**
 * What Settings may offer this caller, from the disclosure state. Nothing is
 * offered until the disclosure has settled, because its capabilities say what
 * this caller may choose. Only the MAIN read decides that; a failed Kontour
 * author read does not. An answer from an earlier successful read (with or
 * without capabilities) still holds while a refetch fails.
 */
export function usageSharingChoiceAuthority(
  state: Pick<UsageTelemetryDisclosureState, 'settled' | 'readError' | 'data'>,
): TelemetryChoiceAuthority {
  if (!state.settled) return 'loading';
  if (state.readError && !state.data) return 'error';
  return state.data?.capabilities;
}

/**
 * The destination line in Settings. The main read reports the destination; a
 * failed Kontour author read says nothing about it. `null` while unsettled.
 */
export function telemetryDestinationHint(
  state: Pick<UsageTelemetryDisclosureState, 'settled' | 'readError' | 'data'>,
): string | null {
  if (!state.settled) return null;
  if (state.readError)
    return 'Could not read whether a destination is configured.';
  if (state.data?.endpointConfigured === false)
    return 'No additional destination configured.';
  if (state.data?.endpointConfigured === true)
    return 'Additional destination configured.';
  return 'This Station has not reported whether a destination is configured.';
}

function useAcknowledgeDisclosure(onAcknowledged?: () => void) {
  const { apiBase } = useApiBase();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      inventoryRevision,
    }: {
      inventoryRevision: string;
      tier?: TelemetryTier;
    }) =>
      authenticatedFetch(
        `${apiBase}/api/usage-telemetry/disclosure/acknowledgements`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            acknowledgementProtocol: PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
            inventoryRevision,
          }),
        },
      ).then(acknowledgementData),
    onSuccess: (data) => {
      queryClient.setQueryData(['usage-telemetry-disclosure', apiBase], data);
      void queryClient.invalidateQueries({ queryKey: ['telemetry-status'] });
      onAcknowledged?.();
    },
    onError: (error, target) => {
      if (
        error instanceof UsageTelemetryAcknowledgementForbiddenError &&
        target.tier &&
        target.tier !== 'full'
      ) {
        recordDisclosureDecision(apiBase, target.inventoryRevision);
        onAcknowledged?.();
      }
      return queryClient.invalidateQueries({
        queryKey: ['usage-telemetry-disclosure', apiBase],
      });
    },
  });
}

/** The inventory itself — one copy, rendered by all three presentations. */
function DisclosureInventory({ data }: { data: Disclosure }) {
  return (
    <>
      <p className="usage-telemetry-disclosure__lede">
        Detailed usage telemetry sends these pseudonymous product-usage events
        only when a telemetry endpoint is configured. Its installation hash
        rotates monthly and is never linked to an account by Station. It never
        sends conversation content, filesystem paths, repository names,
        hostnames, branches, account identities, or other free text.
      </p>
      {data.envelope && (
        <p className="usage-telemetry-disclosure__lede">{data.envelope}</p>
      )}
      {Object.entries(data.events).map(([event, definition]) => (
        <div className="usage-telemetry-disclosure__event" key={event}>
          <strong>{event}</strong>
          <p>{definition.description}</p>
          <ul>
            {Object.entries(definition.properties).map(([property, detail]) => (
              <li key={property}>
                <code>{property}</code>:{' '}
                {Array.isArray(detail.domain)
                  ? detail.domain.join(', ')
                  : detail.domain}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

function acknowledgeErrorNotice(
  isError: boolean,
  error: unknown,
  errorRef: Ref<HTMLParagraphElement>,
): ReactNode {
  const updateRequired =
    error instanceof UsageTelemetryProtocolUpdateRequiredError ||
    (typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      error.status === 426);
  return isError ? (
    <p
      className="usage-telemetry-disclosure__error"
      role="alert"
      tabIndex={-1}
      ref={errorRef}
    >
      {updateRequired
        ? 'Update this app to acknowledge the current usage telemetry inventory. You can dismiss this disclosure or turn telemetry off.'
        : 'The disclosure acknowledgement could not be saved.'}
    </p>
  ) : null;
}

/**
 * The class names one presentation dresses the shared disclosure in.
 *
 * The COPY and the derivations below are shared; only this differs, and only
 * because the first-run step lives inside the chapter's dialog and takes its
 * typography and its own scrolling body from `FirstRunHomeChapter.css`, which
 * the standalone modal never loads. Two presentations in chrome, one in copy.
 */
interface DisclosureChrome {
  lede: string;
  inventory: string;
  /**
   * The inventory's own scroll container, where the presentation needs one: the
   * first-run step scrolls the LIST so its two actions stay on screen, while
   * the standalone dialog's panel already scrolls itself and Settings scrolls
   * the page. Absent means "this surface has somewhere else to scroll".
   */
  inventoryBody?: string;
}

const FIRST_RUN_CHROME: DisclosureChrome = {
  lede: 'first-run-chapter__lede',
  inventory: 'first-run-disclosure__inventory',
  inventoryBody: 'first-run-disclosure__body',
};

const STANDALONE_CHROME: DisclosureChrome = {
  // Its OWN class, not the inventory's `__lede`: that one is the paragraph
  // `DisclosureInventory` opens with, and the summary sits above the details
  // holding it — two different ledes wearing one name is how a later reader
  // restyles the wrong paragraph. They share their declarations in the
  // stylesheet, which is where sharing belongs.
  lede: 'usage-telemetry-disclosure__summary',
  inventory: 'usage-telemetry-disclosure__inventory',
};

/**
 * WHAT EVERY DISCLOSURE LEADS WITH: one derived sentence, with the generated
 * inventory reachable behind it.
 *
 * #1600: the standalone modal used to open with the whole schema and two
 * buttons that named neither choice, while the first-run step (#1582 A3) led
 * with the summary — so the same disclosure had two presentations of its own
 * copy, and the population that meets the modal (an upgraded home, and
 * Settings) never got the turn-it-off offer. This is the one presentation both
 * surfaces render.
 */
function DisclosureSummary({
  data,
  chrome,
}: {
  data: Disclosure;
  chrome: DisclosureChrome;
}) {
  const text = useUiMessages();
  return (
    <>
      <p className={chrome.lede}>
        {data.publishers?.operator?.reason === 'DNT'
          ? 'Do Not Track is on, so nothing is sent. Save your choice for later. Detailed usage still asks first once Do Not Track is off.'
          : text(usageTelemetryDisclosureSummary(data.endpointConfigured))}
      </p>
      <details className={chrome.inventory}>
        <summary>See exactly what is sent</summary>
        <div className={chrome.inventoryBody}>
          <DisclosureInventory data={data} />
        </div>
      </details>
    </>
  );
}

/**
 * The sentence the first screen leads with, derived from what the host
 * reports rather than asserted.
 *
 * `endpointConfigured` is the whole reason the server reports it: "none is
 * configured here, so nothing is sent" is a claim about THIS Station, and
 * before #1582 A3 nothing in the API could see the endpoint at all (it is
 * read from the environment in `UsageTelemetryService`'s constructor). An
 * older peer that does not report it gets the clause dropped, not guessed.
 */
export function usageTelemetryDisclosureSummary(
  endpointConfigured: boolean | undefined,
): string {
  const lede =
    'Pseudonymous usage events (monthly ID, never linked to your account) go only to a set endpoint';
  if (endpointConfigured === false)
    return `${lede}; none is configured, so nothing is sent.`;
  if (endpointConfigured === true) return `${lede}; one is configured here.`;
  return `${lede}.`;
}

/**
 * The two decisions the first screen offers, named after what they do.
 *
 * Both are derived from the EFFECTIVE setting, never from the label: on a
 * host the environment has already switched telemetry off, "Turn it off"
 * would be an action with nothing behind it and "Keep usage telemetry on"
 * would describe a state that is not the case.
 */
export function usageTelemetryDecisionLabels(enabled: boolean): {
  keep: string;
  change: string;
} {
  return enabled
    ? { keep: 'Keep usage telemetry on', change: 'Turn it off' }
    : { keep: 'Keep usage telemetry off', change: 'Turn it on' };
}

/** What a presentation needs to offer the decision, and nothing else. */
interface UsageTelemetryDecision {
  labels: { keep: string; change: string };
  /** A setting write or a receipt is in flight; both actions refuse to re-fire. */
  busy: boolean;
  /** Keep the state the host is in — recording it when only the env holds it. */
  keep: () => void;
  /** Make the other one true. */
  change: () => void;
  feedback?: ReactNode;
  dntChoice?: {
    value: TelemetryTier;
    onChange: (tier: TelemetryTier) => void;
  };
  /** The failure to disclose beside the actions, when there is one. */
  notice: ReactNode;
  /** The receipt failed, so the keeping action is a retry. */
  retry: boolean;
}

/**
 * THE decision, shared by every surface that offers it (#1600).
 *
 * Decisions use the same config write path as Settings. Tier-aware choices
 * persist the operator tier before acknowledging; legacy choices use
 * `telemetryEnabled`. Under DNT, saving only records the tier and never
 * acknowledges. An environment-only legacy choice must be persisted so it
 * survives removal of that variable. Refused writes never acknowledge.
 *
 * `data` is optional so this can be called before the inventory has settled,
 * where the hook rules require it; the actions no-op until it has.
 */
/**
 * The authority target a recovery decision is captured against. Built at
 * intent time — the click handler's own render, which is the latest
 * committed scope — and threaded through every guarded request that
 * decision makes, so a choice initiated for A can never update or
 * acknowledge B after an await: `useUpdateConfigMutation`'s global API
 * getter is NOT used here. The SDK verifies this capture against the
 * live credential-resolver settlement before dispatch AND around the
 * body decode; a rotation in between fails the write instead of
 * redirecting it at the new authority.
 */
interface RecoveryDecisionTarget {
  apiBase: string;
  identityKey: string;
  requestScope: ApiRequestScope | null;
}

interface RecoveryConfigWriteResult {
  data: unknown;
  ignoredKeys?: { key: string; reason: string }[];
}

function useUsageTelemetryDecision(
  data: Disclosure | undefined,
  onDecided?: () => void,
): UsageTelemetryDecision {
  // Dual owner (see the state hook above): a recovery scope means the
  // recovery shell — identity-scoped reads and guarded writes; null means
  // the protected tree — the existing shared-query contract, unchanged.
  // Every hook below runs unconditionally in both trees; only the ACTIVE
  // mode's results and mutators are used. The idle mode never fetches
  // (disabled queries, uninvoked mutations), so no bare `['config']`
  // entry is ever created on the stable recovery client and no scoped
  // entry on a protected client — and crucially nothing here throws for
  // rendering in either tree.
  const text = useUiMessages();
  const scope = useOptionalRecoveryScope();
  const scoped = scope !== null;
  const { apiBase } = useApiBase();

  const acknowledgeProtected = useAcknowledgeDisclosure(onDecided);
  // The SAME `['config']` query the Settings row reads and this write
  // invalidates. The disclosure query is NOT invalidated by a config write and
  // carries a five-minute `staleTime`, so reading the setting from it alone
  // answered with whatever was true when the surface first asked: defer the
  // run, change the toggle in Settings, come back, and the choice offered to
  // "keep" a state that had already moved. The disclosure stays the fallback
  // because it is the only thing that can see the environment.
  const protectedConfig = useConfigQuery({ enabled: !scoped });
  const updateProtected = useUpdateConfigMutation();

  // Identity-scoped recovery read (not the shared bare-key
  // `useConfigQuery`): under the stable boundary a bare entry would survive
  // its connection — including a same-origin credential rotation.
  const recoveryConfig = useRecoveryConfig();
  const queryClient = useQueryClient();
  const recoveryConfigWrite = useMutation({
    mutationFn: async (
      target: RecoveryDecisionTarget & {
        next: TelemetryTier;
        tierAware: boolean;
        feedbackReason?: TelemetryFeedbackReason;
      },
    ) => {
      const response = await mutateJson(
        `${target.apiBase}/config/app`,
        'PUT',
        {
          timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
          ...(target.requestScope ? { requestScope: target.requestScope } : {}),
        },
        target.tierAware
          ? {
              telemetryTier: { operator: target.next },
              ...(target.feedbackReason && target.feedbackReason !== 'skip'
                ? { telemetryFeedbackReason: target.feedbackReason }
                : {}),
            }
          : { telemetryEnabled: target.next === 'full' },
      );
      // Guarded when the target carries a scope: the decode re-asserts
      // the intent-time capture is still current after the bytes arrive.
      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error);
      }
      return result as RecoveryConfigWriteResult;
    },
  });
  const acknowledgeRecovery = useMutation({
    mutationFn: async (
      target: RecoveryDecisionTarget & {
        inventoryRevision: string;
        tier?: TelemetryTier;
      },
    ) => {
      const response = await mutateJson(
        `${target.apiBase}/api/usage-telemetry/disclosure/acknowledgements`,
        'POST',
        {
          timeoutMs: DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
          ...(target.requestScope ? { requestScope: target.requestScope } : {}),
        },
        {
          acknowledgementProtocol: PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
          inventoryRevision: target.inventoryRevision,
        },
      );
      return acknowledgementData(response);
    },
    onSuccess: (ackData, target) => {
      queryClient.setQueryData(
        recoveryDisclosureKey(target.apiBase, target.identityKey),
        ackData,
      );
      void queryClient.invalidateQueries({ queryKey: ['telemetry-status'] });
      onDecided?.();
    },
    onError: (error, target) => {
      if (
        error instanceof UsageTelemetryAcknowledgementForbiddenError &&
        target.tier &&
        target.tier !== 'full'
      ) {
        recordDisclosureDecision(target.apiBase, target.inventoryRevision);
        onDecided?.();
      }
      return queryClient.invalidateQueries({
        queryKey: recoveryDisclosureKey(target.apiBase, target.identityKey),
      });
    },
  });
  const [pendingFeedback, setPendingFeedback] = useState<{
    target: string;
    choose: (reason: TelemetryFeedbackReason) => void;
  }>();
  const [settingError, setSettingError] = useState<string | null>(null);
  const settingErrorRef = useRef<HTMLParagraphElement>(null);
  const [dntSelection, setDntSelection] = useState<{
    target: string;
    tier: TelemetryTier;
  }>();

  const config = (scoped ? recoveryConfig.data : protectedConfig.data) as
    | {
        telemetryEnabled?: boolean;
        telemetryTier?: { operator?: TelemetryTier };
      }
    | undefined;
  const tierAware =
    data?.publishers !== undefined || config?.telemetryTier !== undefined;
  const operator = data?.publishers?.operator;
  const savedChoice = config?.telemetryTier?.operator ?? operator?.userChoice;
  const choiceTarget = JSON.stringify(
    scoped ? [scope.apiBase, scope.identityKey] : [apiBase],
  );
  const dntChoice =
    dntSelection?.target === choiceTarget
      ? dntSelection.tier
      : (savedChoice ?? 'lite');
  const configEnabled = tierAware
    ? savedChoice !== undefined
      ? savedChoice === 'full'
      : undefined
    : config?.telemetryEnabled;
  const enabled = tierAware
    ? operator?.reason === 'DNT'
      ? false
      : (configEnabled ?? data?.telemetryEnabled ?? false)
    : (configEnabled ?? data?.telemetryEnabled ?? true);
  const busy = scoped
    ? recoveryConfigWrite.isPending || acknowledgeRecovery.isPending
    : updateProtected.isPending || acknowledgeProtected.isPending;
  // Persist every tier-aware decision before acknowledging: a receipt must never
  // activate a latent Full choice after the person declined it.
  const keepMustRecord =
    tierAware || (configEnabled === undefined && data?.enabledSource === 'env');

  const decide = (
    next: TelemetryTier,
    feedbackReason?: TelemetryFeedbackReason,
  ) => {
    if (busy || !data) return;
    setSettingError(null);
    if (scoped) {
      // The target is captured from this render — the latest committed
      // scope at intent time — and the guarded requests below verify it
      // at dispatch and decode. A rotation after the click fails the
      // write; it never retargets it.
      if (!scope) return;
      const target: RecoveryDecisionTarget = {
        apiBase: scope.apiBase,
        identityKey: scope.identityKey,
        requestScope: scope.requestScope,
      };
      if ((next === 'full') === enabled && !keepMustRecord) {
        // Nothing to write: the choice is the state the host is already
        // in, and something durable already says so.
        acknowledgeRecovery.mutate({
          ...target,
          inventoryRevision: data.inventoryRevision,
          tier: next,
        });
        return;
      }
      recoveryConfigWrite.mutate(
        { ...target, next, tierAware, feedbackReason },
        {
          onSuccess: (result) => {
            // A key the server declines comes back in `ignoredKeys` on a
            // 2xx, so a silent no-op would otherwise be acknowledged as a
            // saved choice — the setting still on, the receipt written,
            // and the reader told it was turned off.
            if (
              result.ignoredKeys?.some(
                (ignored) =>
                  ignored.key ===
                  (tierAware ? 'telemetryTier' : 'telemetryEnabled'),
              )
            ) {
              setSettingError(
                'The usage telemetry setting could not be saved.',
              );
              return;
            }
            queryClient.invalidateQueries({
              queryKey: recoveryConfigKey(target.apiBase, target.identityKey),
            });
            void queryClient.invalidateQueries({
              queryKey: ['telemetry-status'],
            });
            void queryClient.invalidateQueries({
              queryKey: ['telemetry-outbox'],
            });
            if (operator?.reason === 'DNT') {
              recordDisclosureDecision(target.apiBase, data.inventoryRevision);
              onDecided?.();
              return;
            }
            acknowledgeRecovery.mutate({
              ...target,
              inventoryRevision: data.inventoryRevision,
              tier: next,
            });
          },
          onError: (error) =>
            setSettingError(describeStationFailure(error).body),
        },
      );
      return;
    }
    if ((next === 'full') === enabled && !keepMustRecord) {
      // Nothing to write: the choice is the state the host is already in, and
      // something durable already says so.
      acknowledgeProtected.mutate({
        inventoryRevision: data.inventoryRevision,
        tier: next,
      });
      return;
    }
    updateProtected.mutate(
      tierAware
        ? {
            telemetryTier: { operator: next },
            ...(feedbackReason && feedbackReason !== 'skip'
              ? { telemetryFeedbackReason: feedbackReason }
              : {}),
          }
        : { telemetryEnabled: next === 'full' },
      {
        onSuccess: (result) => {
          // A key the server declines comes back in `ignoredKeys` on a 2xx,
          // so a silent no-op would otherwise be acknowledged as a saved
          // choice — the setting still on, the receipt written, and the
          // reader told it was turned off.
          if (
            result.ignoredKeys?.some(
              (ignored) =>
                ignored.key ===
                (tierAware ? 'telemetryTier' : 'telemetryEnabled'),
            )
          ) {
            setSettingError('The usage telemetry setting could not be saved.');
            return;
          }
          void queryClient.invalidateQueries({
            queryKey: ['telemetry-status'],
          });
          void queryClient.invalidateQueries({
            queryKey: ['telemetry-outbox'],
          });
          if (operator?.reason === 'DNT') {
            recordDisclosureDecision(apiBase, data.inventoryRevision);
            queryClient.invalidateQueries({
              queryKey: ['usage-telemetry-disclosure'],
            });
            onDecided?.();
            return;
          }
          acknowledgeProtected.mutate({
            inventoryRevision: data.inventoryRevision,
            tier: next,
          });
        },
        onError: (error) => setSettingError(describeStationFailure(error).body),
      },
    );
  };

  const requestDecision = (next: TelemetryTier) => {
    const previous =
      savedChoice ?? operator?.tier ?? (enabled ? 'full' : 'off');
    const rank = { off: 0, lite: 1, full: 2 };
    if (
      tierAware &&
      operator &&
      operator.reason !== 'DNT' &&
      rank[next] < rank[previous]
    ) {
      setPendingFeedback({
        target: choiceTarget,
        choose: (reason) => {
          setPendingFeedback(undefined);
          decide(next, reason);
        },
      });
    } else {
      setPendingFeedback(undefined);
      decide(next);
    }
  };

  const fallbackLabels = usageTelemetryDecisionLabels(enabled);
  const acknowledgeError = scoped
    ? acknowledgeRecovery.isError
    : acknowledgeProtected.isError;
  useEffect(() => {
    if (settingError || acknowledgeError) settingErrorRef.current?.focus();
  }, [settingError, acknowledgeError]);
  return {
    labels:
      operator?.reason === 'DNT'
        ? {
            keep: text`Save your choice: ${text(SHARING_LABELS[dntChoice])}`,
            change: text`Save your choice: ${text(SHARING_LABELS.full)}`,
          }
        : tierAware
          ? enabled
            ? {
                keep: text('Keep detailed usage telemetry on'),
                change: text('Turn off usage telemetry'),
              }
            : {
                keep:
                  savedChoice === 'off' || operator?.tier === 'off'
                    ? text('Keep usage telemetry off')
                    : text('Turn off usage telemetry'),
                change: text('Allow detailed usage telemetry'),
              }
          : {
              keep: text(fallbackLabels.keep),
              change: text(fallbackLabels.change),
            },
    busy,
    keep: () =>
      requestDecision(
        operator?.reason === 'DNT' ? dntChoice : enabled ? 'full' : 'off',
      ),
    change: () => requestDecision(enabled ? 'off' : 'full'),
    feedback:
      pendingFeedback?.target === choiceTarget && operator?.reason !== 'DNT' ? (
        <TelemetryFeedbackPrompt
          publisher="Operator"
          onChoose={pendingFeedback.choose}
        />
      ) : undefined,
    dntChoice:
      operator?.reason === 'DNT'
        ? {
            value: dntChoice,
            onChange: (tier) => setDntSelection({ target: choiceTarget, tier }),
          }
        : undefined,
    notice: settingError ? (
      <p
        className="usage-telemetry-disclosure__error"
        role="alert"
        tabIndex={-1}
        ref={settingErrorRef}
      >
        {settingError}
      </p>
    ) : (
      <>
        {acknowledgeErrorNotice(
          acknowledgeError,
          scoped ? acknowledgeRecovery.error : acknowledgeProtected.error,
          settingErrorRef,
        )}
      </>
    ),
    retry: acknowledgeError,
  };
}

function DisclosureDntChoices({
  decision,
}: {
  decision: UsageTelemetryDecision;
}) {
  const text = useUiMessages();
  const name = useId();
  const choice = decision.dntChoice;
  if (!choice) return null;
  return (
    <fieldset
      className="usage-telemetry-disclosure__choices"
      disabled={decision.busy}
    >
      <legend>Your choice</legend>
      {(['off', 'lite', 'full'] as const).map((tier) => (
        <label key={tier}>
          <input
            type="radio"
            name={name}
            checked={choice.value === tier}
            onChange={() => choice.onChange(tier)}
          />
          {text(SHARING_LABELS[tier])}
        </label>
      ))}
    </fieldset>
  );
}

/** Save the selected DNT tier, or offer the normal Full/Off decisions. */
function DisclosureDecisionActions({
  decision,
  keepRef,
}: {
  decision: UsageTelemetryDecision;
  keepRef?: Ref<HTMLButtonElement>;
}) {
  if (decision.feedback) return null;
  return (
    <>
      {!decision.dntChoice && (
        <Button
          variant="secondary"
          aria-busy={decision.busy}
          onClick={decision.change}
        >
          {decision.labels.change}
        </Button>
      )}
      <Button
        ref={keepRef}
        variant="primary"
        aria-busy={decision.busy}
        onClick={decision.keep}
      >
        {decision.retry ? 'Retry' : decision.labels.keep}
      </Button>
    </>
  );
}

/**
 * The disclosure as the FIRST STEP of the guided first run, rather than as a
 * modal of its own over the top of it (UX audit follow-up to RT-02/SHELL-12).
 *
 * On a brand-new home both surfaces used to fire at once: the standalone
 * dialog is mounted by `OnboardingGate` after its children, so it landed at
 * `--layer-dialog` ON TOP of the first-run chapter — two modals on the first
 * screen a person ever sees, the second one unreadable underneath. The
 * disclosure belongs to onboarding, so on a `pending` home it is shown here,
 * and `OnboardingGate` does not mount the standalone modal at all.
 *
 * #1582 A3 — WHAT CHANGED AND WHY. The step used to open with the whole
 * generated schema (every event, every property, every domain) and two
 * buttons that named neither choice: "I understand" and "Not now". The
 * screen a person meets first is now a single derived sentence plus a
 * collapsed "See exactly what is sent" holding that same inventory, and the
 * buttons name the decision they make. Both are `DisclosureSummary` and
 * `useUsageTelemetryDecision`, shared with the standalone surface since #1600
 * — the summary, the write path and the receipt are derived in one place and
 * this step chooses only its chrome.
 *
 * Chrome (scrim, focus trap, header, step count) belongs to
 * `FirstRunHomeChapter`'s dialog; this owns the summary, the inventory and
 * its two actions and nothing else. The exit that decides NOTHING is the
 * dialog's own close control, which still snoozes the disclosure and defers
 * the run (#765 B1) — see `FirstRunHomeChapter`'s `defer`. That is the one
 * thing the standalone surface does differently: it carries its own "Not now".
 */
export function UsageTelemetryDisclosureStep({
  onAdvance,
  initialChoiceRef,
}: {
  /** The decision landed — the run moves to its next step. */
  onAdvance: () => void;
  initialChoiceRef?: RefObject<HTMLInputElement | null>;
}) {
  const { data, settled, dismissalRevision } =
    useUsageTelemetryDisclosureState();
  const decision = useUsageTelemetryDecision(data, onAdvance);

  if (!settled || !data?.events) {
    return (
      <div data-testid="first-run-disclosure">
        <SkeletonBlock count={1} label="Loading what Station sends" />
      </div>
    );
  }

  if (data.publishers)
    return (
      <UsageSharingPrompt
        initialChoiceRef={initialChoiceRef}
        data={data}
        onClose={() => {
          dismissUsageTelemetryDisclosure(dismissalRevision);
          onAdvance();
        }}
        onDecided={(apiBase, dnt) => {
          if (dnt) recordDisclosureDecision(apiBase, data.inventoryRevision);
          else dismissUsageTelemetryDisclosure(dismissalRevision);
          onAdvance();
        }}
      />
    );

  return (
    <div className="first-run-disclosure" data-testid="first-run-disclosure">
      <DisclosureSummary data={data} chrome={FIRST_RUN_CHROME} />
      {/* The action row's class is literal at the site rather than routed
          through the chrome bundle above: `responsive-surface-ratchet.mjs`
          discovers action surfaces by scanning source for exactly this
          attribute, and an indirection it cannot read drops this file out of
          the inventory it is listed in. */}
      <DisclosureDntChoices decision={decision} />
      {decision.notice}
      {decision.feedback}
      <ResponsiveSurfaceActions className="first-run-chapter__actions">
        <DisclosureDecisionActions decision={decision} />
      </ResponsiveSurfaceActions>
    </div>
  );
}

/**
 * The disclosure OUTSIDE the guided first run: as a dialog on a home that has
 * no pending run (an upgraded one, a deferred one), and as a section in
 * Settings.
 *
 * Uses the server inventory directly; no second event/property list may drift.
 *
 * #1600 — WHAT CHANGED AND WHY. This surface used to open with the whole
 * generated schema and offer "I understand" / "Not now", while the first-run
 * step (#1582 A3) led with a derived sentence and named the two decisions. Two
 * things followed: the population that meets THIS surface — every home that
 * upgraded into the disclosure, plus Settings — was never offered the
 * turn-it-off decision at all, and the same disclosure had two presentations of
 * its own copy. It now renders the shared `DisclosureSummary` and the shared
 * `useUsageTelemetryDecision`, so there is one summary, one write path and one
 * receipt behind both.
 *
 * ITS OWN DISMISSAL IS UNCHANGED. "Not now", ✕, Escape and a backdrop click
 * still reach the persisted snooze, which is what the first-run step does NOT
 * have (there, the exit that decides nothing is the chapter dialog's close).
 */
export function UsageTelemetryDisclosure({
  firstRun = false,
}: {
  firstRun?: boolean;
}) {
  const keepRef = useRef<HTMLButtonElement>(null);
  const { data, isError, settled, outstanding, dismissalRevision } =
    useUsageTelemetryDisclosureState();
  const decision = useUsageTelemetryDecision(data);
  if (!settled || !data?.events || (!firstRun && isError)) return null;
  if (firstRun && !outstanding) return null;
  if (data.publishers)
    return firstRun ? (
      <UsageSharingPrompt
        dialog
        data={data}
        onClose={() => dismissUsageTelemetryDisclosure(dismissalRevision)}
        onDecided={(apiBase, dnt) => {
          if (dnt) recordDisclosureDecision(apiBase, data.inventoryRevision);
          else dismissUsageTelemetryDisclosure(dismissalRevision);
        }}
      />
    ) : null;

  // First run is a dialog, not a floating panel. The inventory is generated
  // server-side and grows with the event list, so the surface has to cap at
  // the viewport and scroll its own body — the launcher card it used to borrow
  // had no bound at all and ran off the top and bottom of the screen with the
  // single action stranded below the fold.
  const dismiss = () => dismissUsageTelemetryDisclosure(data.inventoryRevision);
  if (firstRun) {
    return (
      <Dialog
        // Escape, a backdrop click, and the "Not now" button below all reach
        // the same persisted dismissal. This dialog covers the whole app,
        // including the connection-recovery UI, and its acknowledgement can
        // fail persistently — so it must not be the only way out. The receipt
        // is still what stops it coming back for good; the dismissal only
        // snoozes it.
        onClose={dismiss}
        closeLabel="Close usage telemetry disclosure"
        // Focus the primary action rather than the panel: the panel is what
        // the surface focuses by default, and a focus ring around the whole
        // dialog reads as a selection, not as "press this".
        initialFocusRef={keepRef}
        initialFocusPolicy="always"
        title="What Station sends"
        size="lg"
        panelClassName="usage-telemetry-disclosure"
        historyMode="none"
        footer={
          <>
            <Button variant="secondary" onClick={dismiss}>
              Not now
            </Button>
            <DisclosureDecisionActions decision={decision} keepRef={keepRef} />
          </>
        }
      >
        <div data-testid="usage-telemetry-disclosure-modal">
          <DisclosureSummary data={data} chrome={STANDALONE_CHROME} />
          <DisclosureDntChoices decision={decision} />
          {decision.notice}
          {decision.feedback}
        </div>
      </Dialog>
    );
  }

  return (
    <section
      aria-label="Usage telemetry disclosure"
      className="usage-telemetry-disclosure"
    >
      <div className="usage-telemetry-disclosure__eyebrow">Usage telemetry</div>
      <h2>What Station sends</h2>
      <DisclosureSummary data={data} chrome={STANDALONE_CHROME} />
      {data.acknowledged ? (
        <p>You acknowledged this inventory.</p>
      ) : (
        <>
          <DisclosureDntChoices decision={decision} />
          {decision.notice}
          {decision.feedback}
          <ResponsiveSurfaceActions className="usage-telemetry-disclosure__actions">
            <DisclosureDecisionActions decision={decision} />
          </ResponsiveSurfaceActions>
        </>
      )}
    </section>
  );
}
