import { ConversationStopControl } from '../../components/conversation/ConversationStopControl';
import { createRecordConversationTransport } from '../../components/conversation/conversation-transport';
import { WorkingRow } from '../../components/needs/WorkingRow';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import type { NavigationView } from '../../types';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import { useHomeViewModel } from '../../views/home/useHomeViewModel';
import { useHomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import { Folded } from './InboxExtras';

/** Only a turn this Station runs itself can be stopped from a list. */
function stoppableThread(item: HomeLaneItem): string | undefined {
  return item.controlMode === 'station-owned' &&
    item.environmentKind !== 'peer' &&
    item.kind !== 'remote-session'
    ? item.orchestrationThreadId
    : undefined;
}

/**
 * What is running, with what it is doing and a way to stop it. One line where
 * the page is one column, since it stands between two longer lists there.
 */
export function WorkingNow({
  authority,
  folded,
  onNavigate,
}: {
  authority: NonNullable<AttentionInboxController['authority']>;
  folded: boolean;
  onNavigate: (view: NavigationView) => void;
}) {
  const model = useHomeViewModel(onNavigate);
  const lanes = useHomeWorkLanes(model.workItems, model.workFacts);
  const count = lanes.running.length;
  if (count === 0) return null;
  const list = (
    <ul className="inbox-page__card">
      {lanes.running.map((item) => {
        const threadId = stoppableThread(item);
        return (
          <WorkingRow
            key={item.stableId}
            item={item}
            now={lanes.now}
            facts={model.workFacts?.get(item.id)}
            onOpen={() => model.continueWork(item)}
          >
            {threadId && (
              <ConversationStopControl
                title={`Stop ${item.title}`}
                disabled={!authority.isCurrent()}
                onCancel={() =>
                  createRecordConversationTransport({
                    apiBase: authority.apiBase,
                    requestScope: authority,
                  }).stop({
                    threadId,
                  })
                }
              >
                Stop
              </ConversationStopControl>
            )}
          </WorkingRow>
        );
      })}
    </ul>
  );
  if (folded)
    return (
      <Folded
        label={count === 1 ? '1 chat is working' : `${count} chats are working`}
      >
        {list}
      </Folded>
    );
  return (
    <section className="inbox-page__section" aria-labelledby="inbox-working">
      <header className="inbox-page__heading">
        <h2 id="inbox-working">
          Working now <span>{count}</span>
        </h2>
      </header>
      {list}
    </section>
  );
}
