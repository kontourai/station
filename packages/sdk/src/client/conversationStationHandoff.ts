import {
  type PeerConversationHandoffReceiptV1,
  type PeerConversationHandoffRequestV1,
  type PeerHandoffCheckpointV1,
  parsePeerConversationHandoffReceipt,
} from '@kontourai/station-contracts/peer-chat';
import { hasCapability } from './capability.js';
import {
  chatRefusal,
  providerTurnIdentityUnavailable,
  readExecutionBody,
} from './execution-response';
import { type ClientRequestOptions, mutateJson } from './http';
import { fetchPublicStationCapabilities } from './publicStationCapabilities.js';

/**
 * Whether this Station can continue a conversation on a paired Station
 * (`conversationStationHandoff`). `false` also covers a handshake that could
 * not be read: a client then offers only this Station's Agents. The paired
 * Station's own support is checked by this Station when it sends.
 */
export async function readConversationStationHandoffCapability(
  apiBase: string,
  feature: 'history' | 'checkpoint' = 'history',
): Promise<boolean> {
  const handshake = await fetchPublicStationCapabilities(apiBase);
  return handshake
    ? hasCapability(handshake, 'conversationStationHandoff') &&
        (feature === 'history' ||
          hasCapability(handshake, 'conversationStationCheckpoint'))
    : false;
}

/**
 * Inspect the latest completed turn's patch on the source Station.
 * The receiver is not contacted until the caller submits the reviewed digest.
 */
export async function reviewConversationStationCheckpoint(
  apiBase: string,
  environmentId: string,
  input: Omit<PeerConversationHandoffRequestV1, 'checkpointDigest'>,
  opts?: ClientRequestOptions,
): Promise<PeerHandoffCheckpointV1> {
  const { idempotencyKey, ...target } = input;
  const response = await mutateJson(
    `${apiBase}/api/environments/peers/${encodeURIComponent(environmentId)}/conversation-handoffs`,
    'POST',
    { ...opts, readOnly: true, redirect: 'error' },
    { ...target, reviewKey: idempotencyKey },
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: Partial<PeerHandoffCheckpointV1>;
  };
  const data = result?.data;
  if (
    !response.ok ||
    result?.success !== true ||
    typeof data?.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(data.digest) ||
    typeof data.patch !== 'string' ||
    !data.patch ||
    data.patch.length > 12 * 1024
  )
    throw chatRefusal(response, result, 'No shareable patch for this turn.', {
      apiBase,
      opts,
    });
  return { digest: data.digest, patch: data.patch };
}

/**
 * Continue a conversation on a paired Station. Its own Station sends the
 * conversation's bounded text history there, and the paired Station saves it
 * as a new conversation for the same Agent. No turn is sent: the caller sends
 * the first one through that Station's connection to the returned
 * conversation. A same-key retry returns the same conversation.
 */
export async function handoffConversationToStation(
  apiBase: string,
  environmentId: string,
  input: PeerConversationHandoffRequestV1,
  opts?: ClientRequestOptions,
): Promise<PeerConversationHandoffReceiptV1> {
  const response = await mutateJson(
    `${apiBase}/api/environments/peers/${encodeURIComponent(environmentId)}/conversation-handoffs`,
    'POST',
    opts,
    input,
  );
  const result = (await readExecutionBody(response)) as {
    success?: boolean;
    data?: unknown;
  };
  if (!response.ok || result?.success !== true)
    throw chatRefusal(
      response,
      result,
      'The paired Station did not take this chat.',
      { apiBase, opts },
    );
  const receipt = parsePeerConversationHandoffReceipt(result.data, {
    environmentId,
  });
  // A success this client cannot read may still have created the chat there.
  if (!receipt || receipt.checkpointDigest !== input.checkpointDigest)
    throw providerTurnIdentityUnavailable(
      "The paired Station didn't confirm the handoff. Retrying won't create a second chat.",
    );
  return receipt;
}
