import type {
  AttentionItem,
  AttentionProjection,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { LIVE_NOTIFICATION_STATUSES } from '@kontourai/station-sdk';
import type { QueryClient } from '@tanstack/react-query';
import {
  attentionRequestIdentity,
  type InboxRequestIdentity,
  type InboxTerminalEvidence,
  notificationRequestIdentity,
} from './inbox-request-identity';

export interface InboxRequestEvidence extends InboxTerminalEvidence {
  mirrors: ReadonlyMap<string, InboxRequestIdentity>;
  seen: ReadonlySet<string>;
}

const empty: InboxRequestEvidence = {
  mirrors: new Map(),
  seen: new Set(),
  settled: new Set(),
  links: new Set(),
};

export const emptyInboxEvidence = () => empty;
export const subscribeToEmptyInbox = () => () => {};

function createEvidence(
  client: QueryClient,
  apiBase: string,
  authorityKey: string,
) {
  const attentionKey = ['attention', apiBase, authorityKey];
  const notificationKey = [
    'notifications',
    apiBase,
    authorityKey,
    { inbox: true },
  ];
  let snapshot = empty;
  let projection: AttentionProjection | undefined;
  let notices: readonly Notification[] | undefined;
  const settled = new Set<string>();
  const links = new Set<string>();
  const decisions = new Map<
    string,
    {
      identity: InboxRequestIdentity;
      revision: string | undefined;
    }
  >();
  const listeners = new Set<() => void>();
  let detach: (() => void) | undefined;

  function publish(next: InboxRequestEvidence) {
    if (
      snapshot.seen.size === next.seen.size &&
      snapshot.mirrors.size === next.mirrors.size &&
      [...next.mirrors].every(
        ([id, identity]) => snapshot.mirrors.get(id)?.key === identity.key,
      ) &&
      snapshot.settled.size === next.settled.size &&
      [...next.settled].every((key) => snapshot.settled.has(key)) &&
      snapshot.links.size === next.links.size &&
      [...next.links].every((link) => snapshot.links.has(link))
    )
      return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function update(mirrors = snapshot.mirrors, seen = snapshot.seen) {
    const terminalKeys = new Set(settled);
    const terminalLinks = new Set(links);
    for (const [key, { identity, revision }] of decisions) {
      const item = projection?.items.find(
        (candidate) => attentionRequestIdentity(candidate)?.key === key,
      );
      const matchingNotice = notices?.find(
        (candidate) =>
          notificationRequestIdentity(candidate, mirrors)?.key === key,
      );
      if (
        settled.has(key) ||
        (item && revision && item.updatedAt > revision) ||
        (projection &&
          !projection.unavailableSources?.length &&
          notices &&
          !item &&
          !matchingNotice)
      ) {
        decisions.delete(key);
        continue;
      }
      terminalKeys.add(key);
      if (identity.link) terminalLinks.add(identity.link);
    }
    publish({ mirrors, seen, settled: terminalKeys, links: terminalLinks });
  }

  function capture(request: AttentionItem | string) {
    const item =
      typeof request === 'string'
        ? projection?.items.find(
            (candidate) => attentionRequestIdentity(candidate)?.key === request,
          )
        : request;
    const identity = item
      ? attentionRequestIdentity(item)
      : typeof request === 'string'
        ? { key: request }
        : undefined;
    const revision = item?.updatedAt;
    return () => {
      if (!identity) return;
      decisions.set(identity.key, { identity, revision });
      update();
    };
  }

  function observeProjection(next: AttentionProjection | undefined) {
    if (!next) return;
    projection = next;
    const mirrors = new Map(snapshot.mirrors);
    const seen = new Set(snapshot.seen);
    for (const item of next.items ?? []) {
      const identity = attentionRequestIdentity(item);
      if (!identity) continue;
      seen.add(identity.key);
      if (identity.notificationId)
        mirrors.set(identity.notificationId, identity);
    }
    update(mirrors, seen);
  }

  function observeStored(stored: readonly Notification[] | undefined) {
    if (!stored) return;
    notices = stored;
    for (const notification of stored) {
      const identity = notificationRequestIdentity(
        notification,
        snapshot.mirrors,
      );
      if (!identity || LIVE_NOTIFICATION_STATUSES.includes(notification.status))
        continue;
      settled.add(identity.key);
      if (identity.link) links.add(identity.link);
    }
    update();
  }

  function readCached() {
    observeProjection(client.getQueryData<AttentionProjection>(attentionKey));
    observeStored(client.getQueryData<Notification[]>(notificationKey));
  }

  return {
    snapshot: () => snapshot,
    observeProjection,
    observeStored,
    capture,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        detach = client.getQueryCache().subscribe((event) => {
          if (event.type !== 'updated' || event.action.type !== 'success')
            return;
          const [domain, origin, viewer] = event.query.queryKey;
          if (
            origin === apiBase &&
            viewer === authorityKey &&
            (domain === 'attention' || domain === 'notifications')
          ) {
            if (domain === 'attention')
              observeProjection(
                client.getQueryData<AttentionProjection>(attentionKey),
              );
            else
              observeStored(
                client.getQueryData<Notification[]>(notificationKey),
              );
          }
        });
        readCached();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          detach?.();
          detach = undefined;
        }
      };
    },
  };
}

const evidenceByClient = new WeakMap<
  QueryClient,
  { scope: string; store: ReturnType<typeof createEvidence> }
>();

export function scopedInboxEvidence(
  client: QueryClient,
  apiBase: string,
  authorityKey: string,
  create = true,
) {
  const scope = JSON.stringify([apiBase, authorityKey]);
  const existing = evidenceByClient.get(client);
  if (existing?.scope === scope) return existing.store;
  if (!create) return undefined;
  const store = createEvidence(client, apiBase, authorityKey);
  evidenceByClient.set(client, { scope, store });
  return store;
}
