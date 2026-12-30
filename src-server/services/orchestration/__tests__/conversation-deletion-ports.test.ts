import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  type ConversationDeletionServices,
  createConversationDeletionPorts,
} from '../conversation-deletion-ports.js';

const makeTempDir = trackTempDirs();
const CHAT = 'claude:1';
const PART = 'claude:1:session:2';
type Tasks = NonNullable<ReturnType<ConversationDeletionServices['tasks']>>;
type Led = ReturnType<Tasks['listTasks']>[number];

let services: ConversationDeletionServices;
let tasks: Led[];
let jobs: SchedulerJob[];
let running: string[];
let log: string[];

const task = (over: Partial<Led>): Led => ({
  title: 'Invoice migration',
  status: 'in_progress',
  ...over,
});
const job = (name: string, conversationId: string, enabled = true) =>
  ({
    name,
    displayName: `The ${name}`,
    enabled,
    target: { kind: 'conversation', conversationId },
    unattendedPrincipal: { kind: 'scheduled-job', jobId: `id-${name}` },
  }) as unknown as SchedulerJob;

beforeEach(() => {
  tasks = [];
  jobs = [];
  running = [];
  log = [];
  services = {
    tasks: () => ({ listTasks: () => tasks }),
    orbit: () => ({ livesIn: () => undefined }),
    scheduler: () => ({
      listBuiltinJobs: async () => jobs.map((entry) => ({ ...entry })),
      listRunningRuns: async () => running.map((name) => ({ job: name })),
      enableJob: async (name) => {
        log.push(`on ${name}`);
        jobs.find((entry) => entry.name === name)!.enabled = true;
      },
      disableJob: async (name) => {
        log.push(`off ${name}`);
        jobs.find((entry) => entry.name === name)!.enabled = false;
      },
    }),
    notifications: () => ({
      clearForSessions: async (ids) => {
        log.push(`notifications ${ids.join()}`);
      },
    }),
    workElsewhere: () => () => [],
    marks: () => [
      {
        forget: (ids) => {
          log.push(`marks ${ids.join()}`);
        },
      },
    ],
    sharedAnswers: () => 0,
    separateCopies: async () => [],
    monitoringLog: () => ({
      forget: async (ids) => {
        log.push(`monitoring ${ids.join()}`);
      },
    }),
    conversationOf: (id) => (id === PART ? CHAT : id),
    copyingChats: () => false,
    homeDir: makeTempDir('deletion-ports-'),
  };
});
const ports = () => createConversationDeletionPorts(() => services);

test('before the services are there no chat goes', async () => {
  const early = createConversationDeletionPorts(() => undefined);
  await expect(early.refusal([CHAT])).rejects.toMatchObject({
    code: 'chat_unreadable',
  });
  await expect(early.clearRecords([CHAT])).rejects.toThrow();
});

describe('a chat something depends on', () => {
  test.each([
    ['its lead, by a later Session of the chat', { sessionId: PART }],
    [
      'its lead once a reserved start ends',
      { dispatchReservation: { sessionId: PART } },
    ],
    [
      'its lead again if a reserved start fails',
      {
        sessionId: 'other',
        dispatchReservation: { sessionId: 'other', priorSessionId: CHAT },
      },
    ],
  ])('stays while an open Task has it as %s', async (_what, over) => {
    tasks = [task(over)];
    await expect(ports().refusal([CHAT])).resolves.toMatchObject({
      code: 'chat_leads_task',
      message: expect.stringContaining('“Invoice migration”'),
    });
    for (const status of ['done', 'canceled'] as const) {
      tasks = [task({ ...over, status })];
      await expect(ports().refusal([CHAT])).resolves.toBeUndefined();
    }
  });

  test('stays while an agent lives in it, and names the agent', async () => {
    services.orbit = () => ({
      livesIn: (id) => (id === CHAT ? 'Night watch' : undefined),
    });
    await expect(ports().refusal([CHAT])).resolves.toMatchObject({
      code: 'chat_in_orbit',
      message: 'Night watch lives in this chat. Remove it from Orbit first.',
    });
    await expect(ports().refusal(['other'])).resolves.toBeUndefined();
  });

  test('stays when a record that must be asked cannot be read', async () => {
    services.orbit = () => ({
      livesIn: () => {
        throw new Error('The Orbit file is damaged.');
      },
    });
    await expect(ports().refusal([CHAT])).rejects.toThrow('damaged');
    for (const missing of ['tasks', 'orbit'] as const) {
      const working = services[missing];
      services[missing] = () => undefined;
      await expect(ports().refusal([CHAT])).rejects.toMatchObject({
        code: 'chat_unreadable',
      });
      services[missing] = working as never;
    }
  });
});

