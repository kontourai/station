import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { SessionInventoryLaunch } from './SessionInventoryEntryPoint';

type Registration = {
  authorityKey: string;
  chatStoreId: string;
  executionId: string;
};
const registrations = new Map<string, Registration>();
const occurrences = new Map<string, SessionInventoryLaunch>();
const listeners = new Map<string, Set<() => void>>();
const notify = (hostId: string) =>
  listeners.get(hostId)?.forEach((listener) => listener());

export function openSessionInventoryOccurrence(launch: SessionInventoryLaunch) {
  const matches = launch.hostId
    ? [[launch.hostId, registrations.get(launch.hostId)] as const]
    : [...registrations.entries()].filter(
        ([, entry]) =>
          entry.authorityKey === launch.authorityKey &&
          entry.chatStoreId === launch.activeSessionId,
      );
  if (matches.length !== 1) return false;
  const [hostId, registration] = matches[0]!;
  if (
    !registration ||
    registration.authorityKey !== launch.authorityKey ||
    registration.chatStoreId !== launch.activeSessionId ||
    (!launch.requestedScope &&
      registration.executionId !== launch.executionSessionId)
  )
    return false;
  occurrences.set(hostId, { ...launch, hostId });
  notify(hostId);
  return true;
}
export function registerSessionInventoryHost(
  hostId: string,
  registration: Registration | null,
) {
  if (!registration) return () => {};
  registrations.set(hostId, registration);
  // Notify on the REGISTER path too, not only on teardown: since #1536 F the
  // control lives in a different component from the host, and it has to know
  // when this host became pressable. Existing subscribers snapshot
  // `occurrences`, which this does not touch, so they see no change.
  notify(hostId);
  return () => {
    if (registrations.get(hostId) !== registration) return;
    registrations.delete(hostId);
    occurrences.delete(hostId);
    notify(hostId);
  };
}
/** Refresh the live execution without replacing an already captured inspection. */
function refreshSessionInventoryHostExecution(
  hostId: string,
  executionId: string,
) {
  const registration = registrations.get(hostId);
  if (registration) registration.executionId = executionId;
}

/** Keep registration with the pane, independently of lazy panel rendering. */
export function useSessionInventoryHostRegistration(
  hostId: string,
  authorityKey: string | undefined,
  chatStoreId: string | undefined,
  executionId: string | undefined,
) {
  const latestExecution = useRef(executionId);
  latestExecution.current = executionId;
  const available = Boolean(authorityKey && chatStoreId && executionId);
  useEffect(
    () =>
      registerSessionInventoryHost(
        hostId,
        available
          ? {
              authorityKey: authorityKey!,
              chatStoreId: chatStoreId!,
              executionId: latestExecution.current!,
            }
          : null,
      ),
    [hostId, authorityKey, chatStoreId, available],
  );
  useEffect(() => {
    if (executionId) refreshSessionInventoryHostExecution(hostId, executionId);
  }, [hostId, executionId]);
}

export function closeSessionInventoryOccurrence(hostId?: string) {
  if (!hostId) {
    for (const id of occurrences.keys()) closeSessionInventoryOccurrence(id);
    return;
  }
  occurrences.delete(hostId);
  notify(hostId);
}
/**
 * Open the host's inventory, or leave it — the one implementation of the
 * inventory control's own verb, so a caller does not have to hold the
 * authority scope to press it.
 *
 * It reads the `authorityKey`/session identity from the REGISTRATION the host
 * wrote rather than from the caller: since #1536 F the control is a row of the
 * dock header's More menu, which is not the component that mounts the host and
 * has no authority scope of its own to capture. A caller with no registration
 * (the host has not mounted, or its scope is incomplete) gets `false`.
 *
 * `focusFullBasis` is `SessionInventoryHost`'s handle, stamped on the trigger
 * element: while a full-height fallback host is up, a second activation focuses
 * it instead of closing the occurrence out from under the user.
 */
export function toggleSessionInventoryOccurrence(input: {
  full?: boolean;
  hostId: string;
  projectId?: string;
  executionRead: string;
  trigger: HTMLElement;
}): boolean {
  const registration = registrations.get(input.hostId);
  if (!registration) return false;
  const current = occurrences.get(input.hostId);
  if (current) {
    if (input.full && !current.full) {
      occurrences.set(input.hostId, {
        ...current,
        full: true,
        trigger: input.trigger,
      });
      notify(input.hostId);
      return true;
    }
    const focusFullBasis = (
      input.trigger as HTMLElement & { focusFullBasis?: () => boolean }
    ).focusFullBasis;
    if (focusFullBasis?.()) return true;
    closeSessionInventoryOccurrence(input.hostId);
    return true;
  }
  return openSessionInventoryOccurrence({
    full: input.full,
    hostId: input.hostId,
    authorityKey: registration.authorityKey,
    activeSessionId: registration.chatStoreId,
    executionSessionId: registration.executionId,
    projectId: input.projectId,
    executionRead: input.executionRead,
    trigger: input.trigger,
  });
}

export function readSessionInventoryHostRegistration(hostId: string) {
  return registrations.get(hostId);
}
function subscribeSessionInventoryOccurrence(
  hostId: string,
  listener: () => void,
) {
  const group = listeners.get(hostId) ?? new Set<() => void>();
  group.add(listener);
  listeners.set(hostId, group);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(hostId);
  };
}
// Stable per host: an inline subscribe function makes React unsubscribe and
// subscribe again on every render.
function useOccurrenceSubscription(hostId: string) {
  return useCallback(
    (listener: () => void) =>
      subscribeSessionInventoryOccurrence(hostId, listener),
    [hostId],
  );
}

export function useSessionInventoryOccurrence(hostId: string) {
  return useSyncExternalStore(
    useOccurrenceSubscription(hostId),
    () => occurrences.get(hostId) ?? null,
    () => null,
  );
}

/**
 * Whether this host is pressable yet.
 *
 * `toggleSessionInventoryOccurrence` refuses without a registration, and since
 * #1536 F the control is a menu row in a component that does NOT mount the host
 * — the host arrives with a lazily loaded chunk, and can fail to arrive at all.
 * A row that silently does nothing until then is the shape this exists to
 * prevent: it is derived from the registration itself, never from a timer or an
 * optimistic assumption that the chunk resolved.
 */
export function useSessionInventoryHostRegistered(hostId: string) {
  return useSyncExternalStore(
    useOccurrenceSubscription(hostId),
    () => registrations.has(hostId),
    () => false,
  );
}
