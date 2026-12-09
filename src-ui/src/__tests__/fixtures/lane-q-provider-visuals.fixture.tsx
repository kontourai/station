import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { SessionFailedAttentionItem } from '@kontourai/station-contracts/attention';
import { AUTHORITY_OBSERVATION_SCHEMA_VERSION } from '@kontourai/station-contracts/authority-observation';
import {
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_SENTENCE,
  MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  type Notification,
  type NotificationEnvelopeV1,
  TURN_COMPLETION_NOTIFICATION_SOURCE,
} from '@kontourai/station-contracts/notification';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { AttentionCard } from '../../components/attention/AttentionCard';
import { MessageBubble } from '../../components/chat/MessageBubble';
import { OutboundQueuedMessages } from '../../components/chat/OutboundQueuedMessages';
import { InboxRow } from '../../components/chat-dock/ChatDockInboxRows';
import { ChatSetupHelper } from '../../components/chat-start/ChatSetupHelper';
import { renderHomeWorkRow } from '../../components/home/HomeWorkRow';
import { InboxUpdateRows } from '../../components/notifications/InboxUpdateRows';
import { useInboxUpdateCompletion } from '../../components/notifications/inbox-updates';
import { NotificationContainer } from '../../components/notifications/NotificationContainer';
import { NotificationHistoryItem } from '../../components/notifications/NotificationHistoryItem';
import { SessionDetailErrors } from '../../components/session-detail/SessionDetailErrors';
import { SessionFailureAlert } from '../../components/session-failure/SessionFailureAlert';
import type { AgentData } from '../../contexts/AgentsContext';
import { AuthorityPersistenceContext } from '../../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { NavigationProvider } from '../../contexts/NavigationContext';
import { ToastProvider } from '../../contexts/ToastContext';
import { notifyTurnTerminal } from '../../hooks/orchestration/turnAttentionNotifications';
import { useAttentionInbox } from '../../hooks/useAttentionInbox';
import { buildHomeWorkItems } from '../../views/home/home-view-model';
import { buildWorkFacts } from '../../views/home/work-facts';
import { PausedNotice } from '../../views/schedule/AutomationFacts';

const station = 'visual-fixture-station';
const sessionId = 'visual-fixture-session';
const at = '2026-11-21T12:00:00.000Z';
const now = Date.parse(at);
const title = 'Prepare the release summary';
const code = MODEL_PROVIDER_AMBIGUOUS_CODE;
const raw =
  'Station agent did not accept the task turn: Multiple enabled LLM provider connections require an explicit default.';
const ownedSession = {
  threadId: sessionId,
  displayTitle: title,
  provider: 'station-agent',
  status: 'error',
  controlMode: 'station-owned',
  lifecycleState: 'failed',
  answerability: { answerable: true },
  createdAt: at,
  updatedAt: at,
  isLoaded: true,
  isPersisted: true,
  eventCount: 2,
  terminalAttribution: { kind: 'runtime_error', detail: raw },
} satisfies OrchestrationSessionSummary;
const attention: SessionFailedAttentionItem = {
  id: `session-failed:${sessionId}`,
  kind: 'session-failed',
  title,
  body: raw,
  code,
  createdAt: at,
  updatedAt: at,
  sessionId,
  turnId: 'fixture-turn',
  source: { threadId: sessionId },
  openHref: '/?surface=activity&session=visual-fixture-session',
};
const envelope: NotificationEnvelopeV1 = {
  v: 1,
  source: { kind: 'system', subsystem: 'turn-completion' },
  audience: { kind: 'session-readers', sessionId },
  urgency: 'failed',
  target: { kind: 'session', sessionId },
  interrupt: 'default',
};
const notification: Notification = {
  id: 'visual-notification',
  source: TURN_COMPLETION_NOTIFICATION_SOURCE,
  category: 'turn-failed',
  title: 'Your agent couldn’t start',
  body: MODEL_PROVIDER_AMBIGUOUS_SENTENCE,
  priority: 'normal',
  status: 'delivered',
  metadata: { failureCode: code, envelope, sessionId, turnId: 'fixture-turn' },
  createdAt: at,
  updatedAt: at,
};
const agent = {
  slug: agentId('station'),
  name: 'Station',
  available: false,
  unavailableReason: raw,
  unavailableFix: { kind: 'model-connection', code },
} satisfies AgentData;
const noAction = () => {};
const visualScope = {
  apiBase: window.location.origin,
  authorityKey: station,
  isCurrent: () => true,
};

function ProjectedFailureFixture() {
  const inbox = { ...useAttentionInbox(), authority: visualScope };
  const completion = useInboxUpdateCompletion(inbox);
  return (
    <InboxUpdateRows
      rows={[{ kind: 'attention', id: attention.id, item: attention }]}
      inbox={inbox}
      completion={completion}
    />
  );
}
const fixture = new URLSearchParams(window.location.search).get('fixture');
const operator = fixture !== 'reader-bubble';
const narrow = window.innerWidth === 390;

