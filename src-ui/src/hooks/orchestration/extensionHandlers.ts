import { childWorkDeltaFromLegacyClaudeTaskNotification } from '@kontourai/station-contracts/child-work';
import {
  type ExtensionNotificationBinding,
  extensionNotificationBinding,
  takeUnboundExtensionNotice,
} from '@shared/extension-notification-bindings';
import type { StationStateSource } from '../../connections/station-state';
import type { ChatActivityHint } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { log } from '../../utils/logger';
import { applyChildWorkToChat } from './childWorkHandlers';
import type { OrchestrationEvent } from './types';

function readPayloadString(payload: unknown, key: string): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

/** `status.type` of a Kiro status report, when it has one. */
function kiroStatusType(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  return readPayloadString((payload as Record<string, unknown>).status, 'type');
}

function readPayloadNumber(payload: unknown, key: string): number | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function formatApproxTokens(tokens: number): string {
  if (tokens >= 1000) {
    const thousands = tokens / 1000;
    return `~${thousands >= 10 ? Math.round(thousands) : Math.round(thousands * 10) / 10}k tokens`;
  }
  return `~${tokens} tokens`;
}

/**
 * `estimatedTokens` (thinking/tokens) is a raw running count that ticks on
 * essentially every SDK reasoning delta, but `formatApproxTokens` already
 * buckets it (whole tokens under 1k, 0.1k increments at/above 1k) — so most
 * consecutive raw deltas format to the identical detail string. Comparing
 * the formatted `{ kind, detail }` hint (rather than throttling on a
 * wall-clock timer) is what actually bounds store-update/re-render churn
 * here without adding a coarser, dropped-update failure mode.
 */
function activityHintsEqual(
  a: ChatActivityHint | undefined,
  b: ChatActivityHint | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.detail === b.detail;
}

/**
 * `claude-code` namespace: activity/progress signals for phases where no
 * content deltas flow (redacted thinking, compaction) plus the
 * background-task registry that outlives assistant turns.
 */
function handleClaudeNotification(
  event: Extract<OrchestrationEvent, { method: 'extension.notification' }>,
  consumer: ExtensionNotificationBinding['consumer'],
  station?: StationStateSource,
) {
  const chatStore = activeChatsStore.forStation(
    typeof station === 'object' ? station : undefined,
  );
  if (consumer === 'ui.claude.api-retry') {
    const chat = chatStore.getChatForExecutionSession(event.threadId);
    if (
      !chat?.orchestrationTurnOpen ||
      (event.turnId && chat.openTurnId && event.turnId !== chat.openTurnId)
    )
      return;
    const attempt = readPayloadNumber(event.payload, 'attempt');
    const delayMs = readPayloadNumber(event.payload, 'delayMs');
    const reason = readPayloadString(event.payload, 'reason');
    const safeReasons = [
      'No response headers',
      'Connection failed',
      'Rate limited',
      'Provider overloaded',
      'Provider request failed',
    ];
    chatStore.updateChat(event.threadId, {
      activityHint: {
        kind: 'retrying',
        attempt:
          attempt !== undefined && Number.isInteger(attempt) && attempt > 0
            ? attempt
            : undefined,
        delayMs: delayMs !== undefined && delayMs >= 0 ? delayMs : undefined,
        detail: reason && safeReasons.includes(reason) ? reason : undefined,
      },
    });
    return;
  }

  if (consumer === 'ui.claude.thinking-tokens') {
    const estimated = readPayloadNumber(event.payload, 'estimatedTokens');
    const hint: ChatActivityHint = {
      kind: 'thinking',
      detail:
        estimated !== undefined ? formatApproxTokens(estimated) : undefined,
    };
    const current = chatStore.getChatForExecutionSession(
      event.threadId,
    )?.activityHint;
    // Skip the store update entirely when the incoming hint is unchanged
    // (same kind + formatted detail) — otherwise every raw token delta
    // replaces the activityHint reference, forcing useDerivedSessions'
    // per-session cache (archive#726) to rebuild this session's derived
    // identity on essentially every SDK reasoning tick.
    if (!activityHintsEqual(current, hint)) {
      chatStore.updateChat(event.threadId, { activityHint: hint });
    }
    return;
  }

  if (consumer === 'ui.claude.session-status') {
    const status = readPayloadString(event.payload, 'status');
    const current = chatStore.getChatForExecutionSession(
      event.threadId,
    )?.activityHint;
    if (status === 'compacting' || status === 'requesting') {
      const hint: ChatActivityHint = { kind: status };
      if (!activityHintsEqual(current, hint)) {
        chatStore.updateChat(event.threadId, { activityHint: hint });
      }
    } else if (current !== undefined) {
      // `status: null` (or unknown) is the cleared signal.
      chatStore.updateChat(event.threadId, { activityHint: undefined });
    }
    return;
  }

  if (
    consumer === 'ui.claude.task-registry' ||
    consumer === 'ui.claude.task-settled'
  ) {
    // #2456: the adapter's legacy task tuples, through the contract's one
    // translator into the same reducer path a `child-work.updated` takes.
    // Replay only since #2457: persisted pre-#2457 Claude history.
    const delta = childWorkDeltaFromLegacyClaudeTaskNotification(
      event,
      event.threadId,
    );
    if (delta) applyChildWorkToChat(event.threadId, delta, station);
    return;
  }
}

