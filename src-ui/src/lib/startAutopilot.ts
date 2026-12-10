import type { AutopilotGrant } from '@kontourai/station-contracts/autopilot';
import { authenticatedFetch, getJson } from '@kontourai/station-sdk/client';

export const AUTOPILOT_GRANTS_PATH = '/config/autopilot-grants';

type RequestOptions = Pick<
  NonNullable<Parameters<typeof getJson>[1]>,
  'requestScope' | 'signal'
>;

export async function createConversationAutopilot(
  apiBase: string,
  rootConversationId: string,
  seconds: number,
  options: RequestOptions,
) {
  const response = await authenticatedFetch(
    `${apiBase}${AUTOPILOT_GRANTS_PATH}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: { kind: 'conversation-tree', rootConversationId },
        expiry: { kind: 'duration', seconds },
      }),
      ...options,
    },
  );
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new Error(
      failure?.error ?? 'Unable to turn on Autopilot for this chat.',
    );
  }
}

export async function armStartAutopilot(
  apiBase: string,
  rootConversationId: string,
  seconds: number,
  options: RequestOptions,
) {
  // If a grant write reached Station but its response was lost, reuse it
  // without extending the duration on the next attempt.
  const response = await getJson(`${apiBase}${AUTOPILOT_GRANTS_PATH}`, options);
  if (!response.ok) throw new Error('Unable to check Autopilot for this chat.');
  const { data, managedBlocked } = (await response.json()) as {
    data: AutopilotGrant[];
    managedBlocked?: boolean;
  };
  if (managedBlocked)
    throw new Error('Autopilot is limited by managed policy.');
  if (
    data.some(
      ({ scope, expiry }) =>
        scope.kind === 'conversation-tree' &&
        scope.rootConversationId === rootConversationId &&
        expiry.kind === 'duration' &&
        expiry.seconds === seconds,
    )
  )
    return;
  await createConversationAutopilot(
    apiBase,
    rootConversationId,
    seconds,
    options,
  );
}
