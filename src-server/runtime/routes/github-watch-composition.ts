import { join } from 'node:path';
import { UNKNOWN_CLIENT_ORIGIN } from '@kontourai/station-contracts/client-origin';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import type { SharedAutomationLedger } from '../../services/automation/automation-ledger.js';
import type { AutomationStore } from '../../services/automation/automation-store.js';
import { GitHubWebhookIntake } from '../../services/automation/github-webhook-intake.js';
import { isOwnersChat } from '../../services/automation/owners-chat.js';
import {
  observeGitHubWatch,
  ReactiveWatchService,
} from '../../services/automation/reactive-watch-service.js';
import { readOperatorOwner } from '../../services/identity/operator-owner.js';
import { UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION } from '../../services/orchestration/session-owner-attribution.js';
import { isHostedTenantExecutionRequired } from '../bootstrap/runtime-tenant-context.js';
import type { configureRuntimeSupportServices } from './runtime-route-support.js';
import type { ConfigureRuntimeRoutesContext } from './runtime-routes.js';

export function configureGitHubWatches(
  context: ConfigureRuntimeRoutesContext,
  options: NonNullable<Parameters<typeof configureRuntimeSupportServices>[2]>,
  automationStore: AutomationStore,
  automationLedger: SharedAutomationLedger,
  tickActions?: () => void,
) {
  const automationHome = context.configLoader.getProjectHomeDir();
  const reactiveWatches = !isHostedTenantExecutionRequired()
    ? new ReactiveWatchService({
        dbPath: join(automationHome, 'automation', 'reactive-watches.sqlite'),
        preview: options.automationActionsPreview,
        observePullRequest: (input) =>
          observeGitHubWatch(options.pullRequestProviders?.() ?? [], input),
        // Station reads GitHub with its owner's sign-in, so only their own
        // chats hear of it: a chat may turn out to be somebody else's after it
        // began to wait. The Session that began must still be one of its own.
        // A no ends the wait, so only a chat the store has no record of is
        // gone; without the store, or when a read fails, this throws.
        mayWake: ({ sessionId, conversationId, ownerUserId }) => {
          const chats = context.orchestrationEventStore;
          if (!chats) throw new Error('Station cannot read its chats.');
          return (
            chats.conversationForSession(sessionId)?.conversationId ===
              conversationId &&
            isOwnersChat(context.orchestrationService, chats, conversationId) &&
            readOperatorOwner(ownerUserId)
          );
        },
        deliverWake: (payload) => {
          const inbox = options.threadInbox?.();
          if (!inbox) {
            return { status: 'retry', reason: 'thread_inbox_unavailable' };
          }
          const submission = inbox.submit({
            conversationId: payload.watch.conversationId,
            clientTurnId: payload.deliveryKey,
            payload: {
              message: payload.message,
              actor: {
                userId: payload.ownerUserId,
                ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,
              },
              clientOrigin: {
                ...UNKNOWN_CLIENT_ORIGIN,
                actor: { kind: 'internal' },
              },
            },
          });
          if (submission.outcome === 'queued') {
            return { status: 'accepted' };
          }
          if (submission.outcome === 'capacity') {
            return { status: 'retry', reason: 'inbox_capacity' };
          }
          return {
            status: 'rejected',
            reason: `inbox_${submission.outcome}`,
          };
        },
      })
    : undefined;
  const unsubscribeReactiveWatchFlush = reactiveWatches
    ? context.eventBus.subscribe((frame) => {
        if (frame.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
        const event = frame.data?.event as CanonicalRuntimeEvent | undefined;
        if (
          !event ||
          (event.method !== 'turn.completed' &&
            event.method !== 'turn.aborted' &&
            event.method !== 'session.state-changed')
        ) {
          return;
        }
        const conversationId =
          context.orchestrationEventStore?.conversationForSession(
            event.threadId,
          )?.conversationId ?? event.threadId;
        void reactiveWatches.flushPendingWakes(conversationId).catch(() => {
          context.logger.warn('Reactive watch pending wake flush failed', {
            conversationId,
          });
        });
      })
    : undefined;
  const githubWebhookIntake = !isHostedTenantExecutionRequired()
    ? new GitHubWebhookIntake({
        store: automationStore,
        ledger: automationLedger,
        logger: context.logger,
        preview: options.automationObservationsPreview,
        newItemsPreview: options.automationNewItemsPreview,
        onEvent: async (event) => {
          await reactiveWatches?.handleEvent(event);
          tickActions?.();
        },
      })
    : undefined;
  return {
    reactiveWatches,
    githubWebhookIntake,
    unsubscribeReactiveWatchFlush,
  };
}
