import {
  type ClientRequestOptions,
  continueExecutionMessage,
  getConversationHandoffStatus,
  getTurnDelivery,
  handoffExecutionMessage,
  inspectAttentionRequest,
  interruptTurn,
  respondToRequest,
  StationRequestAuthorityError,
  sendExecutionMessageWithInventory,
  steerTurn,
  withdrawUnreservedConversationHandoff,
} from '@kontourai/station-sdk/client';
import type {
  ConversationCapabilities,
  ConversationTransport,
  StationConnection,
} from '../../connections/station-connection';
import { toastStore } from '../../contexts/ToastContext';
import type { ConversationConnection } from './ConversationConnectionContext';

const SLOW_ACKNOWLEDGEMENT_MS = 15_000;
const slowActionsByStation = new Map<
  string,
  { count: number; toast?: string }
>();

async function trackAcknowledgement<T>(
  connection: StationConnection,
  request: Promise<T>,
): Promise<T> {
  const key = connection.runtimeKey;
  let pending: { count: number; toast?: string } | undefined;
  const updateToast = (actions: { count: number; toast?: string }) => {
    if (actions.count === 0 || !connection.isCurrent()) {
      if (actions.toast) toastStore.dismiss(actions.toast);
      return;
    }
    actions.toast = toastStore.upsert({
      dedupeKey: `conversation:slow-actions:${key}`,
      message:
        actions.count === 1
          ? `Still waiting for ${connection.stationName} to acknowledge an action.`
          : `Still waiting for ${connection.stationName} to acknowledge ${actions.count} actions.`,
      tone: 'warning',
      duration: 0,
    });
  };
  const timer = setTimeout(() => {
    if (!connection.isCurrent()) return;
    pending = slowActionsByStation.get(key) ?? { count: 0 };
    slowActionsByStation.set(key, pending);
    pending.count += 1;
    updateToast(pending);
  }, SLOW_ACKNOWLEDGEMENT_MS);
  try {
    return await request;
  } finally {
    clearTimeout(timer);
    if (pending) {
      pending.count -= 1;
      if (pending.count === 0) slowActionsByStation.delete(key);
      updateToast(pending);
    }
  }
}

/** The explicit host adapter also supports readers mounted outside the dock. */
export function createRecordConversationTransport(
  target: ConversationConnection,
) {
  if (target.station) return createConversationTransport(target.station);
  const options = () => {
    if (target.requestScope?.isCurrent?.() === false)
      throw new StationRequestAuthorityError();
    return { requestScope: target.requestScope };
  };
  return {
    continue: (
      id: string,
      input: Parameters<typeof continueExecutionMessage>[2],
    ) => continueExecutionMessage(target.apiBase, id, input, options()),
    stop: (input: Parameters<typeof interruptTurn>[1]) =>
      interruptTurn(target.apiBase, input, options()),
    recheckDelivery: (id: string, key: string) =>
      getTurnDelivery(target.apiBase, id, key, options()),
  };
}

/** Bind route, credentials and currency once; no caller can retarget an action. */
export function createConversationTransport(
  connection: StationConnection,
): ConversationTransport {
  const optionsFor = (
    capability: keyof ConversationCapabilities,
    signal?: AbortSignal,
  ) => {
    if (
      !connection.isCurrent() ||
      connection.capabilities[capability].state !== 'allowed'
    )
      throw new StationRequestAuthorityError();
    return { signal, requestScope: connection.requestScope };
  };
  const base = connection.targetApiBase;
  return {
    continue: (conversationId, input, options) =>
      trackAcknowledgement(
        connection,
        continueExecutionMessage(
          base,
          conversationId,
          input,
          optionsFor('send', options?.signal),
        ),
      ),
    send: (input, inventory, options) =>
      trackAcknowledgement(
        connection,
        sendExecutionMessageWithInventory(
          base,
          input,
          inventory,
          optionsFor('send', options?.signal),
        ),
      ),
    stop: (input, options) =>
      trackAcknowledgement(
        connection,
        interruptTurn(base, input, optionsFor('stop', options?.signal)),
      ),
    answer: (input, options) =>
      trackAcknowledgement(
        connection,
        respondToRequest(
          base,
          input,
          optionsFor('approvalAnswer', options?.signal),
        ),
      ),
    inspectApproval: (input, options) =>
      inspectAttentionRequest(
        base,
        input,
        optionsFor('approvalInspect', options?.signal),
      ),
    steer: (input, options) =>
      trackAcknowledgement(
        connection,
        steerTurn(base, input, optionsFor('steer', options?.signal)),
      ),
    recheckDelivery: (conversationId, key, options) =>
      getTurnDelivery(
        base,
        conversationId,
        key,
        optionsFor('deliveryLookup', options?.signal),
      ),
  };
}

/** The local handoff route is addressed by its original Station authority. */
export function createStagedHandoffTransport(
  apiBase: string,
  requestScope: NonNullable<ClientRequestOptions['requestScope']>,
  isCurrent: () => boolean,
) {
  const options = () => {
    if (!isCurrent() || requestScope.apiBase !== apiBase)
      throw new StationRequestAuthorityError();
    return { requestScope };
  };
  return {
    send: (
      conversationId: string,
      input: Parameters<typeof handoffExecutionMessage>[2],
    ) => handoffExecutionMessage(apiBase, conversationId, input, options()),
    withdraw: (conversationId: string, idempotencyKey: string) =>
      withdrawUnreservedConversationHandoff(
        apiBase,
        conversationId,
        idempotencyKey,
        options(),
      ),
    read: (conversationId: string, idempotencyKey: string) =>
      getConversationHandoffStatus(
        apiBase,
        conversationId,
        idempotencyKey,
        options(),
      ),
  };
}