/**
 * Renders the two functional `_kiro.dev` extension-notification cases
 * (ADR-0008: the canonical `extension.notification` envelope carries no
 * app-specific semantics — everything else is a deliberate no-op). Both
 * cases append an ephemeral system message via the existing
 * `EphemeralMessage` markdown-capable rendering path, mirroring the
 * wording/link convention of the retired `acp-bridge-events.ts`
 * (`_kiro.dev/mcp/oauth_request`, `_kiro.dev/compaction|clear/status`).
 */
export function handleExtensionNotificationEvent(
  event: Extract<OrchestrationEvent, { method: 'extension.notification' }>,
  station?: StationStateSource,
) {
  const chatStore = activeChatsStore.forStation(
    typeof station === 'object' ? station : undefined,
  );
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  const binding = extensionNotificationBinding(event.namespace, event.type);
  if (!binding) {
    if (
      takeUnboundExtensionNotice(event.provider, event.namespace, event.type)
    ) {
      log.chat(
        'Unbound extension.notification; map it to a Station event or accept it as unique: %s/%s (%s)',
        event.namespace,
        event.type,
        event.provider,
      );
    }
    return;
  }

  if (binding.consumer.startsWith('ui.claude.')) {
    handleClaudeNotification(event, binding.consumer, station);
    return;
  }

  if (binding.consumer === 'ui.kiro.oauth-request') {
    const url = readPayloadString(event.payload, 'url');
    if (!url) return;
    chatStore.addEphemeralMessage(event.threadId, {
      role: 'system',
      endsWhen: 'dismissed',
      content: `**Authentication required** — An MCP server needs you to sign in:\n[Open authentication page](${url})`,
    });
    return;
  }

  if (
    binding.consumer === 'ui.kiro.compaction-status' ||
    binding.consumer === 'ui.kiro.clear-status'
  ) {
    // Kiro sends a compaction report twice, `status: {type: 'started'}` then
    // `{type: 'completed'}` (kiro-cli 3.8.2, station#5963), and a clear report
    // once with no status. One line per kind is kept and each report replaces
    // it. A finished compaction is drawn by the durable transcript marker the
    // adapter mints (`kiro-acp/context-compacted`), so its progress line goes.
    const kind =
      binding.consumer === 'ui.kiro.compaction-status' ? 'compaction' : 'clear';
    if (kind === 'compaction' && kiroStatusType(event.payload) !== 'started') {
      const kept = chat.ephemeralMessages?.filter(
        (message) => message.extensionStatus !== 'compaction',
      );
      if (kept && kept.length !== chat.ephemeralMessages?.length)
        chatStore.updateChat(event.threadId, { ephemeralMessages: kept });
      return;
    }
    const content =
      readPayloadString(event.payload, 'message') ||
      (kind === 'compaction' ? 'Compacting context…' : 'History cleared.');
    const existing = chat.ephemeralMessages?.find(
      (message) => message.extensionStatus === kind,
    );
    if (existing) {
      chatStore.updateChat(event.threadId, {
        ephemeralMessages: chat.ephemeralMessages?.map((message) =>
          message === existing ? { ...message, content } : message,
        ),
      });
      return;
    }
    chatStore.addEphemeralMessage(event.threadId, {
      role: 'system',
      endsWhen: 'dismissed',
      extensionStatus: kind,
      content,
    });
    return;
  }

  // station#3415: the transcript projection renders `transcript.marker`
  // tuples from the durable event (`extension-transcript-markers.ts`). Nothing
  // below handles this consumer, so this return only documents that intent:
  // an ephemeral row added here would show the marker twice.
  if (
    binding.consumer === 'acp.host-chrome' ||
    binding.consumer === 'transcript.marker'
  )
    return;

  if (binding.consumer === 'ui.engine.mcp-status') {
    const total = readPayloadNumber(event.payload, 'total');
    const connected = readPayloadNumber(event.payload, 'connected');
    const current = chatStore.getChatForExecutionSession(
      event.threadId,
    )?.activityHint;
    if (
      event.type === 'mcp/init_progress' &&
      total !== undefined &&
      connected !== undefined &&
      connected < total
    ) {
      const hint: ChatActivityHint = {
        kind: 'requesting',
        detail: `MCP ${connected}/${total}`,
      };
      if (!activityHintsEqual(current, hint)) {
        chatStore.updateChat(event.threadId, { activityHint: hint });
      }
      return;
    }
    if (current?.kind === 'requesting') {
      chatStore.updateChat(event.threadId, { activityHint: undefined });
    }
  }
}