if (fixture === 'toast') {
  activeChatsStore.initChat(sessionId, {
    agentSlug: 'release-helper',
    agentName: 'Release Helper',
    title,
    stationBinding: {
      version: 1,
      environmentId: station,
      stationName: 'Station',
      affinity: { kind: 'host' },
    },
  });
  setTimeout(() => {
    notifyTurnTerminal({
      threadId: sessionId,
      turnId: 'fixture-turn',
      provider: 'station-agent',
      kind: 'error',
      providerTurn: false,
      failureCode: code,
    });
  }, 0);
}

function Fixture() {
  switch (fixture) {
    case 'reader-bubble':
      return (
        <MessageBubble
          msg={{
            role: 'user',
            content: 'Send the prepared summary',
            timestamp: now,
            clientId: 'fixture-refused',
            deliveryNotice: {
              state: 'not-sent',
              clientTurnId: 'fixture-refused',
              text: 'Send the prepared summary',
              diagnostic: raw,
              code,
              description: MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
            },
          }}
          idx={0}
          activeSession={{
            id: sessionId,
            agentSlug: 'station',
            messageCount: 1,
          }}
          agents={[]}
          chatFontSize={14}
          showReasoning={false}
          showToolDetails={false}
          onCopy={noAction}
        />
      );
    case 'outbox':
      return (
        <OutboundQueuedMessages
          sessionId={sessionId}
          turns={[
            {
              clientTurnId: 'fixture-refused',
              content: 'Send the prepared summary',
              status: 'failed',
              refusalCode: code,
            },
          ]}
          onError={noAction}
          onRetry={async () => {}}
        />
      );
    case 'setup':
      return (
        <ChatSetupHelper
          agents={[agent]}
          connections={[]}
          environmentId={station}
          busy={false}
          onCheck={noAction}
          onRepair={noAction}
          onModels={noAction}
          onSetup={noAction}
        />
      );
    case 'work': {
      const sessions = [ownedSession];
      const items = buildHomeWorkItems({ chats: {}, agents: [], sessions });
      const item = items[0];
      if (!item) throw new Error('The fixture failure did not project a row.');
      return (
        <>
          {!narrow && (
            <section aria-label="Home Continue">
              <ul>
                {renderHomeWorkRow({
                  task: { ...item, stableId: item.id },
                  isWoken: false,
                  agents: [],
                  onOpen: noAction,
                  context: {
                    now,
                    workFacts: buildWorkFacts({ items, sessions }),
                    detailsFor: null,
                    setDetailsFor: noAction,
                    chrome: 'hover',
                  },
                })}
              </ul>
            </section>
          )}
          <section
            aria-label="Dock Chats"
            className="chat-dock-inbox"
            style={{ maxWidth: 436 }}
          >
            <InboxRow
              item={item}
              now={now}
              isCurrent={false}
              isSnoozed={false}
              onActivate={noAction}
              chrome={narrow ? 'touch' : 'hover'}
              compact
            />
          </section>
        </>
      );
    }
    case 'session':
      return (
        <>
          <SessionFailureAlert
            target={{ environmentId: station }}
            failureText={raw}
            failureCode={code}
            className="chat-dock__session-failure"
            testId="chat-dock-session-failure"
          />
          <SessionDetailErrors failureText={raw} failureCode={code} />
        </>
      );
    case 'inbox':
      return (
        <section aria-label="Inbox session failure">
          <AttentionCard item={attention} menuItems={[]} />
        </section>
      );
    case 'inbox-history':
      return (
        <section
          aria-label="History session failure"
          className="notification-history"
        >
          <ProjectedFailureFixture />
        </section>
      );
    case 'inbox-notification':
      return (
        <section
          aria-label="History turn failure"
          className="notification-history"
        >
          <NotificationHistoryItem
            notification={notification}
            authority={visualScope}
            menuItems={[]}
            context={[]}
            onOpen={noAction}
          />
        </section>
      );
    case 'toast':
      return <NotificationContainer />;
    case 'automation':
      return (
        <PausedNotice
          paused={{ failures: 5, at, reason: raw, reasonCode: code }}
          condition={{ reason: null, flag: null, step: null }}
        />
      );
    default:
      throw new Error('Select a Lane Q browser fixture.');
  }
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing fixture root');
createRoot(root).render(
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    <NavigationProvider>
      <AuthorityPersistenceContext.Provider
        value={{
          namespace: 'verified-fixture',
          status: 'verified',
          observation: {
            schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
            environmentId: station,
            principal: { kind: 'human', id: 'fixture-reader' },
            grant: {
              kind: 'device',
              deviceId: 'fixture-device',
              grantedScopes: [
                operator ? 'orchestration:operate' : 'orchestration:read',
              ],
            },
          },
        }}
      >
        <ToastProvider stationScope={station}>
          <main
            style={{
              width: 'min(100% - 32px, 768px)',
              margin: '24px auto',
              display: 'grid',
              gap: '24px',
            }}
          >
            <Fixture />
          </main>
        </ToastProvider>
      </AuthorityPersistenceContext.Provider>
    </NavigationProvider>
  </QueryClientProvider>,
);
