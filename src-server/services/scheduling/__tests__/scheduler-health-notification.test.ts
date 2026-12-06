import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { BuiltinScheduler } from '../builtin-scheduler.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const makeTempDir = trackTempDirs();

test('a stale scheduler heartbeat reads as automations not running, with an Open Automations action', async () => {
  const root = makeTempDir('station-scheduler-health-');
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
  // 152 s is about two and a half minutes: whole minutes, never raw seconds.
  expect(notice.body).toBe('Last checked 3 min ago');
  expect(notice.actions).toEqual([
    { id: 'view-scheduler', label: 'Open Automations' },
  ]);
});
