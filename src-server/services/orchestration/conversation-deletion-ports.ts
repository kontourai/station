/**
 * What a chat's deletion asks and tells the stores beside the event store.
 *
 * Everything here is asked fresh, at the moment of the delete. The services
 * are looked up then too: they are created after orchestration. One that is
 * missing or cannot be read keeps the chat; it is never taken for "nothing
 * depends on it".
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationDeletionPreview } from '@kontourai/station-contracts/orchestration';
import {
  automationTargetConversationId,
  type SchedulerJob,
  type SchedulerLogEntry,
} from '@kontourai/station-contracts/scheduler';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  type ConversationDeletionPorts,
  ConversationDeletionRefusedError,
} from './conversation-deletion.js';
import { taskLeadPlacementCurrent } from './task-question-wake.js';

/** A Task as its store holds it; a start that is reserved names its Sessions. */
type LedTask = Pick<TaskRecord, 'title' | 'status' | 'sessionId'> & {
  dispatchReservation?: { sessionId: string; priorSessionId?: string };
};

export interface ConversationDeletionServices {
  tasks(): { listTasks(): readonly LedTask[] } | undefined;
  orbit(): { livesIn(conversationId: string): string | undefined } | undefined;
  scheduler():
    | {
        listBuiltinJobs(): Promise<SchedulerJob[]>;
        /** Runs that are claimed and not finished, waiting ones included. */
        listRunningRuns(): Promise<Pick<SchedulerLogEntry, 'job'>[]>;
        enableJob(name: string, job: SchedulerJob): Promise<void>;
        disableJob(name: string, job: SchedulerJob): Promise<void>;
      }
    | undefined;
  notifications():
    | { clearForSessions(ids: readonly string[]): Promise<void> }
    | undefined;
  /** What chats handed to other Stations, each with a way to ask about it. */
  workElsewhere():
    | ((conversationIds: readonly string[]) => readonly {
        station: string;
        isWorking(): Promise<boolean>;
      }[])
    | undefined;
  /**
   * The files beside the database: marks, ratings, shared answers, proposed
   * changes, links and assessments. Each drops what names one of these ids.
   */
  marks():
    | readonly { forget(ids: readonly string[]): void | Promise<void> }[]
    | undefined;
  /** Links to answers of these Sessions that still work. */
  sharedAnswers(sessionIds: readonly string[]): number;
  /** The copies of a repository these Sessions got for themselves. */
  separateCopies(
    sessionIds: readonly string[],
  ): Promise<NonNullable<ConversationDeletionPreview['separateCopies']>>;
  monitoringLog():
    | { forget(ids: readonly string[]): Promise<void> }
    | undefined;
  conversationOf(sessionId: string): string;
  /**
   * Whether Station copies other tools' chats of this Project now, or those
   * of folders in no Project. Throws when it cannot tell.
   */
  copyingChats(projectSlug: string | undefined): boolean | Promise<boolean>;
  /** The Station's own data folder. */
  homeDir: string;
}

/** How long another Station may take to say whether it still works. */
const OTHER_STATION_MS = 5_000;

const known = <T>(service: T | undefined, what: string): T => {
  if (service === undefined)
    throw new ConversationDeletionRefusedError(
      'chat_unreadable',
      `Station can’t check ${what} right now. Try again in a moment.`,
    );
  return service;
};

const ifKnown = <T>(read: () => Promise<T>): Promise<T | undefined> =>
  read().catch(() => undefined);

/** The open Task this chat leads, or will when a start that is reserved ends. */
function ledTask(
  tasks: readonly LedTask[],
  conversationId: string,
  conversationOf: (sessionId: string) => string,
): LedTask | undefined {
  return tasks.find(
    (task) =>
      taskLeadPlacementCurrent(task, conversationId, conversationOf) ||
      (task.status !== 'done' &&
        task.status !== 'canceled' &&
        [
          task.dispatchReservation?.sessionId,
          // A start that fails gives the Task back to the lead before it.
          task.dispatchReservation?.priorSessionId,
        ].some((id) => id && conversationOf(id) === conversationId)),
  );
}

const runsIn = (conversationIds: readonly string[]) => (job: SchedulerJob) => {
  const target = automationTargetConversationId(job.target);
  return target !== undefined && conversationIds.includes(target);
};
const nameOf = (job: SchedulerJob) => job.displayName ?? job.name;
/** The id a job keeps through a rename, or its name where it has none. */
const idOf = (job: SchedulerJob) => job.unattendedPrincipal?.jobId ?? job.name;

async function runningNow(
  scheduler: Pick<
    NonNullable<ReturnType<ConversationDeletionServices['scheduler']>>,
    'listRunningRuns'
  >,
  jobs: readonly SchedulerJob[],
): Promise<ConversationDeletionRefusedError | undefined> {
  if (jobs.length === 0) return undefined;
  const running = new Set(
    (await scheduler.listRunningRuns()).map((run) => run.job),
  );
  const busy = jobs.find((job) => running.has(job.name));
  return (
    busy &&
    new ConversationDeletionRefusedError(
      'chat_automation_running',
      `The automation “${nameOf(busy)}” is running in this chat. Wait for it to finish.`,
    )
  );
}