describe('what the question names', () => {
  test('counts shared answers and names separate copies, by every Session', async () => {
    const asked: string[][] = [];
    services.sharedAnswers = (ids) => asked.push([...ids]) && 2;
    services.separateCopies = async (ids) => {
      asked.push([...ids]);
      return [{ path: '/work/copy', uncommittedChanges: true }];
    };
    expect(await ports().touched([CHAT], [PART, CHAT])).toEqual({
      automations: [],
      closedTasks: [],
      sharedAnswers: 2,
      separateCopies: [{ path: '/work/copy', uncommittedChanges: true }],
    });
    expect(asked).toEqual([
      [PART, CHAT],
      [PART, CHAT],
    ]);
  });

  test('leaves out what cannot be read, instead of saying there is none', async () => {
    services.sharedAnswers = () => {
      throw new Error('The file is damaged.');
    };
    services.separateCopies = async () => {
      throw new Error('The chat cannot be read.');
    };
    expect(await ports().touched([CHAT], [CHAT])).toEqual({
      automations: [],
      closedTasks: [],
    });
  });
});

describe('work on other Stations', () => {
  test('is named with what each Station says, and one that does not answer is unknown', async () => {
    let asked: readonly string[] = [];
    services.workElsewhere = () => (ids) => {
      asked = ids;
      return [
        { station: 'Office', isWorking: async () => true },
        { station: 'Studio', isWorking: async () => false },
        {
          station: 'Old one',
          isWorking: async () => {
            throw new Error('No longer paired');
          },
        },
      ];
    };
    await expect(ports().workElsewhere([CHAT])).resolves.toEqual([
      { station: 'Office', state: 'working' },
      { station: 'Studio', state: 'ended' },
      { station: 'Old one', state: 'unknown' },
    ]);
    expect(asked).toEqual([CHAT]);
  });

  test('a Station that never answers holds nobody up for long', async () => {
    vi.useFakeTimers();
    try {
      services.workElsewhere = () => () => [
        { station: 'Asleep', isWorking: () => new Promise(() => {}) },
      ];
      const answer = ports().workElsewhere([CHAT]);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(answer).resolves.toEqual([
        { station: 'Asleep', state: 'unknown' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('keeps the chat when Station cannot tell what was handed off', async () => {
    services.workElsewhere = () => undefined;
    await expect(ports().workElsewhere([CHAT])).rejects.toMatchObject({
      code: 'chat_unreadable',
    });
  });
});

describe('automations that run in the chat', () => {
  test('are written down before the first is paused, and only the ones that were on', async () => {
    jobs = [
      job('digest', CHAT),
      job('report', CHAT),
      job('off', CHAT, false),
      job('elsewhere', 'claude:9'),
    ];
    await ports().pauseAutomations([CHAT], (ids) =>
      log.push(`remember ${ids.join()}`),
    );
    expect(log).toEqual([
      'remember id-digest,id-report',
      'off digest',
      'off report',
    ]);
    log = [];
    await ports().resumeAutomations(['id-digest', 'id-report', 'id-gone']);
    expect(log).toEqual(['on digest', 'on report']);
    // Asked again, nothing is left to do.
    log = [];
    await ports().resumeAutomations(['id-digest', 'id-report']);
    expect(log).toEqual([]);
  });

  test('one that began just before the pause keeps the chat, by the name a person gave it', async () => {
    jobs = [job('digest', CHAT)];
    const working = services.scheduler()!;
    services.scheduler = () => ({
      ...working,
      disableJob: async (name, entry) => {
        running = ['digest'];
        await working.disableJob(name, entry);
      },
    });
    await expect(
      ports().pauseAutomations([CHAT], () => {}),
    ).rejects.toMatchObject({
      code: 'chat_automation_running',
      message: expect.stringContaining('“The digest”'),
    });
  });

  test('a run elsewhere, or no automation at all, holds nothing up', async () => {
    jobs = [job('elsewhere', 'claude:9')];
    running = ['elsewhere'];
    await ports().pauseAutomations([CHAT], () => log.push('remember'));
    expect(log).toEqual([]);
  });
});

test('clears the marks only together with the notifications', async () => {
  await ports().clearRecords([PART, CHAT]);
  expect(log).toEqual([
    `notifications ${PART},${CHAT}`,
    `marks ${PART},${CHAT}`,
  ]);
  services.marks = () => undefined;
  log = [];
  await expect(ports().clearRecords([CHAT])).rejects.toThrow();
  expect(log).toEqual([]);
});

test('one place that cannot be cleared does not keep the others, and is reported', async () => {
  services.notifications = () => ({
    clearForSessions: async () => {
      throw new Error('The file is damaged.');
    },
  });
  await expect(ports().clearRecords([CHAT])).rejects.toThrow('damaged');
  expect(log).toEqual([`marks ${CHAT}`]);
});

test('finds an older chat kept as a file, and never leaves its folder', async () => {
  const folder = join(
    services.homeDir,
    'agents',
    'writer',
    'memory',
    'conversations',
  );
  expect(await ports().keptAsFile('file-writer-1')).toBe(false);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'file-writer-1.json'), '{}');
  writeFileSync(join(services.homeDir, 'secret.json'), '{}');
  expect(await ports().keptAsFile('file-writer-1')).toBe(true);
  expect(await ports().keptAsFile('file-writer-2')).toBe(false);
  expect(await ports().keptAsFile('../../../../secret')).toBe(false);
});
