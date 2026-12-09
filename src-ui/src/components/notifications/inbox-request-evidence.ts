import type { AttentionProjection } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { LIVE_NOTIFICATION_STATUSES } from '@kontourai/station-sdk';
import type { QueryClient } from '@tanstack/react-query';
import {
  attentionRequestIdentity,
  type InboxRequestIdentity,
  notificationRequestIdentity,
} from './inbox-request-identity';

export interface InboxRequestEvidence {
  mirrors: ReadonlyMap<string, InboxRequestIdentity>;
  seen: ReadonlySet<string>;
  settled: ReadonlySet<string>;
  links: ReadonlySet<string>;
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
  let lastProjection = new Map<
    string,
    { identity: InboxRequestIdentity; rowId: string }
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
      snapshot.links.size === next.links.size
    )
      return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function addSettled(
    identity: InboxRequestIdentity,
    settled: Set<string>,
    links: Set<string>,
  ) {
    settled.add(identity.key);
    if (identity.link) links.add(identity.link);
  }

  function settle(identity: InboxRequestIdentity) {
    const settled = new Set(snapshot.settled);
    const links = new Set(snapshot.links);
    addSettled(identity, settled, links);
    publish({ ...snapshot, settled, links });
  }

  function observeProjection(projection: AttentionProjection | undefined) {
    if (!projection) return;
    const mirrors = new Map(snapshot.mirrors);
    const seen = new Set(snapshot.seen);
    const settled = new Set(snapshot.settled);
    const links = new Set(snapshot.links);
    const next = new Map<
      string,
      { identity: InboxRequestIdentity; rowId: string }
    >();
    const byRow = new Map<string, InboxRequestIdentity>();
    const liveLinks = new Set<string>();
    for (const item of projection.items ?? []) {
      const identity = attentionRequestIdentity(item);
      if (!identity) continue;
      next.set(identity.key, { identity, rowId: item.id });
      byRow.set(item.id, identity);
      seen.add(identity.key);
      if (identity.link) liveLinks.add(identity.link);
      if (identity.notificationId)
        mirrors.set(identity.notificationId, identity);
    }
    for (const [key, previous] of lastProjection) {
      if (next.has(key)) continue;
      const { identity, rowId } = previous;
      const replacement = byRow.get(rowId);
      if (key === identity.link && liveLinks.has(key)) continue;
      if (
        projection.unavailableSources?.length ||
        (replacement && !replacement.exact)
      ) {
        next.set(key, previous);
      } else {
        addSettled(identity, settled, links);
      }
    }
    lastProjection = next;
    publish({ mirrors, seen, settled, links });
  }

  function observeStored(stored: readonly Notification[] | undefined) {
    if (!stored) return;
    const settled = new Set(snapshot.settled);
    const links = new Set(snapshot.links);
    for (const notification of stored) {
      const identity = notificationRequestIdentity(
        notification,
        snapshot.mirrors,
      );
      if (identity && !LIVE_NOTIFICATION_STATUSES.includes(notification.status))
        addSettled(identity, settled, links);
    }
    publish({ ...snapshot, settled, links });
  }

  function readCached() {
    observeProjection(client.getQueryData<AttentionProjection>(attentionKey));
    observeStored(client.getQueryData<Notification[]>(notificationKey));
  }

  return {
    snapshot: () => snapshot,
    observeProjection,
    observeStored,
    settle,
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
          )
            readCached();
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
) {
  const scope = JSON.stringify([apiBase, authorityKey]);
  const existing = evidenceByClient.get(client);
  if (existing?.scope === scope) return existing.store;
  const store = createEvidence(client, apiBase, authorityKey);
  evidenceByClient.set(client, { scope, store });
  return store;
}
