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
      body?: string;
      category: string;
      actions: Array<{ id: string; label: string }>;
    },
  ];
  expect(source).toBe('scheduler');
  expect(notice.category).toBe('scheduler-unhealthy');
  expect(notice.title).toBe("Automations aren't running");
  // The bell row shows the notice's own age ("3m"); a body that said the same
  // age again ("Last checked 3 min ago") put it on screen twice.
  expect(notice.body).toBeUndefined();
  expect(JSON.stringify(notice)).not.toMatch(/min ago/);
  expect(notice.actions).toEqual([
    { id: 'view-scheduler', label: 'Open Automations' },
  ]);
});
