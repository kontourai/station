import { onTestFinished, vi } from 'vitest';
import { EventStore } from '../../../../src-server/services/orchestration/event-store';

/** Use the same migrations and room write checks as the running Station. */
export function openTaskMemory() {
  // SQLite returns Node byte arrays. jsdom's Uint8Array is a different realm.
  vi.stubGlobal(
    'Uint8Array',
    Object.getPrototypeOf(Buffer.prototype).constructor,
  );
  const events = new EventStore(':memory:');
  onTestFinished(() => {
    events.close();
  });
  return events.taskMemoryStore();
}
