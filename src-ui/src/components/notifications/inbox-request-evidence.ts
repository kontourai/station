import type {
  AttentionItem,
  AttentionProjection,
} from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { LIVE_NOTIFICATION_STATUSES } from '@kontourai/station-sdk';
import type { QueryClient } from '@tanstack/react-query';
import {
  attentionRequestIdentity,
  canonicalRequestKey,
  type InboxTerminalEvidence,
  inboxRequestAliases,
  notificationRequestIdentity,
} from './inbox-request-identity';

export interface InboxRequestEvidence extends InboxTerminalEvidence {
  seen: ReadonlySet<string>;
}

const empty: InboxRequestEvidence = {
  aliases: new Map(),
  seen: new Set(),
  settled: new Set(),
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
  let observedTerminal = new Set<string>();
  let decisions = new Map<string, string | undefined>();
  const listeners = new Set<() => void>();
  let detach: (() => void) | undefined;

  function publish(next: InboxRequestEvidence) {
    if (
      snapshot.seen.size === next.seen.size &&
      snapshot.aliases.size === next.aliases.size &&
      [...next.aliases].every(
        ([alias, key]) => snapshot.aliases.get(alias) === key,
      ) &&
      [...next.seen].every((key) => snapshot.seen.has(key)) &&
      snapshot.settled.size === next.settled.size &&
      [...next.settled].every((key) => snapshot.settled.has(key))
    )
      return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function update() {
    const items = projection?.items ?? [];
    const aliases = inboxRequestAliases(items, notices ?? [], snapshot.aliases);
    const keyOf = (key: string) => canonicalRequestKey(key, aliases);
    const seen = new Set([...snapshot.seen].map(keyOf));
    const revisions = new Map<string, string>();
    for (const item of items) {
      const identity = attentionRequestIdentity(item);
      if (!identity) continue;
      const key = keyOf(identity.key);
      seen.add(key);
      revisions.set(key, item.updatedAt);
    }

    observedTerminal = new Set([...observedTerminal].map(keyOf));
    for (const notice of notices ?? []) {
      if (LIVE_NOTIFICATION_STATUSES.includes(notice.status)) continue;
      const identity = notificationRequestIdentity(notice);
      if (identity) observedTerminal.add(keyOf(identity.key));
    }

    const pending = new Map<string, string | undefined>();
    const settled = new Set(observedTerminal);
    for (const [captured, revision] of decisions) {
      const key = keyOf(captured);
      const current = revisions.get(key);
      // An absent row cannot confirm an accepted decision. A provider can
      // temporarily remove that same request from both reads.
      if (
        observedTerminal.has(key) ||
        (current && revision && current > revision)
      )
        continue;
      pending.set(key, revision);
      settled.add(key);
    }
    decisions = pending;
    publish({ aliases, seen, settled });
  }

  function capture(request: AttentionItem | string) {
    const key =
      typeof request === 'string'
        ? request
        : attentionRequestIdentity(request)?.key;
    if (!key) return () => {};
    const resolve = (value: string) =>
      canonicalRequestKey(value, snapshot.aliases);
    const canonical = resolve(key);
    const revision =
      typeof request === 'string'
        ? projection?.items.find((item) => {
            const identity = attentionRequestIdentity(item);
            return identity && resolve(identity.key) === canonical;
          })?.updatedAt
        : request.updatedAt;
    return () => {
      decisions.set(canonical, revision);
      update();
    };
  }

  function observeProjection(next: AttentionProjection | undefined) {
    if (!next) return;
    projection = next;
    update();
  }

  function observeStored(stored: readonly Notification[] | undefined) {
    if (!stored) return;
    notices = stored;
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
