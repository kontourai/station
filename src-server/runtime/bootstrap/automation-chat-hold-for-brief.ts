/**
 * #5869: the late binding between the dispatcher's Task brief and the held
 * automation chat. The runtime composes the dispatcher before the routes,
 * and the routes compose the hold, so they fill this in. Until they do, and
 * if the bound read throws, every other Session's last turn is withheld from
 * a dispatched Session's brief: an absent binding never gives a held chat's
 * content away.
 */
export interface AutomationChatHoldForBrief {
  current?: (targetSessionId: string, viewerSessionId: string) => boolean;
}

/** Whether the brief withholds `target`'s last turn from `viewer`. */
export function briefWithholds(
  binding: AutomationChatHoldForBrief,
  targetSessionId: string,
  viewerSessionId: string,
): boolean {
  const current = binding.current;
  if (!current) return true;
  try {
    return current(targetSessionId, viewerSessionId);
  } catch {
    return true;
  }
}
