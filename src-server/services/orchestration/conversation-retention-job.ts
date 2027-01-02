import { fork } from 'node:child_process';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import { errorMessage } from '../../utils/error-message.js';
import type { Logger } from '../../utils/logger.js';
import { isSqliteContentionError } from '../../utils/sqlite-wal.js';
import { conversationRetentionDays } from './conversation-retention.js';
import type { EventStore } from './event-store.js';

const MINUTE_MS = 60_000;
const MAX_COMPACTION_MS = 5 * MINUTE_MS;

export function startConversationRetention(input: {
  store: EventStore;
  path: string;
  enabled: () => boolean;
  runtimeBlocker: () => (threadId: string) => boolean;
  idle: () => boolean;
  logger: Logger;
}): () => void {
  let stopCompaction: (() => void) | undefined;
  const removeUnusedFiles = () => {
    try {
      input.store.removeUnusedAttachments(Date.now());
    } catch (error) {
      if (isSqliteContentionError(error)) return;
      input.logger.warn('Files no chat uses could not be removed', {
        error: errorMessage(error),
      });
    }
  };
  const run = () => {
    if (stopCompaction) return;
    removeUnusedFiles();
    try {
      if (!input.enabled()) {
        input.store.pruneConversationArchiveCopies();
        return;
      }
      const result = input.store.runConversationRetention({
        days: conversationRetentionDays(
          process.env.STATION_CONVERSATION_RETENTION_DAYS,
        ),
        now: Date.now(),
        runtimeBlocked: input.runtimeBlocker(),
        onMoved: (moved) =>
          input.logger.info('Conversation moved to archive', moved),
      });
      if (
        result.busy ||
        !input.idle() ||
        !input.store.isConversationMaintenanceIdle()
      )
        return;
      const child = fork(
        new URL(
          import.meta.url.endsWith('.ts')
            ? './conversation-retention-worker.ts'
            : './conversation-retention-worker.js',
          import.meta.url,
        ),
        [input.path],
        {
          env: childProcessEnvironment(),
          execArgv: [],
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          windowsHide: true,
        },
      );
      const kill = () => child.kill('SIGKILL');
      stopCompaction = kill;
      const timeout = setTimeout(kill, MAX_COMPACTION_MS).unref();
      const watch = setInterval(() => {
        if (!input.enabled() || !input.idle()) kill();
      }, 250).unref();
      child.once('error', (error) =>
        input.logger.warn('Conversation database compaction failed', {
          error: errorMessage(error),
        }),
      );
      child.once('close', (code, signal) => {
        clearTimeout(timeout);
        clearInterval(watch);
        stopCompaction = undefined;
        if (code !== 0)
          input.logger.warn('Conversation database compaction ended early', {
            code,
            signal,
          });
      });
    } catch (error) {
      if (isSqliteContentionError(error)) return;
      input.logger.warn('Conversation retention pass failed', {
        error: errorMessage(error),
      });
    }
  };
  // The first tick allows normal start-up reconciliation to finish.
  const timer = setInterval(run, MINUTE_MS).unref();
  return () => {
    clearInterval(timer);
    stopCompaction?.();
  };
}
