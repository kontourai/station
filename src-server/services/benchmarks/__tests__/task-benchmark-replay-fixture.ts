/**
 * #6583 replay fixture: a real repository whose done Task has its own
 * worktree record and a finished branch, the first slice's real export of
 * that Task's case, a real `OrchestrationService` over a real `EventStore`,
 * and deterministic fake engines. Only the engines are fake: each records
 * what it was started with and sent, writes one file into the folder it was
 * started in, and reports a scripted model, cost and tokens (or none).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import { PROJECT_SESSION_CONTEXT_VERSION } from '@kontourai/station-contracts/project-session-context';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type {
  TaskBenchmarkFile,
  TaskBenchmarkStartingPoint,
} from '@kontourai/station-contracts/task-benchmark';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { vi } from 'vitest';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
} from '../../../providers/adapter-shape.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import {
  type OpenFactoryBenchmark,
  renderOpenFactoryBenchmark,
} from '../open-factory-benchmark.js';
import { taskBenchmarkExport } from '../task-benchmark-case.js';
import { resolveTaskBenchmarkStartingPoint } from '../task-benchmark-source.js';

export const CREATED = '2026-12-01T00:00:00.000Z';
export const PROMPT = 'Make concurrent retries record exactly one charge.';
export const CRITERIA =
  'CRITERIA-MARKER: a second retry within the window records no new charge.';
export const PROJECT_MEMORY =
  'PROJECT-MEMORY-MARKER: the finished fix lives in retry.ts.';

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    {
      cwd,
      windowsHide: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    },
  ).trim();
}

export interface ScriptedTurn {
  reportedModel?: string;
  costUsd?: number;
  promptTokens?: number;
  completionTokens?: number;
  /** End the turn with this instead of completing it. */
  end?: 'turn.aborted' | 'runtime.error';
  /** Never end the turn. */
  hang?: boolean;
}

/** A deterministic engine. One instance per engine id. */
export class ReplayEngine implements ProviderAdapterShape {
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly starts: ProviderSessionStartInput[] = [];
  readonly turns: ProviderSendTurnInput[] = [];
  readonly stopped: string[] = [];
  readonly metadata: ProviderAdapterMetadata;
  private readonly sessions = new Map<string, ProviderSession>();
  /** Report a different folder than the one it was started in. */
  misreportFolder = false;

  constructor(
    readonly provider: 'claude' | 'codex',
    readonly models: string[],
    public script: ScriptedTurn = {},
  ) {
    this.metadata = {
      displayName: provider === 'claude' ? 'Claude Code' : 'Codex',
      description: 'deterministic benchmark test engine',
      capabilities: ['agent-runtime'],
      engineId: engineId(provider),
      builtin: true,
      modelLaunch: {
        defaultAtStart: 'engine-selected',
        omissionAtResume: 'engine-selected',
        omissionPerTurn: 'engine-selected',
        overrideAtStart: true,
        overrideAtResume: true,
        overridePerTurn: true,
      },
    };
  }

  async listModels() {
    return this.models.map((id) => ({ id, name: id, originalId: id }));
  }

