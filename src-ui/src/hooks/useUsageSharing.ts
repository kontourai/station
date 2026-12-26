import type {
  TelemetryChoiceCapabilities,
  TelemetryPublisherId,
  TelemetryPublisherStatus,
} from '@kontourai/station-contracts/product-telemetry';
import { telemetrySendingForbidden } from '@kontourai/station-contracts/product-telemetry';
import { authenticatedFetch } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import {
  kontourReceivesOnlyLite,
  type SharingDisclosure,
  type TelemetryChoiceAuthority,
} from '../components/UsageSharingChoices';
import { useApiBase } from '../contexts/ApiBaseContext';
import { type TelemetryStatus, useTelemetryStatus } from './useTelemetryStatus';

type Disclosure = SharingDisclosure & {
  acknowledged: boolean;
  inventoryRevision: string;
  endpointConfigured?: boolean;
  /** Where Detailed goes; Kontour's own answer names it. */
  destination?: string;
  authorDisclosure?: SharingDisclosure & {
    destination: string;
    inventoryRevision: string;
  };
  publishers?: Partial<Record<TelemetryPublisherId, TelemetryPublisherStatus>>;
  /** What THIS caller may do with the choice, as the server will decide it. */
  capabilities?: TelemetryChoiceCapabilities;
};

/** Kontour, and the receiver a team set up for itself. */
export type UsageReceiver = 'kontour' | 'operator';

/**
 * The route is mounted before the service behind it exists, so a first paint
 * legitimately meets a 503. That is "not yet", and is asked again.
 */
class UsageSharingNotReadyError extends Error {}
const NOT_READY_RETRY_LIMIT = 20;
const NOT_READY_RETRY_DELAY_MS = 500;

async function responseData(response: Response): Promise<Disclosure> {
  if (response.status === 503) throw new UsageSharingNotReadyError();
  if (!response.ok) throw new Error("Couldn't load what Station can send.");
  return (await response.json()).data;
}

export interface UsageSharingState {
  data: Disclosure | undefined;
  /** The main read failed. A failed Kontour author read says nothing here. */
  readError: boolean;
  /** The reads have answered, with a result or with a failure. */
  settled: boolean;
  /**
   * The receivers this caller is to be asked about: they have an address,
   * nobody has said yes or no for them, and nobody has closed the question.
   * Empty under Do Not Track or a managed policy (nothing can be sent), and
   * for a caller that could not answer.
   */
  question: readonly UsageReceiver[];
  /** An earlier yes was taken back because its words changed. */
  askedAgain: boolean;
  /** Names the question, so closing it closes exactly this one. */
  questionId: string;
}

function openQuestion(
  status: TelemetryStatus | undefined,
  capabilities: TelemetryChoiceCapabilities | undefined,
): UsageReceiver[] {
  if (!status || (capabilities && !(capabilities.lower && capabilities.raise)))
    return [];
  return (['kontour', 'operator'] as const).filter((id) => {
    const state = status.publishers[id];
    return (
      state !== undefined &&
      state.endpointConfigured === true &&
      !telemetrySendingForbidden(state) &&
      state.tier !== 'off' &&
      state.userChoice === undefined &&
      state.confirmationTier === undefined &&
      status.liteNotices?.[id]?.inventoryRevision !==
        status.liteInventoryRevision
    );
  });
}

/** What Station may send, what was chosen, and whether that is still to ask. */
export function useUsageSharing(): UsageSharingState {
  const { apiBase } = useApiBase();
  const read = (query = '') => ({
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      authenticatedFetch(`${apiBase}/api/usage-telemetry/disclosure${query}`, {
        signal,
      }).then(responseData),
    retry: (failures: number, error: Error) =>
      error instanceof UsageSharingNotReadyError
        ? failures < NOT_READY_RETRY_LIMIT
        : failures < 1,
    retryDelay: (failures: number, error: Error) =>
      error instanceof UsageSharingNotReadyError
        ? NOT_READY_RETRY_DELAY_MS
        : Math.min(1000 * 2 ** failures, 30_000),
  });
  const query = useQuery({
    queryKey: ['usage-telemetry-disclosure', apiBase],
    ...read(),
  });
  const status = useTelemetryStatus(query.data?.publishers !== undefined);
  const authorCanReceiveFull =
    !!status.data?.authorEndpoint &&
    !kontourReceivesOnlyLite(status.data.publishers.kontour);
  const author = useQuery({
    queryKey: [
      'usage-telemetry-disclosure',
      apiBase,
      'kontour',
      status.data?.authorEndpoint,
    ],
    enabled: authorCanReceiveFull,
    ...read('?publisher=kontour'),
  });
  const question = openQuestion(status.data, query.data?.capabilities);
  return {
    data: query.data && {
      ...query.data,
      ...(authorCanReceiveFull && author.data
        ? {
            authorDisclosure: author.data as NonNullable<
              Disclosure['authorDisclosure']
            >,
          }
        : {}),
    },
    readError: query.isError,
    settled:
      !query.isLoading &&
      (!query.data?.publishers || !status.isLoading) &&
      (!authorCanReceiveFull || !author.isLoading),
    question,
    askedAgain: status.data?.askedAgain === true,
    questionId: `${status.data?.liteInventoryRevision ?? ''}:${question.join('+')}`,
  };
}

/**
 * What Settings may offer this caller. Nothing until the read has settled; an
 * answer from an earlier successful read still holds while a refetch fails.
 */
export function usageSharingChoiceAuthority(
  state: Pick<UsageSharingState, 'settled' | 'readError' | 'data'>,
): TelemetryChoiceAuthority {
  if (!state.settled) return 'loading';
  if (state.readError && !state.data) return 'error';
  return state.data?.capabilities;
}
