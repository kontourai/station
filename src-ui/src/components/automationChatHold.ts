import { AUTOMATION_CHAT_HELD_REASON } from '@kontourai/station-contracts/automation';
import { resolveApiBase } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  readSessionAutomationHold,
} from '@kontourai/station-sdk/client';

export async function readAutomationChatHeldReason(
  sessionId: string,
  apiBase: string | undefined,
  requestScope: ApiRequestScope | undefined,
  signal: AbortSignal,
): Promise<string | null> {
  const { held } = await readSessionAutomationHold(
    await resolveApiBase(apiBase),
    sessionId,
    {
      ...(requestScope ? { requestScope } : {}),
      signal,
    },
  );
  return held ? AUTOMATION_CHAT_HELD_REASON : null;
}