  async startSession(input: ProviderSessionStartInput) {
    this.starts.push(input);
    const now = new Date().toISOString();
    const cwd = this.misreportFolder ? '/elsewhere' : input.cwd;
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      ...(input.modelId ? { model: input.modelId } : {}),
      ...(cwd ? { cwd } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    this.events.push({
      eventId: `${input.threadId}:started`,
      method: 'session.started',
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      createdAt: now,
      initialState: 'created',
      metadata: { ...input.metadata },
    } as CanonicalRuntimeEvent);
    return session;
  }

  async sendTurn(input: ProviderSendTurnInput) {
    this.turns.push(input);
    const turnId = `${this.provider}-turn-${this.turns.length}`;
    const cwd = this.sessions.get(input.threadId)?.cwd;
    const base = {
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      createdAt: new Date().toISOString(),
    } as const;
    this.events.push({
      ...base,
      eventId: `${turnId}:started`,
      method: 'turn.started',
      prompt: input.input,
    } as CanonicalRuntimeEvent);
    const script = this.script;
    setTimeout(() => {
      if (script.hang) return;
      if (cwd && cwd !== '/elsewhere')
        writeFileSync(join(cwd, `answer-${this.provider}.txt`), 'one charge\n');
      if (script.promptTokens !== undefined || script.costUsd !== undefined)
        this.events.push({
          ...base,
          eventId: `${turnId}:usage`,
          method: 'token-usage.updated',
          ...(script.promptTokens !== undefined
            ? {
                promptTokens: script.promptTokens,
                completionTokens: script.completionTokens ?? 0,
                totalTokens:
                  script.promptTokens + (script.completionTokens ?? 0),
              }
            : {}),
          ...(script.costUsd !== undefined
            ? { reportedCostUsd: script.costUsd }
            : {}),
        } as CanonicalRuntimeEvent);
      if (script.end === 'turn.aborted')
        this.events.push({
          ...base,
          eventId: `${turnId}:aborted`,
          method: 'turn.aborted',
          reason: 'scripted',
        } as CanonicalRuntimeEvent);
      else if (script.end === 'runtime.error')
        this.events.push({
          ...base,
          eventId: `${turnId}:error`,
          method: 'runtime.error',
          severity: 'error',
          message: 'scripted engine failure',
        } as CanonicalRuntimeEvent);
      else
        this.events.push({
          ...base,
          eventId: `${turnId}:completed`,
          method: 'turn.completed',
          finishReason: 'stop',
          outputText: 'Done.',
          ...(script.reportedModel
            ? { metadata: { reportedModel: script.reportedModel } }
            : {}),
        } as CanonicalRuntimeEvent);
    }, 5).unref?.();
    return { threadId: input.threadId, turnId };
  }

  readonly interruptTurn = vi.fn(async () => ({
    outcome: 'no-active-turn' as const,
  }));
  readonly steerTurn = vi.fn(async () => undefined);
  readonly respondToRequest = vi.fn(async () => undefined);
  async listSessions() {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string) {
    return this.sessions.has(threadId);
  }
  async discardSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async stopSession(threadId: string) {
    this.stopped.push(threadId);
    this.sessions.delete(threadId);
  }
  async stopAll() {
    this.sessions.clear();
  }
  async getPrerequisites() {
    return [];
  }
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
}

export interface ReplayWorld {
  home: string;
  repo: string;
  base: string;
  finished: string;
  task: TaskRecord;
  worktree: WorktreeSessionMetadata;
  service: OrchestrationService;
  eventStore: EventStore;
  claude: ReplayEngine;
  codex: ReplayEngine;
  startingPoint: () => Promise<TaskBenchmarkStartingPoint>;
  /** The Task's own reviewed export: suite.yaml with `baseline`, one task. */
  exportedFiles: () => Promise<{ name: string; content: string }[]>;
  close(): Promise<void>;
}

/** Renders a benchmark the codec writes, for cases the export cannot make. */
export function renderedFiles(
  benchmark: OpenFactoryBenchmark,
): { name: string; content: string }[] {
  return renderOpenFactoryBenchmark(benchmark).map(
    (file: TaskBenchmarkFile) => ({ name: file.path, content: file.content }),
  );
}

export async function replayWorld(
  makeTempDir: (prefix: string) => string,
): Promise<ReplayWorld> {
  const home = realpathSync(makeTempDir('task-benchmark-replay-home-'));
  const parent = realpathSync(makeTempDir('task-benchmark-replay-repo-'));
  const repo = join(parent, 'widgets');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '--initial-branch=main');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'README.md'), 'start\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '--quiet', '-m', 'start');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', base);
  // The Task's own worktree, with its finished work on its branch.
  const taskPath = join(parent, 'widgets-worktrees', 'task-task-1');
  git(
    repo,
    'worktree',
    'add',
    '--quiet',
    '-b',
    'station/task/task-task-1',
    taskPath,
    base,
  );
  writeFileSync(join(taskPath, 'retry.ts'), 'export const fixed = true;\n');
  git(taskPath, 'add', 'retry.ts');
  git(taskPath, 'commit', '--quiet', '-m', 'the finished work');
  const finished = git(taskPath, 'rev-parse', 'HEAD');
  const worktree: WorktreeSessionMetadata = {
    mode: 'worktree',
    repoPath: repo,
    path: taskPath,
    branch: 'station/task/task-task-1',
    baseRef: 'origin/main',
    baseCommit: base,
    cleanupPolicy: 'preserve',
    preserveOnFailure: true,
    createdAt: CREATED,
    owner: { kind: 'task', taskId: 'task-1' },
  };
  const task: TaskRecord = {
    id: 'task-1',
    projectId: 'project-1',
    title: 'Fix the retry bug',
    description: PROMPT,
    priority: 'normal',
    status: 'done',
    createdBy: 'user',
    createdAt: CREATED,
    updatedAt: CREATED,
  };
  const eventStore = new EventStore(join(home, 'orchestration.sqlite'));
  const claude = new ReplayEngine('claude', ['claude-a', 'claude-b'], {
    reportedModel: 'claude-a',
    costUsd: 0.42,
    promptTokens: 1200,
    completionTokens: 300,
  });
  const codex = new ReplayEngine('codex', ['codex-a'], {});
  const engines = [claude, codex];
  const service = new OrchestrationService({
    adapterRegistry: {
      register() {},
      get: (provider: string) =>
        engines.find((engine) => engine.provider === provider),
      list: () => engines,
    },
    eventBus: new EventBus(),
    eventStore,
    logger: { debug: vi.fn(), warn: vi.fn() },
    listProjects: () => [
      { slug: 'widgets', id: 'project-1', workingDirectory: repo },
    ],
    // Every Session started in this Project would otherwise carry this.
    projectSessionContext: {
      resolve: async (projectSlug: string) => ({
        version: PROJECT_SESSION_CONTEXT_VERSION,
        projectSlug,
        text: PROJECT_MEMORY,
        memory: { entries: 1, approxTokens: 12 },
      }),
    },
  });
  const startingPoint = () =>
    resolveTaskBenchmarkStartingPoint({ worktree, recordUnreadable: false });
  return {
    home,
    repo,
    base,
    finished,
    task,
    worktree,
    service,
    eventStore,
    claude,
    codex,
    startingPoint,
    exportedFiles: async () => {
      const outcome = taskBenchmarkExport({
        request: {
          taskCreatedAt: CREATED,
          suiteName: 'Retry bug',
          suiteSlug: 'retry-bug',
          taskSlug: 'fix-retry',
          description: '',
          title: 'Fix the retry bug',
          prompt: PROMPT,
          successCriteria: CRITERIA,
          tags: [],
          includeStartingRef: true,
        },
        startingPoint: await startingPoint(),
        localRoots: [home, repo],
        now: new Date('2026-12-16T12:00:00.000Z'),
      });
      if (outcome.kind !== 'ok') throw new Error('export failed');
      return outcome.view.files.map((file) => ({
        name: file.path,
        content: file.content,
      }));
    },
    close: async () => {
      await service.shutdown();
      eventStore.close();
    },
  };
}
