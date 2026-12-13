/**
 * SSEBroadcaster — fan-out to connected SSE clients.
 * Shared by BuiltinScheduler and SchedulerService (dedicated /scheduler/events endpoint).
 * NotificationService uses EventBus instead (main /events endpoint).
 */

import { createLogger } from '../../utils/logger.js';
import { beginSyncWork, endSyncWork } from '../../utils/sync-work-timing.js';

const logger = createLogger({ name: 'sse-broadcaster' });

export class SSEBroadcaster {
  private clients = new Set<(data: string) => void>();

  subscribe(send: (data: string) => void): () => void {
    this.clients.add(send);
    return () => this.clients.delete(send);
  }

  broadcast(event: Record<string, unknown>): void {
    const startedAt = beginSyncWork();
    try {
      const data = JSON.stringify(event);
      for (const send of this.clients) {
        try {
          send(data);
        } catch (e) {
          logger.debug('Failed to broadcast SSE event, removing client', {
            error: e,
          });
          this.clients.delete(send);
        }
      }
    } finally {
      endSyncWork('sse.scheduler-fan-out', startedAt);
    }
  }
}
