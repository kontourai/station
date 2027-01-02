import {
  type SavedConnection,
  useConnections,
} from '@kontourai/station-connect';
import { useConversationInventoryQuery } from '@kontourai/station-sdk';
import { Field, Select } from '@kontourai/ui/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import {
  acquireHistoryProfile,
  canBrowseHistory,
  type HistoryProfile,
} from '../../connections/history-profile';
import { isDurableActiveChat } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { navigationStore } from '../../contexts/navigation-store';
import { clearSurfaceDeepLinkParams } from '../../contexts/surface-deep-link';
import { useDocumentVisible } from '../../lib/documentVisibility';
import { needsAccess } from '../../lib/stationSwitcher';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { PageGroupList } from '../PageGroup';
import { PageRow } from '../PageRow';
import { StatusChip } from '../StatusChip';
import { Empty, ErrorState, SkeletonList } from '../state';
import '../../views/page-layout.css';

interface ChooserProps {
  sourceIsCurrent: () => boolean;
  onOpened: () => void;
}

export function StationHistoryChooser({
  sourceIsCurrent,
  onOpened,
}: ChooserProps) {
  const {
    activeConnection,
    connections,
    captureCredentialEvidenceForConnection,
  } = useConnections();
  const [selected, select] = useState<{
    profile: SavedConnection;
    lease: string;
  }>();
  const [attempt, retry] = useState(0);
  const visible = useDocumentVisible();
  const field = useId();
  const others = connections.filter(
    (item) => item.id !== activeConnection?.id && canBrowseHistory(item),
  );
  if (
    !activeConnection ||
    needsAccess(activeConnection) ||
    !others.length ||
    !sourceIsCurrent()
  )
    return null;
  const target =
    selected &&
    captureCredentialEvidenceForConnection(selected.profile.id)?.leaseEpoch ===
      selected.lease &&
    others.some((item) => item.id === selected.profile.id)
      ? selected.profile
      : undefined;
  const choose = (id: string) => {
    const profile = others.find((item) => item.id === id);
    const lease =
      profile && captureCredentialEvidenceForConnection(id)?.leaseEpoch;
    select(profile && lease ? { profile, lease } : undefined);
  };
  return (
    <>
      <Field label="Station" htmlFor={field}>
        <Select
          id={field}
          value={activeConnection.id}
          onChange={(event) => choose(event.target.value)}
        >
          <option value={activeConnection.id}>
            {activeConnection.name} (current)
          </option>
          {others.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name} · {profile.url}
            </option>
          ))}
        </Select>
      </Field>
      {target && (
        <Dialog
          title={target.name}
          subtitle="Opening a chat switches to this Station."
          closeLabel="Close Station history"
          onClose={() => select(undefined)}
        >
          {visible && (
            <ProfileHistory
              key={JSON.stringify([selected?.lease, attempt])}
              retry={() => retry(attempt + 1)}
              profile={target}
              sourceIsCurrent={sourceIsCurrent}
              onOpened={onOpened}
            />
          )}
        </Dialog>
      )}
    </>
  );
}

function ProfileHistory({
  profile,
  retry,
  sourceIsCurrent,
  onOpened,
}: ChooserProps & { profile: SavedConnection; retry: () => void }) {
  const [connection, setConnection] = useState<HistoryProfile>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (failed) return;
    const abort = new AbortController();
    let active: HistoryProfile | undefined;
    void acquireHistoryProfile(profile, sourceIsCurrent, abort.signal).then(
      (result) => {
        if (abort.signal.aborted) return result.release();
        active = result;
        setConnection(result);
      },
      () => {
        if (!abort.signal.aborted) setFailed(true);
      },
    );
    return () => {
      abort.abort();
      active?.release();
    };
  }, [profile, sourceIsCurrent, failed]);
  if (failed)
    return (
      <ErrorState
        title="Couldn't verify history access"
        description="Check your Station connection and try again."
        action={<Button onClick={retry}>Retry</Button>}
      />
    );
  if (!connection?.isCurrent())
    return <SkeletonList label="Checking history access" />;
  return (
    <RecentChats
      profile={profile}
      connection={connection}
      onFailed={() => setFailed(true)}
      onOpened={onOpened}
    />
  );
}