/** Does each one, also after another failed, and then reports a failure. */
export async function eachDespiteFailures(
  work: Iterable<() => unknown>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const one of work)
    try {
      await one();
    } catch (error) {
      failures.push(error);
    }
  if (failures.length) throw failures[0];
}

export function createConversationDeletionPorts(
  bound: () => ConversationDeletionServices | undefined,
): ConversationDeletionPorts {
  const all = () => known(bound(), 'what depends on this chat');
  return {
    async refusal(conversationIds) {
      const services = all();
      const tasks = known(services.tasks(), 'your Tasks').listTasks();
      const orbit = known(services.orbit(), 'Orbit');
      for (const id of conversationIds) {
        const task = ledTask(tasks, id, services.conversationOf);
        if (task)
          return new ConversationDeletionRefusedError(
            'chat_leads_task',
            `This chat leads the Task “${task.title}”. Mark the Task done or canceled first.`,
          );
        const agent = orbit.livesIn(id);
        if (agent !== undefined)
          return new ConversationDeletionRefusedError(
            'chat_in_orbit',
            `${agent} lives in this chat. Remove it from Orbit first.`,
          );
      }
      return undefined;
    },

    async workElsewhere(conversationIds) {
      const handedOff = known(
        all().workElsewhere(),
        'what other Stations do for this chat',
      )(conversationIds);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tooLate = new Promise<'unknown'>((resolve) => {
        timer = setTimeout(() => resolve('unknown'), OTHER_STATION_MS);
      });
      try {
        return await Promise.all(
          handedOff.map(async ({ station, isWorking }) => ({
            station,
            state: await Promise.race([
              isWorking().then(
                (working) =>
                  working ? ('working' as const) : ('ended' as const),
                () => 'unknown' as const,
              ),
              tooLate,
            ]),
          })),
        );
      } finally {
        clearTimeout(timer);
      }
    },

    async touched(conversationIds, sessionIds) {
      const services = all();
      // Neither keeps the chat, so one that can't be read is only not named.
      const [sharedAnswers, separateCopies] = await Promise.all([
        ifKnown(async () => services.sharedAnswers(sessionIds)),
        ifKnown(() => services.separateCopies(sessionIds)),
      ]);
      const tasks = known(services.tasks(), 'your Tasks').listTasks();
      const jobs = await known(
        services.scheduler(),
        'your automations',
      ).listBuiltinJobs();
      return {
        automations: jobs
          .filter(runsIn(conversationIds))
          .filter(({ enabled }) => enabled)
          .map(nameOf),
        closedTasks: tasks
          .filter(
            ({ status, sessionId }) =>
              (status === 'done' || status === 'canceled') &&
              sessionId &&
              conversationIds.includes(services.conversationOf(sessionId)),
          )
          .map(({ title }) => title),
        ...(sharedAnswers === undefined ? {} : { sharedAnswers }),
        ...(separateCopies === undefined ? {} : { separateCopies }),
      };
    },

    async pauseAutomations(conversationIds, remember) {
      const scheduler = known(all().scheduler(), 'your automations');
      const here = (await scheduler.listBuiltinJobs()).filter(
        runsIn(conversationIds),
      );
      if (!here.length) return;
      const enabled = here.filter((job) => job.enabled);
      remember(enabled.map(idOf));
      for (const job of enabled) await scheduler.disableJob(job.name, job);
      // After the pause: one that was claimed meanwhile is seen here.
      const busy = await runningNow(scheduler, here);
      if (busy) throw busy;
    },

    async resumeAutomations(automationIds) {
      const scheduler = known(all().scheduler(), 'your automations');
      const wanted = new Set(automationIds);
      // One deleted meanwhile is not there; one turned on again is left.
      for (const job of await scheduler.listBuiltinJobs())
        if (wanted.has(idOf(job)) && !job.enabled)
          await scheduler.enableJob(job.name, job);
    },

    async clearRecords(ids) {
      const services = all();
      const marks = known(services.marks(), 'its marks');
      const notifications = known(
        services.notifications(),
        'its notifications',
      );
      // One damaged file must not keep the chat's words in all the others.
      await eachDespiteFailures([
        () => notifications.clearForSessions(ids),
        ...marks.map((store) => () => store.forget(ids)),
      ]);
    },

    async clearMonitoringLog(ids) {
      await known(all().monitoringLog(), 'its monitoring log').forget(ids);
    },

    async keptAsFile(conversationId) {
      // The id becomes a file name here, so only a plain one is looked up.
      if (!/^[\w][\w.:-]*$/.test(conversationId)) return false;
      const agents = join(all().homeDir, 'agents');
      return (
        existsSync(agents) &&
        readdirSync(agents, { withFileTypes: true }).some(
          (agent) =>
            agent.isDirectory() &&
            existsSync(
              join(
                agents,
                agent.name,
                'memory',
                'conversations',
                `${conversationId}.json`,
              ),
            ),
        )
      );
    },
  };
}
