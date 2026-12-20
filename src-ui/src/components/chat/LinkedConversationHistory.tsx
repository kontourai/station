import {
  useChangeConversationHistoryLink,
  useConversationHistoryLinkQuery,
  useLinkedConversationPage,
  useLinkedConversationText,
} from '@kontourai/station-sdk/linked-conversation-history-query';
import { useEffect, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { PageGroupList } from '../PageGroup';
import { PageRow } from '../PageRow';
import { Empty, ErrorState, SkeletonList } from '../state';
import { Tag } from '../Tag';
import '../../views/page-layout.css';
import './LinkedConversationHistory.css';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

export function LinkedConversationHistory() {
  const scope = useHostRequestAuthorityScope();
  if (!scope) return null;
  return <HistoryEntry key={scope.authorityKey} scope={scope} />;
}

function HistoryEntry({ scope }: { scope: Scope }) {
  const [open, setOpen] = useState(false);
  const status = useConversationHistoryLinkQuery(scope, open);
  const change = useChangeConversationHistoryLink(scope);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!open) return;
    const expire = () => setExpired(true);
    const hidden = () => {
      if (document.hidden) expire();
      else void status.refetch();
    };
    setExpired(document.hidden || Date.now() - status.dataUpdatedAt >= 8000);
    const timer = window.setTimeout(
      expire,
      Math.max(0, status.dataUpdatedAt + 8000 - Date.now()),
    );
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [open, status.dataUpdatedAt, status.refetch]);
  const link = status.data;
  if (!open && (!link || link.state === 'unavailable')) return null;
  const linked = link?.state === 'linked';
  const retry = () => {
    change.reset();
    void status.refetch();
  };
  const close = () => {
    setOpen(false);
    change.reset();
  };
  return (
    <>
      <PageGroupList>
        <PageRow
          label="Linked history"
          tag={linked ? <Tag>Read only</Tag> : undefined}
          description={
            linked
              ? 'Browse chats from your other connection.'
              : 'Use this device’s chats directly and through Tailscale.'
          }
          onSelect={() => {
            setExpired(true);
            setOpen(true);
            void status.refetch();
          }}
        />
      </PageGroupList>
      {open && (
        <Dialog
          title="Linked history"
          closeLabel="Close linked history"
          onClose={close}
        >
          {status.isError ||
          change.isError ||
          !link ||
          (expired && !status.isFetching) ? (
            <ErrorState
              title="Couldn't verify history access"
              action={<Button onClick={retry}>Retry</Button>}
            />
          ) : expired || change.isPending ? (
            <SkeletonList label="Checking history access" />
          ) : link.state === 'unavailable' ? (
            <Empty label="Linked history is unavailable on this Station" />
          ) : link.state === 'direct' ? (
            <Empty label="Open this Station through Tailscale on this paired device to link history." />
          ) : link.state === 'conflict' ? (
            <Empty label="Use your original account to reconnect through Tailscale." />
          ) : 'decision' in link ? (
            <div className="content-stack linked-history">
              <PageGroupList>
                <PageRow
                  label={link.stationName}
                  description={`This device · ${link.deviceName}`}
                  tag={
                    <Tag>{link.via === 'direct' ? 'Direct' : 'Tailscale'}</Tag>
                  }
                />
                <PageRow
                  label={link.decision.account}
                  description="Account verified by Tailscale"
                />
              </PageGroupList>
              <p>
                {linked
                  ? 'Unlinking removes this extra view. Your original chats stay in place.'
                  : 'Read past and future personal chats on both connections. Projects and Tasks stay separate.'}
              </p>
              <Button
                variant={linked ? 'secondary' : 'primary'}
                onClick={() => change.mutate(link.decision)}
              >
                {linked ? 'Unlink history' : 'Link history on this device'}
              </Button>
              {linked && link.decision.revision && (
                <HistoryPage
                  key={link.decision.revision + link.via}
                  scope={scope}
                  revision={link.decision.revision}
                />
              )}
            </div>
          ) : null}
        </Dialog>
      )}
    </>
  );
}

type HistoryProps = { scope: Scope; revision: string };

function HistoryPage({ scope, revision }: HistoryProps) {
  const [pages, setPages] = useState<string[]>([]);
  const [selectedId, select] = useState<string>();
  const page = useLinkedConversationPage(scope, revision, pages.at(-1));
  if (page.isError)
    return (
      <ErrorState
        title="Couldn't load history"
        action={
          <Button
            onClick={() => {
              if (pages.length) setPages([]);
              else void page.refetch();
            }}
          >
            {pages.length ? 'First page' : 'Retry'}
          </Button>
        }
      />
    );
  if (!page.data || !page.isFetchedAfterMount)
    return <SkeletonList label="Loading conversations" />;
  const { conversations, next } = page.data;
  const selected = conversations.find((item) => item.id === selectedId);
  const chatTitle = (item: (typeof conversations)[number]) =>
    item.title || 'Untitled conversation';
  if (selected)
    return (
      <HistoryText
        scope={scope}
        revision={revision}
        id={selected.id}
        title={chatTitle(selected)}
        back={() => select(undefined)}
      />
    );
  return (
    <>
      {conversations.length === 0 ? (
        <Empty
          label={
            next || pages.length
              ? 'No personal chats on this page'
              : 'No personal chats from the other connection yet'
          }
        />
      ) : (
        <PageGroupList>
          {conversations.map((item) => (
            <PageRow
              key={item.id}
              label={chatTitle(item)}
              description={new Date(item.updatedAt).toLocaleString()}
              onSelect={() => select(item.id)}
            />
          ))}
        </PageGroupList>
      )}
      {(next || pages.length > 0) && (
        <ActionRow
          overflowLabel="More pages"
          primary={
            next && (
              <Button onClick={() => setPages([...pages, next])}>
                Older chats
              </Button>
            )
          }
          secondary={
            pages.length > 0 && (
              <Button onClick={() => setPages(pages.slice(0, -1))}>
                Newer chats
              </Button>
            )
          }
        />
      )}
    </>
  );
}

function HistoryText({
  scope,
  revision,
  id,
  title,
  back,
}: HistoryProps & { id: string; title: string; back: () => void }) {
  const [session, setSession] = useState<number>();
  const text = useLinkedConversationText(scope, revision, id, session);
  const data = text.data;
  return (
    <>
      <header className="content-stack">
        <Button variant="ghost" onClick={back}>
          All linked chats
        </Button>
        <h4>{title}</h4>
      </header>
      {text.isError ? (
        <ErrorState
          title="Couldn't open this chat"
          action={<Button onClick={() => void text.refetch()}>Retry</Button>}
        />
      ) : !data || !text.isFetchedAfterMount ? (
        <SkeletonList label="Reading conversation" />
      ) : (
        <>
          {(data.previous !== undefined || data.next !== undefined) && (
            <ActionRow
              overflowLabel="More messages"
              primary={
                data.previous !== undefined && (
                  <Button onClick={() => setSession(data.previous)}>
                    Earlier messages
                  </Button>
                )
              }
              secondary={
                data.next !== undefined && (
                  <Button onClick={() => setSession(data.next)}>
                    Later messages
                  </Button>
                )
              }
            />
          )}
          {!data.messages.length && (
            <Empty label="This part of the chat has no text" />
          )}
          {data.messages.map((message, index) => (
            <div className="linked-history__message" key={index}>
              <strong>{message.role === 'user' ? 'You' : 'Assistant'}</strong>
              <p>{message.text}</p>
            </div>
          ))}
          {data.truncated && <p>Open the original chat to read the rest.</p>}
        </>
      )}
    </>
  );
}