function RecentChats({
  profile,
  connection,
  onOpened,
  onFailed,
}: {
  profile: SavedConnection;
  connection: HistoryProfile;
  onOpened: () => void;
  onFailed: () => void;
}) {
  const connections = useConnections();
  const [opening, setOpening] = useState(false);
  const [draft, setDraft] = useState(false);
  const inventory = useConversationInventoryQuery({
    source: 'runtime',
    readTarget: connection.readTarget,
    gcTime: 0,
    retry: false,
    cancelWhenInactive: true,
  });
  // A fresh confirmation after each page prevents a changed cookie or grant
  // from publishing the previous person's titles. Only poll this small read.
  const access = useQuery({
    queryKey: [
      'history-access',
      connection.readTarget.requestScope.authorityKey,
      inventory.dataUpdatedAt,
    ],
    queryFn: ({ signal }) => connection.verify(signal),
    enabled: !!inventory.data,
    gcTime: 0,
    retry: false,
    refetchInterval: 5_000,
  });
  useEffect(() => {
    if (access.isError || inventory.isError) return onFailed();
    if (!access.dataUpdatedAt) return;
    const deadline = window.setTimeout(
      onFailed,
      Math.max(0, access.dataUpdatedAt + 10_000 - Date.now()),
    );
    return () => window.clearTimeout(deadline);
  }, [access.dataUpdatedAt, access.isError, inventory.isError, onFailed]);
  const open = (id: string) => {
    if (opening || !connection.isCurrent()) return;
    const intent = connections.captureSelectionIntent();
    const location = navigationStore.captureLocation();
    setDraft(false);
    setOpening(true);
    navigationStore.runNavigationGuards(
      () => {
        void (async () => {
          await connection.verify();
          const evidence = connections.captureCredentialEvidenceForConnection(
            profile.id,
          );
          if (
            !evidence ||
            !connection.isCurrent() ||
            intent !== connections.captureSelectionIntent() ||
            !navigationStore.isCurrentLocation(location)
          )
            return onFailed();
          // Station switching restores typed replies only for chats that can
          // be rehydrated. New drafts and unsent files still need their composer.
          if (
            Object.values(activeChatsStore.getSnapshot()).some(
              (chat) =>
                chat.attachments.length ||
                (chat.input.trim() && !isDurableActiveChat(chat)),
            )
          ) {
            setDraft(true);
            setOpening(false);
            return;
          }
          await connections.setActiveConnection(profile.id);
          // Superseded selections can resolve without committing the requested profile.
          if (
            connections.captureCredentialEvidence()?.connectionId !==
              profile.id ||
            !connections.isConnectionCredentialEvidenceCurrent(evidence)
          )
            return onFailed();
          navigationStore.navigate(
            '/',
            {
              ...clearSurfaceDeepLinkParams(),
              conversation: null,
              chat: id,
              dock: 'open',
            },
            { replace: true },
          );
          onOpened();
        })().catch(onFailed);
      },
      () => setOpening(false),
    );
  };
  if (inventory.isError || access.isError) return null;
  if (!inventory.data || !access.data || opening)
    return (
      <SkeletonList label={opening ? 'Opening chat' : 'Loading recent chats'} />
    );
  const chats = inventory.data.filter(
    (chat) =>
      chat.source === 'runtime' &&
      (!chat.environmentId ||
        chat.environmentId === 'local' ||
        chat.environmentId === profile.environmentId),
  );
  return (
    <div className="content-stack">
      {draft && (
        <p role="status">
          Finish your unsent draft or remove its attachments before switching
          Stations.
        </p>
      )}
      {chats.length ? (
        <PageGroupList>
          {chats.map((chat) => (
            <PageRow
              key={chat.id}
              label={chat.title || 'Untitled chat'}
              description={[
                chat.projectSlug,
                relativeTimeAgoFromIso(chat.updatedAt),
              ]
                .filter(Boolean)
                .join(' · ')}
              onSelect={() => open(chat.id)}
            />
          ))}
        </PageGroupList>
      ) : inventory.partial || inventory.hasMore ? null : (
        <Empty label={`You have no recent chats on ${profile.name}`} />
      )}
      {inventory.partial && (
        <StatusChip role="status" tone="caution">
          Partial chat history
        </StatusChip>
      )}
      {inventory.hasMore && (
        <Button
          disabled={inventory.loadingMore}
          onClick={() => void inventory.loadMore()}
        >
          {inventory.loadingMore ? 'Loading…' : 'Older chats'}
        </Button>
      )}
    </div>
  );
}
