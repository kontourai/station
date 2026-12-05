import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { BuiltinScheduler } from '../builtin-scheduler.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const roots: string[] = [];
afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => rmSync(root, { recursive: true, force: true })),
);

test('a stale scheduler heartbeat reads as automations not running, with an Open Automations action', async () => {
  const root = mkdtempSync(join(tmpdir(), 'station-scheduler-health-'));
  roots.push(root);
  const schedule = vi.fn().mockResolvedValue(undefined);
  const scheduler = new BuiltinScheduler({
    ledger: createSchedulerLedger({ directory: root }),
    turnAdapter: { invoke: vi.fn() },
    notificationService: {
      dispatch: (_operation: string, task: () => Promise<unknown>) => {
        void task().catch(() => undefined);
        return true;
      },
      schedule,
    } as never,
  });
  (scheduler as unknown as { lastTickAt: number }).lastTickAt =
    Date.now() - 152_000;

  (scheduler as unknown as { checkHealth(): void }).checkHealth();
  await scheduler.stop();

  expect(schedule).toHaveBeenCalledOnce();
  const [source, notice] = schedule.mock.calls[0] as [
    string,
    {
      title: string;
      body: string;
      category: string;
      actions: Array<{ id: string; label: string }>;
    },
  ];
  expect(source).toBe('scheduler');
  expect(notice.category).toBe('scheduler-unhealthy');
  expect(notice.title).toBe("Automations aren't running");
  expect(notice.body).toMatch(/last checked for due runs 15\d s ago\./);
  expect(notice.actions).toEqual([
    { id: 'view-scheduler', label: 'Open Automations' },
  ]);
});
