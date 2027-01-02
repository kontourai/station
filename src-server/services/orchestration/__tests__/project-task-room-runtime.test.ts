import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { HomeTransferClosingSeal } from '@kontourai/station-contracts/cloud-move';
import type {
  ProjectTaskRoomAuthority,
  ProjectTaskRoomGrant,
  ProjectTaskRoomGrantKind,
} from '@kontourai/station-contracts/project-task-room';
import { PROJECT_TASK_ROOM_LIVE_HEARTBEAT_INTERVAL_MS } from '@kontourai/station-contracts/project-task-room-browser';
import type {
  TaskDispatchResult,
  TaskRecord,
} from '@kontourai/station-contracts/task-graph';
import { isSharedResultRef } from '@kontourai/station-contracts/task-room-work';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  DEFAULT_LIVE_WORK_BOUNDS,
  type LiveWorkRecoveryState,
  LiveWorkSession,
} from '../../../domain/live-work-session.js';
import { SharedWorkingState } from '../../../domain/shared-working-state.js';
import type { Logger } from '../../../utils/logger.js';
import {
  type TaskChanges,
  TaskGraphService,
} from '../../projects/task-graph-service.js';
import { TaskRoomWorkModule } from '../../projects/task-room-work-module.js';
import { EventStore } from '../event-store.js';
import { projectTaskRoomDocumentId } from '../project-task-room-document-id.js';
import { projectTaskRoomChannelId } from '../project-task-room-history.js';
import type { ReplicaOutcome } from '../project-task-room-replica.js';
import {
  canCollectLiveActivityRoom,
  LIVE_ACTIVITY_MAX_ROOM_SCAN,
  orderedLiveActivityEntries,
  type ProjectTaskRoomRequestAuthority,
  ProjectTaskRoomRuntime,
} from '../project-task-room-runtime.js';
import type { SharedTaskRoomTurn } from '../shared-task-room-turn.js';

const { warnings } = vi.hoisted(() => ({ warnings: vi.fn<Logger['warn']>() }));
vi.mock('../../../utils/logger.js', () => ({
  createLogger: (): Pick<Logger, 'warn'> => ({ warn: warnings }),
}));

const task = {
  id: 'task-1',
  projectId: 'project-1',
  title: 'Room task',
  description: '',
  priority: 'normal',
  status: 'ready',
  createdBy: 'operator',
  createdAt: '2026-08-20T00:00:00.000Z',
  updatedAt: '2026-08-20T00:00:00.000Z',
} as const;

test('browser heartbeat cadence remains comfortably below live TTL', () => {
  expect(PROJECT_TASK_ROOM_LIVE_HEARTBEAT_INTERVAL_MS * 3).toBeLessThanOrEqual(
    DEFAULT_LIVE_WORK_BOUNDS.ttlMs,
  );
});

const makeTempDir = trackTempDirs();
const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test('a source room seal refuses writes from an independently running old process', {
  timeout: 90000,
}, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'station-source-process-'));
  directories.push(directory);
  const path = join(directory, 'orchestration.sqlite');
  const scope = {
    projectId: 'source-project',
    projectSlug: 'source-project',
    taskId: 'source-task',
  };
  const childSource = `
    import { EventStore } from './src-server/services/orchestration/event-store.ts';
    const scope = ${JSON.stringify(scope)};
    const grant = capability => Object.freeze({schemaVersion:'station.project-task-room-grant/v1',capability,opaqueToken:'test'});
    const store = new EventStore(process.argv[1]);
    const room = store.createProjectTaskRoomHistory({capabilities:{resolve:async({required})=>({kind:'granted',receipt:{
      receiptId:'process-test-'+required,capability:required,scope,
      principal:{kind:'operator',operatorId:'operator',deviceId:'device'},policyRevision:'process-test'
    }})}});
    const append = id => room.append({grant:grant('message-write'),intent:{proposalId:id,
      occurredAt:'2026-09-05T00:00:00.000Z',body:{kind:'human-message',text:id}}});
    await room.open({grant:grant('discover')});
    const first = await append('before-seal');
    let sequence = Promise.resolve();
    process.on('message', message => { sequence=sequence.then(async()=>{
      if(message==='close') { await room.close(); store.close(); process.disconnect(); return; }
      const result=await append(message);
      process.send({kind:result.kind,pid:process.pid});
    }); });
    process.send({kind:first.kind,pid:process.pid});
  `;
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', childSource, path],
    {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    },
  );
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-4096);
  });
  const messages: unknown[] = [];
  let deliver: ((value: unknown) => void) | undefined;
  child.on('message', (value) => {
    if (deliver) {
      const next = deliver;
      deliver = undefined;
      next(value);
    } else messages.push(value);
  });
  const exited = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  );
  /** Its first message says that it is up, however long its start took. */
  const ready = () =>
    Promise.race([
      new Promise<unknown>((resolve) => {
        if (messages.length) resolve(messages.shift());
        else deliver = resolve;
      }),
      exited.then(() => {
        throw new Error(`The old process ended early: ${stderr}`);
      }),
    ]);
  const next = () =>
    new Promise<unknown>((resolve, reject) => {
      if (messages.length) {
        resolve(messages.shift());
        return;
      }
      const timer = setTimeout(() => {
        deliver = undefined;
        reject(new Error(`Child response missing: ${stderr}`));
      }, 10000);
      deliver = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
    });
  let store: EventStore | undefined;
  let room: ReturnType<EventStore['createProjectTaskRoomHistory']> | undefined;
  try {
    expect(await ready()).toEqual({ kind: 'committed', pid: child.pid });
    expect(child.pid).not.toBe(process.pid);
    store = new EventStore(path);
    room = store.createProjectTaskRoomHistory({
      capabilities: {
        resolve: async ({ required }) => ({
          kind: 'granted',
          receipt: {
            receiptId: `process-test-${required}`,
            capability: required,
            scope,
            principal: {
              kind: 'operator',
              operatorId: 'operator',
              deviceId: 'device',
            },
            policyRevision: 'process-test',
          },
        }),
      },
    });
    const grant = <K extends ProjectTaskRoomGrantKind>(capability: K) =>
      Object.freeze({
        schemaVersion: 'station.project-task-room-grant/v1',
        capability,
        opaqueToken: 'test',
      }) as ProjectTaskRoomGrant<K>;
    expect(
      await room.sealSource({
        grant: grant('home-transfer'),
        operationId: 'cross-process-transfer',
        sourceHomeRef: 'source',
        targetHomeRef: 'target',
      }),
    ).toMatchObject({
      kind: 'sealed',
      seal: { checkpoint: { throughSeq: 1 } },
    });
    child.send('after-seal');
    expect(await next()).toEqual({ kind: 'denied', pid: child.pid });
    child.send('second-attempt');
    expect(await next()).toEqual({ kind: 'denied', pid: child.pid });
    expect(await room.read({ grant: grant('history-read') })).toMatchObject({
      kind: 'available',
      records: [{ body: { text: 'before-seal' } }],
    });
  } finally {
    if (child.connected) child.send('close');
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(kill);
    await room?.close();
    store?.close();
  }
});

function hardExitRoomRuntime(
  path: string,
  phase: 'prepared' | 'post-commit' | 'mixed-prepared',
) {
  const eventStoreModule = new URL('../event-store.ts', import.meta.url).href;
  const runtimeModule = new URL(
    '../project-task-room-runtime.ts',
    import.meta.url,
  ).href;
  const source = `
    import { EventStore } from ${JSON.stringify(eventStoreModule)};
    import { ProjectTaskRoomRuntime } from ${JSON.stringify(runtimeModule)};
    const task={id:'task-1',projectId:'project-1',title:'Room task',description:'',priority:'normal',status:'ready',createdBy:'operator',createdAt:'2026-08-20T00:00:00.000Z',updatedAt:'2026-08-20T00:00:00.000Z'};
    const phase=process.argv[2];
    const store=new EventStore(process.argv[1]);
    const backing=store.createProjectTaskRoomWorkingState();
    const working={...backing,recovery:async(input)=>{
      const state=input?.value?.state;
      const result=await backing.recovery(input);
      if((phase==='prepared'||phase==='mixed-prepared')&&state?.pending?.some((item)=>item?.intent?.kind==='announce'&&!input?.value?.armedIntentIds?.includes(item?.intent?.intentId))&&(phase!=='mixed-prepared'||input?.value?.authorities?.some((item)=>item?.principal?.deviceId==='device-2'))) process.exit(88);
      if(phase==='post-commit'&&state?.terminal?.some((item)=>item?.intent?.kind==='announce'&&item?.result==='committed')) process.exit(86);
      return result;
    }};
    const runtime=new ProjectTaskRoomRuntime({
      taskGraph:{readTaskView:(id)=>id===task.id?task:null},
      projectForId:(id)=>id===task.projectId?{id,slug:'project'}:undefined,
      history:(authority)=>store.createProjectTaskRoomHistory({capabilities:authority.capabilities,agents:authority.agents}),
      working,
      requestAuthority:{resolve:async(request)=>{const deviceId=request.headers.get('x-room-device')??'device-1';return {kind:'granted',operatorId:'operator-1',deviceId,policyRevision:'pairing-v1'}}},
    });
    const first=new Request('http://station',{headers:{'x-room-device':'device-1'}});
    await runtime.discover({taskId:task.id,request:first});
    await runtime.live({taskId:task.id,request:first,command:'join'});
    await runtime.live({taskId:task.id,request:first,command:'announce'});
    if(phase==='mixed-prepared'){
      const second=new Request('http://station',{headers:{'x-room-device':'device-2'}});
      await runtime.live({taskId:task.id,request:second,command:'join'});
      await runtime.live({taskId:task.id,request:second,command:'announce'});
    }
    process.exit(87);
  `;
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', source, path, phase],
    { cwd: process.cwd(), encoding: 'utf8', timeout: 20_000 },
  );
}

function runtimeComposition(
  store: EventStore,
  options: {
    unavailableAfterCommitOnce?: boolean;
    outputFeedbackTargets?: ConstructorParameters<
      typeof ProjectTaskRoomRuntime
    >[0]['outputFeedbackTargets'];
    afterAppend?: () => void;
    appending?: (active: boolean) => void;
    beforeAdmission?: () => void;
    revalidating?: (active: boolean) => void;
    afterLookup?: () => void;
    sharedTurns?: boolean;
    readAgentRequests?: ConstructorParameters<
      typeof ProjectTaskRoomRuntime
    >[0]['readAgentRequests'];
    taskRecord?: TaskRecord;
    requestAuthority?: ProjectTaskRoomRequestAuthority;
    subscribeMembershipChanges?: ConstructorParameters<
      typeof ProjectTaskRoomRuntime
    >[0]['subscribeMembershipChanges'];
    maxRetainedOperations?: number;
    maxWorkingSnapshotBytes?: number;
    responseTimeoutMs?: number;
    readAgentLifecycle?: (input: { sessionId: string }) => Promise<
      | {
          provider: string;
          outcome?: 'completed' | 'failed' | 'cancelled';
        }
      | undefined
    >;
    /** What moving this Task's room answers, instead of moving it. */
    transferOutcome?: ReplicaOutcome;
  } = {},
) {
  const taskRecord = options.taskRecord ?? task;
  let lifecycleAppendChecks = 0;
  const appendOutcomes: string[] = [];
  const working = store.createProjectTaskRoomWorkingState({
    ...(options.maxRetainedOperations
      ? { maxRetainedOperations: options.maxRetainedOperations }
      : {}),
    ...(options.maxWorkingSnapshotBytes
      ? { maxWorkingSnapshotBytes: options.maxWorkingSnapshotBytes }
      : {}),
    ...(options.responseTimeoutMs
      ? { responseTimeoutMs: options.responseTimeoutMs }
      : {}),
  });
  const runtime = new ProjectTaskRoomRuntime({
    ...(options.subscribeMembershipChanges
      ? { subscribeMembershipChanges: options.subscribeMembershipChanges }
      : {}),
    taskGraph: {
      readTaskView: (id) => (id === taskRecord.id ? taskRecord : null),
      ...(options.transferOutcome
        ? {
            by: () =>
              ({
                transferRoom: (_input, transfer) =>
                  transfer({ taskCreatedAt: '', taskDigest: '' }),
              }) as Pick<TaskChanges, 'transferRoom'> as TaskChanges,
          }
        : {}),
    },
    authorOf: () => TEST_AUTHOR,
    projectForId: (id) =>
      id === task.projectId || (options.sharedTurns && id === 'project')
        ? { id, slug: 'project' }
        : undefined,
    ...(options.sharedTurns
      ? { readSharedTaskRoomTurn: store.readSharedTaskRoomTurn.bind(store) }
      : {}),
    history: (authority) => {
      const history = store.createProjectTaskRoomHistory({
        capabilities: {
          resolve: async (input) => {
            if (input.required === 'lifecycle-append')
              lifecycleAppendChecks += 1;
            return authority.capabilities.resolve(input);
          },
        },
        agents: {
          revalidate: async (receipt) => {
            options.revalidating?.(true);
            try {
              return await authority.agents.revalidate(receipt);
            } finally {
              options.revalidating?.(false);
            }
          },
        },
        outputFeedbackTargets: authority.outputFeedbackTargets,
        ...(options.unavailableAfterCommitOnce
          ? { unavailableAfterCommitOnce: true }
          : {}),
      });
      return {
        ...history,
        ...(options.transferOutcome
          ? { transferReplica: async () => options.transferOutcome! }
          : {}),
        findByProposal: async (
          input: Parameters<typeof history.findByProposal>[0],
        ) => {
          const record = await history.findByProposal(input);
          if (record) options.afterLookup?.();
          return record;
        },
        append: async (input: Parameters<typeof history.append>[0]) => {
          const admit = input.admitNewWrite;
          options.appending?.(true);
          const outcome = await history.append(
            admit && options.beforeAdmission
              ? {
                  ...input,
                  admitNewWrite: async () => {
                    options.beforeAdmission?.();
                    return admit();
                  },
                }
              : input,
          );
          options.appending?.(false);
          appendOutcomes.push(outcome.kind);
          options.afterAppend?.();
          return outcome;
        },
      };
    },
    // Isolate explicit delivery from unrelated SQLite file-watch events.
    working: options.sharedTurns
      ? { ...working, watch: () => () => {} }
      : working,
    outputFeedbackTargets: options.outputFeedbackTargets,
    requestAuthority: options.requestAuthority ?? {
      resolve: async () => ({
        kind: 'granted' as const,
        operatorId: 'operator-1',
        deviceId: 'device-1',
        policyRevision: 'pairing-v1',
      }),
    },
    ...(options.readAgentLifecycle
      ? { readAgentLifecycle: options.readAgentLifecycle }
      : {}),
    ...(options.readAgentRequests
      ? { readAgentRequests: options.readAgentRequests }
      : {}),
  });
  return {
    runtime,
    lifecycleAppendChecks: () => lifecycleAppendChecks,
    appendOutcomes: () => appendOutcomes,
  };
}

function fixture(
  options: {
    hosted?: boolean;
    revoked?: boolean;
    receipt?: 'duplicate' | 'missing';
    agentLifecycle?: ConstructorParameters<
      typeof ProjectTaskRoomRuntime
    >[0]['working']['agentLifecycle'];
    revisionEvidence?: ConstructorParameters<
      typeof ProjectTaskRoomRuntime
    >[0]['revisionEvidence'];
    corruptRecovery?: boolean;
    revokeAfterRecoveryCheckpoint?: boolean;
    revokeOnRecoveryWrite?: number;
    beforeRecoveryWrite?: (input: {
      generation: string;
      value: unknown;
    }) => Promise<void>;
    revokeAfterWorkingRead?: boolean;
    failTaskReadAfterWorkingRead?: boolean;
    subscribeMembershipChanges?: ConstructorParameters<
      typeof ProjectTaskRoomRuntime
    >[0]['subscribeMembershipChanges'];
    recoveryValue?: unknown;
    readRecovery?: () => Promise<
      | { kind: 'available'; generation: string; value: unknown }
      | { kind: 'unavailable' }
    >;
    requestAuthority?: ProjectTaskRoomRequestAuthority;
    readSourceSeal?: () => Promise<
      | { kind: 'sealed'; seal: HomeTransferClosingSeal }
      | { kind: 'unsealed' | 'denied' | 'unavailable' }
    >;
  } = {},
) {
  const calls: unknown[] = [];
  const settled: unknown[] = [];
  const recoveryValues: unknown[] = [];
  let recoveryWrites = 0;
  let watches = 0;
  let unwatches = 0;
  let revoked = false;
  let failTaskRead = false;
  const readSourceSeal = options.readSourceSeal
    ? vi.fn(options.readSourceSeal)
    : undefined;
  const room: ProjectTaskRoomAuthority & {
    readSourceSeal?: NonNullable<typeof readSourceSeal>;
  } = {
    open: async () => ({
      kind: 'opened',
      scope: {
        projectId: 'project-1',
        projectSlug: 'project',
        taskId: 'task-1',
      },
      channelId: 'channel-1',
      assurance: 'L0',
    }),
    read: async () => ({
      kind: 'available',
      records: [],
      hasMore: false,
      integrity: 'L0',
      checkpoint: {
        channelId: 'channel-1',
        epoch: 0,
        throughSeq: 0,
        checkpointDigest: 'a'.repeat(64),
        retainedAnchorSeq: 0,
        retainedAnchorDigest: 'b'.repeat(64),
      },
    }),
    append: async (input) => {
      calls.push(input);
      return {
        kind: 'committed',
        receipt: {
          schemaVersion: 'station.project-task-room-append-receipt/v1',
          proposalId: input.intent.proposalId,
          proposalDigest: 'a'.repeat(64),
          envelopeDigest: 'b'.repeat(64),
          coordinate: { channelId: 'channel-1', epoch: 0, seq: 1 },
          checkpoint: {
            channelId: 'channel-1',
            epoch: 0,
            throughSeq: 1,
            checkpointDigest: 'c'.repeat(64),
            retainedAnchorSeq: 0,
            retainedAnchorDigest: 'd'.repeat(64),
          },
          committedAt: '2026-08-20T00:00:00.000Z',
          assurance: 'L0',
        },
      };
    },
    close: async () => ({ kind: 'closed' }),
    ...(readSourceSeal ? { readSourceSeal } : {}),
  };
  const runtime = new ProjectTaskRoomRuntime({
    subscribeMembershipChanges: options.subscribeMembershipChanges,
    taskGraph: {
      readTaskView: (id) => {
        if (failTaskRead)
          throw new Error('Task graph read failed after document read');
        return id === task.id ? task : null;
      },
    },
    projectForId: (id) =>
      id === task.projectId ? { id, slug: 'project' } : undefined,
    history: () => room,
    ...(options.revisionEvidence
      ? { revisionEvidence: options.revisionEvidence }
      : {}),
    working: {
      readRevisionOrdinals: async () => ({ kind: 'unavailable' as const }),
      read: async () => {
        if (options.revokeAfterWorkingRead) revoked = true;
        if (options.failTaskReadAfterWorkingRead) failTaskRead = true;
        return { kind: 'snapshot' as const, revision: 'empty', text: '' };
      },
      settle: async (input) => {
        settled.push(input);
        return {
          kind: 'committed',
          revision: 'next',
          text: 'next',
        };
      },
      receipt: async () =>
        options.receipt === 'duplicate'
          ? { kind: 'duplicate' as const, revision: 'persisted', text: 'hello' }
          : { kind: 'missing' as const },
      readRevisionPublication: async () => ({ kind: 'missing' as const }),
      markRevisionPublication: async () => 'unavailable' as const,
      removeRevisionPublication: async () => 'unavailable' as const,
      recovery: async (input) => {
        recoveryValues.push(input.value);
        recoveryWrites += 1;
        if (options.beforeRecoveryWrite)
          await options.beforeRecoveryWrite(input);
        if (options.revokeAfterRecoveryCheckpoint && recoveryWrites >= 2)
          revoked = true;
        if (
          options.revokeOnRecoveryWrite !== undefined &&
          recoveryWrites >= options.revokeOnRecoveryWrite
        )
          revoked = true;
        return 'stored' as const;
      },
      readRecovery: async () =>
        options.readRecovery
          ? options.readRecovery()
          : options.recoveryValue
            ? {
                kind: 'available' as const,
                generation: 'old-generation',
                value: options.recoveryValue,
              }
            : options.corruptRecovery
              ? {
                  kind: 'available' as const,
                  generation: 'old-generation',
                  value: { malformed: true },
                }
              : { kind: 'unavailable' as const },
      privateSnapshot: async ({ scope }) =>
        new SharedWorkingState({ scope }).snapshot(),
      agentLifecycle: options.agentLifecycle ?? (async () => 'stored' as const),
      readAgentLifecycles: async () => [],
      removeAgentLifecycle: async () => 'removed' as const,
      watch: () => {
        watches += 1;
        return () => {
          unwatches += 1;
        };
      },
      close: async () => {},
    },
    hosted: () => options.hosted === true,
    requestAuthority: options.requestAuthority ?? {
      resolve: async () =>
        options.revoked || revoked
          ? { kind: 'revoked' as const }
          : {
              kind: 'granted' as const,
              operatorId: 'operator-1',
              deviceId: 'device-1',
              policyRevision: 'pairing-v1',
            },
    },
  });
  return {
    runtime,
    calls,
    settled,
    recoveryValues: () => recoveryValues,
    watches: () => watches,
    unwatches: () => unwatches,
    readSourceSeal,
  };
}

describe('ProjectTaskRoomRuntime', () => {
  test.each([
    [
      { kind: 'unavailable', reason: 'unanswered' } as const,
      'Station was too busy to confirm the permission in time',
    ],
    [{ kind: 'unavailable' } as const, 'the room could not be read or written'],
  ])(
    'a move that gives up logs the Task and why: %j',
    async (transferOutcome, reason) => {
      warnings.mockClear();
      const store = new EventStore(
        join(makeTempDir('station-room-move-log-'), 'orchestration.sqlite'),
      );
      const { runtime } = runtimeComposition(store, { transferOutcome });
      try {
        await expect(
          runtime.transferRoomReplica({
            taskId: task.id,
            channelId: projectTaskRoomChannelId({
              projectId: task.projectId,
              projectSlug: 'project',
              taskId: task.id,
            }),
            request: new Request('http://station'),
            replica: { action: 'check' },
            controllerDeviceId: 'device-1',
            environmentId: 'environment-1',
            operationId: 'operation-1',
            sourceHomeRef: 'home-a',
            targetHomeRef: 'home-b',
            current: () => true,
          }),
        ).resolves.toEqual({ kind: 'unavailable' });
        expect(warnings).toHaveBeenCalledWith(
          'A Task could not be moved and stays where it is',
          { taskId: task.id, task: task.title, step: 'check', reason },
        );
      } finally {
        await runtime.close();
        store.close();
      }
    },
  );

  test('a human message bound to an earlier Task incarnation never appends to its replacement', async () => {
    const directory = makeTempDir('station-room-message-incarnation-');
    const path = join(directory, 'orchestration.sqlite');
    const store = new EventStore(path);
    // An append asks for permission several times; the last one decides the
    // commit. The first message shows how many there are.
    let appending = false;
    let checks = 0;
    let checksPerAppend = 0;
    let replacementObserved = false;
    const currentTask: TaskRecord = { ...task, createdBy: 'operator-1' };
    const { runtime } = runtimeComposition(store, {
      taskRecord: currentTask,
      appending: (active) => {
        appending = active;
      },
      requestAuthority: {
        resolve: async () => {
          if (appending && ++checks === checksPerAppend) {
            replacementObserved = true;
            currentTask.createdAt = '2026-09-30T00:00:00.000Z';
          }
          return {
            kind: 'granted',
            operatorId: 'operator-1',
            deviceId: 'device-1',
            policyRevision: 'pairing-v1',
          };
        },
      },
    });
    const request = new Request('http://station');
    try {
      expect((await runtime.discover({ taskId: task.id, request })).kind).toBe(
        'opened',
      );
      const first = await runtime.message({
        taskId: task.id,
        request,
        proposalId: 'message-before-replacement',
        text: 'Original discussion',
        expectedTaskCreatedAt: task.createdAt,
      });
      expect(first.kind).toBe('committed');
      expect(checks).toBeGreaterThan(2);
      checksPerAppend = checks;
      checks = 0;
      const stale = await runtime.message({
        taskId: task.id,
        request,
        proposalId: 'message-after-replacement',
        text: 'Old private draft',
        expectedTaskCreatedAt: task.createdAt,
      });
      expect(replacementObserved).toBe(true);
      expect(stale.kind).toBe('not-found');
      const history = await runtime.history({ taskId: task.id, request });
      expect(history.kind).toBe('available');
      if (history.kind !== 'available')
        throw new Error('Missing real history read');
      expect(history.records).toHaveLength(1);
      expect(history.records[0].body).toMatchObject({
        kind: 'human-message',
        text: 'Original discussion',
      });
    } finally {
      await runtime.close();
      store.close();
    }
  });
  test.each(['heartbeat', 'cadence', 'snapshot'] as const)(
    'concurrent %s cannot arm another request or invalidate its pending announcement',
    async (activity) => {
      let release!: () => void;
      let reached!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const checkpoint = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let holdNext = false;
      let stored:
        | { kind: 'available'; generation: string; value: unknown }
        | undefined;
      const { runtime, recoveryValues } = fixture({
        readRecovery: async () => stored ?? { kind: 'unavailable' },
        beforeRecoveryWrite: async (input) => {
          stored = {
            kind: 'available',
            generation: input.generation,
            value: input.value,
          };
          if (!holdNext) return;
          holdNext = false;
          reached();
          await held;
        },
      });
      const request = new Request('http://station');
      let now = 100;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        await runtime.live({ taskId: task.id, request, command: 'join' });
        now = 200;
        holdNext = true;
        const announced = runtime.live({
          taskId: task.id,
          request,
          command: 'announce',
        });
        await checkpoint;
        const prepared = recoveryValues().at(-1) as {
          state: LiveWorkRecoveryState;
        };
        const intentId = prepared.state.pending.find(
          (item) => item.intent.kind === 'announce',
        )!.intent.intentId;
        now = 201;
        const concurrent =
          activity === 'heartbeat'
            ? runtime.live({ taskId: task.id, request, command: 'heartbeat' })
            : activity === 'cadence'
              ? runtime.subscriptionCadence({ taskId: task.id, request })
              : runtime.subscribe({ taskId: task.id, request, emit: () => {} });
        await new Promise<void>((resolve) => setImmediate(resolve));
        const prematurelyArmed = recoveryValues().some((value) =>
          (value as { armedIntentIds: string[] }).armedIntentIds.includes(
            intentId,
          ),
        );
        release();
        const [announcementResult, concurrentResult] = await Promise.all([
          announced,
          concurrent,
        ]);
        expect(prematurelyArmed).toBe(false);
        expect(announcementResult).toMatchObject({
          kind: 'available',
          result: { outcome: 'updated' },
        });
        if (activity === 'cadence') expect(concurrentResult).toBe(true);
        else
          expect(concurrentResult).toMatchObject({
            kind: activity === 'snapshot' ? 'subscribed' : 'available',
          });
      } finally {
        release();
        await runtime.close();
      }
    },
  );

  test('inspects exact transfer room identity without opening or publishing the room', async () => {
    const inspectionFixture = async (
      mode:
        | 'granted'
        | 'revoked'
        | 'absent'
        | 'changed-principal'
        | 'moved-scope' = 'granted',
      hosted = false,
    ) => {
      const root = mkdtempSync(join(tmpdir(), 'station-room-inspection-'));
      directories.push(root);
      const graph = new TaskGraphService(root, {
        projectService: {
          getProject: (slug) => ({
            id: slug,
            slug,
            name: slug,
            workingDirectory: root,
            createdAt: '2026-09-06T00:00:00.000Z',
            updatedAt: '2026-09-06T00:00:00.000Z',
          }),
        },
      });
      const record = await graph.createTask(
        { projectId: 'project-1', title: 'Transfer room' },
        undefined,
        '11111111-1111-4111-8111-111111111111',
      );
      let projectSlug = 'project';
      let resolutions = 0;
      const seenRequests: Request[] = [];
      const historyEffects = {
        open: vi.fn(async () => ({ kind: 'unavailable' as const })),
        read: vi.fn(async () => ({ kind: 'unavailable' as const })),
        append: vi.fn(async () => ({ kind: 'unavailable' as const })),
        sealSource: vi.fn(async () => ({ kind: 'unavailable' as const })),
        close: vi.fn(async () => ({ kind: 'closed' as const })),
      };
      const publicationEffects = {
        settle: vi.fn(async () => ({ kind: 'unavailable' as const })),
        recovery: vi.fn(async () => 'unavailable' as const),
        markRevisionPublication: vi.fn(async () => 'unavailable' as const),
        removeRevisionPublication: vi.fn(async () => 'unavailable' as const),
        agentLifecycle: vi.fn(async () => 'unavailable' as const),
        removeAgentLifecycle: vi.fn(async () => 'unavailable' as const),
      };
      const runtime = new ProjectTaskRoomRuntime({
        taskGraph: graph,
        projectForId: (id) =>
          id === record.projectId
            ? { id: record.projectId, slug: projectSlug }
            : undefined,
        history: () => historyEffects,
        working: {
          readRevisionOrdinals: async () => ({ kind: 'unavailable' as const }),
          read: vi.fn(async () => ({ kind: 'unavailable' as const })),
          settle: publicationEffects.settle,
          receipt: vi.fn(async () => ({ kind: 'missing' as const })),
          readRevisionPublication: vi.fn(async () => ({
            kind: 'missing' as const,
          })),
          markRevisionPublication: publicationEffects.markRevisionPublication,
          removeRevisionPublication:
            publicationEffects.removeRevisionPublication,
          recovery: publicationEffects.recovery,
          readRecovery: vi.fn(async () => ({ kind: 'unavailable' as const })),
          privateSnapshot: vi.fn(async () => undefined),
          agentLifecycle: publicationEffects.agentLifecycle,
          readAgentLifecycles: vi.fn(async () => []),
          removeAgentLifecycle: publicationEffects.removeAgentLifecycle,
          watch: vi.fn(() => () => {}),
          close: vi.fn(async () => {}),
        },
        hosted: () => hosted,
        requestAuthority: {
          resolve: async (request) => {
            seenRequests.push(request);
            resolutions += 1;
            if (mode === 'revoked') return { kind: 'revoked' as const };
            if (mode === 'absent') return { kind: 'unavailable' as const };
            if (mode === 'moved-scope' && resolutions === 2)
              projectSlug = 'moved-project';
            return {
              kind: 'granted' as const,
              operatorId: 'operator-1',
              deviceId:
                mode === 'changed-principal' && resolutions === 2
                  ? 'device-2'
                  : 'device-1',
              policyRevision: 'pairing-v1',
            };
          },
        },
      });
      return {
        historyEffects,
        publicationEffects,
        record,
        request: new Request('http://station.test/transfer-room'),
        runtime,
        seenRequests,
      };
    };

    const granted = await inspectionFixture();
    await expect(
      granted.runtime.inspectTransferRoom({
        taskId: granted.record.id,
        request: granted.request,
      }),
    ).resolves.toEqual({
      kind: 'available',
      taskId: granted.record.id,
      channelId: projectTaskRoomChannelId({
        projectId: granted.record.projectId,
        projectSlug: 'project',
        taskId: granted.record.id,
      }),
    });
    expect(granted.seenRequests).toEqual([granted.request, granted.request]);
    await expect(
      granted.runtime.inspectTransferRoom({
        taskId: 'unknown-task',
        request: granted.request,
      }),
    ).resolves.toEqual({ kind: 'not-found' });

    const moved = await inspectionFixture('moved-scope');
    await expect(
      moved.runtime.inspectTransferRoom({
        taskId: moved.record.id,
        request: moved.request,
      }),
    ).resolves.toEqual({ kind: 'not-found' });

    const inspected = [granted, moved];
    for (const mode of ['revoked', 'absent', 'changed-principal'] as const) {
      const denied = await inspectionFixture(mode);
      inspected.push(denied);
      await expect(
        denied.runtime.inspectTransferRoom({
          taskId: denied.record.id,
          request: denied.request,
        }),
      ).resolves.toEqual({ kind: 'denied' });
    }

    const hosted = await inspectionFixture('granted', true);
    await expect(
      hosted.runtime.inspectTransferRoom({
        taskId: hosted.record.id,
        request: hosted.request,
      }),
    ).resolves.toEqual({ kind: 'unavailable' });
    expect(hosted.seenRequests).toEqual([]);
    inspected.push(hosted);

    const closed = await inspectionFixture();
    await closed.runtime.close();
    await expect(
      closed.runtime.inspectTransferRoom({
        taskId: closed.record.id,
        request: closed.request,
      }),
    ).resolves.toEqual({ kind: 'unavailable' });
    expect(closed.seenRequests).toEqual([]);
    inspected.push(closed);

    for (const item of inspected) {
      expect(item.historyEffects.open).not.toHaveBeenCalled();
      expect(item.historyEffects.read).not.toHaveBeenCalled();
      expect(item.historyEffects.append).not.toHaveBeenCalled();
      expect(item.historyEffects.sealSource).not.toHaveBeenCalled();
      for (const effect of Object.values(item.publicationEffects))
        expect(effect).not.toHaveBeenCalled();
    }
  });

  test('observes only an exact source seal and revalidates request authority after the read', async () => {
    const channelId = projectTaskRoomChannelId({
      projectId: task.projectId,
      projectSlug: 'project',
      taskId: task.id,
    });
    const seal: HomeTransferClosingSeal = {
      operationId: 'operation-1',
      sourceHomeRef: 'home:source',
      targetHomeRef: 'home:target',
      checkpoint: {
        channelId,
        epoch: 0,
        throughSeq: 0,
        checkpointDigest: 'a'.repeat(64),
        retainedAnchorSeq: 0,
        retainedAnchorDigest: 'b'.repeat(64),
      },
      workingStateDigest: 'c'.repeat(64),
    };
    const input = {
      taskId: task.id,
      request: new Request('http://station.test/source-seal'),
      channelId,
      operationId: seal.operationId,
      sourceHomeRef: seal.sourceHomeRef,
      targetHomeRef: seal.targetHomeRef,
    };

    const exact = fixture({
      readSourceSeal: async () => ({ kind: 'sealed', seal }),
    });
    await expect(exact.runtime.readTransferSourceSeal(input)).resolves.toEqual({
      kind: 'sealed',
      seal,
    });
    expect(exact.readSourceSeal).toHaveBeenCalledTimes(1);

    for (const changed of [
      { operationId: 'operation-2' },
      { sourceHomeRef: 'home:elsewhere' },
      { targetHomeRef: 'home:elsewhere' },
    ]) {
      const mismatch = fixture({
        readSourceSeal: async () => ({ kind: 'sealed', seal }),
      });
      await expect(
        mismatch.runtime.readTransferSourceSeal({ ...input, ...changed }),
      ).resolves.toEqual({ kind: 'conflict' });
    }

    const wrongChannel = fixture({
      readSourceSeal: async () => ({ kind: 'sealed', seal }),
    });
    await expect(
      wrongChannel.runtime.readTransferSourceSeal({
        ...input,
        channelId: 'wrong-channel',
      }),
    ).resolves.toEqual({ kind: 'conflict' });
    expect(wrongChannel.readSourceSeal).not.toHaveBeenCalled();

    const unsealed = fixture({
      readSourceSeal: async () => ({ kind: 'unsealed' }),
    });
    await expect(
      unsealed.runtime.readTransferSourceSeal(input),
    ).resolves.toEqual({ kind: 'unsealed' });

    let resolveCalls = 0;
    const revoked = fixture({
      readSourceSeal: async () => ({ kind: 'sealed', seal }),
      requestAuthority: {
        resolve: async () =>
          ++resolveCalls <= 2
            ? {
                kind: 'granted' as const,
                operatorId: 'operator-1',
                deviceId: 'device-1',
                policyRevision: 'pairing-v1',
              }
            : { kind: 'revoked' as const },
      },
    });
    await expect(
      revoked.runtime.readTransferSourceSeal(input),
    ).resolves.toEqual({ kind: 'denied' });

    await expect(
      fixture().runtime.readTransferSourceSeal(input),
    ).resolves.toEqual({ kind: 'unavailable' });
    await expect(
      fixture({ revoked: true }).runtime.readTransferSourceSeal(input),
    ).resolves.toEqual({ kind: 'denied' });
    await expect(
      fixture({ hosted: true }).runtime.readTransferSourceSeal(input),
    ).resolves.toEqual({ kind: 'unavailable' });
    await expect(
      exact.runtime.readTransferSourceSeal({
        ...input,
        taskId: 'missing-task',
      }),
    ).resolves.toEqual({ kind: 'not-found' });
  });

  test('reads the durable source seal through the runtime without changing history', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-runtime-source-seal-'));
    directories.push(root);
    const graph = new TaskGraphService(root, {
      projectService: {
        getProject: (slug) => ({
          id: slug,
          slug,
          name: slug,
          workingDirectory: root,
          createdAt: '2026-09-06T00:00:00.000Z',
          updatedAt: '2026-09-06T00:00:00.000Z',
        }),
      },
    });
    const record = await graph.createTask(
      { projectId: 'project-1', title: 'Sealed source room' },
      undefined,
      '22222222-2222-4222-8222-222222222222',
    );
    const store = new EventStore(join(root, 'orchestration.sqlite'));
    const scope = {
      projectId: record.projectId,
      projectSlug: 'project',
      taskId: record.id,
    };
    const grant = <K extends ProjectTaskRoomGrantKind>(capability: K) =>
      Object.freeze({
        schemaVersion: 'station.project-task-room-grant/v1',
        capability,
        opaqueToken: `sealer-${capability}`,
      }) as ProjectTaskRoomGrant<K>;
    const source = store.createProjectTaskRoomHistory({
      capabilities: {
        resolve: async ({ required }) => ({
          kind: 'granted' as const,
          receipt: {
            receiptId: `sealer-${required}`,
            capability: required,
            scope,
            principal: {
              kind: 'operator' as const,
              operatorId: 'operator-1',
              deviceId: 'device-1',
            },
            policyRevision: 'pairing-v1',
          },
        }),
      },
    });
    const working = store.createProjectTaskRoomWorkingState();
    const runtime = new ProjectTaskRoomRuntime({
      taskGraph: graph,
      projectForId: (id) =>
        id === record.projectId ? { id, slug: 'project' } : undefined,
      history: (authority) =>
        store.createProjectTaskRoomHistory({
          capabilities: authority.capabilities,
          agents: authority.agents,
        }),
      working,
      requestAuthority: {
        resolve: async () => ({
          kind: 'granted' as const,
          operatorId: 'operator-1',
          deviceId: 'device-1',
          policyRevision: 'pairing-v1',
        }),
      },
    });
    try {
      await expect(
        source.open({ grant: grant('discover') }),
      ).resolves.toMatchObject({ kind: 'opened' });
      const sealed = await source.sealSource({
        grant: grant('home-transfer'),
        operationId: 'durable-operation',
        sourceHomeRef: 'home:source',
        targetHomeRef: 'home:target',
      });
      expect(sealed.kind).toBe('sealed');
      if (sealed.kind !== 'sealed') throw new Error('Expected source seal');
      const historyBefore = await source.read({ grant: grant('history-read') });

      await expect(
        runtime.readTransferSourceSeal({
          taskId: record.id,
          request: new Request('http://station.test/source-seal'),
          channelId: projectTaskRoomChannelId(scope),
          operationId: 'durable-operation',
          sourceHomeRef: 'home:source',
          targetHomeRef: 'home:target',
        }),
      ).resolves.toEqual({ kind: 'sealed', seal: sealed.seal });

      expect(await source.read({ grant: grant('history-read') })).toEqual(
        historyBefore,
      );
      expect(
        await source.readSourceSeal({ grant: grant('history-read') }),
      ).toEqual(sealed);
    } finally {
      await runtime.close();
      await source.close();
      store.close();
    }
  });

  test.each(['stored', 'unavailable'] as const)(
    'agent publication preparation requires the actual %s persistence result',
    async (outcome) => {
      const write = vi.fn(async () => outcome);
      const { runtime } = fixture({ agentLifecycle: write });
      const result: TaskDispatchResult = {
        task: { ...task, agentId: 'agent', sessionId: 'agent-session' },
        dispatch: {
          id: 'dispatch',
          taskId: task.id,
          sessionId: 'agent-session',
          provider: 'codex',
          outcome: 'started',
          createdAt: task.createdAt,
          sourceSurface: 'test',
        },
        session: {
          threadId: 'agent-session',
          provider: 'codex',
          status: 'ready',
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
        },
        links: [],
      };
      try {
        if (outcome === 'stored')
          await expect(
            runtime.prepareAgentStarted(result),
          ).resolves.toBeUndefined();
        else
          await expect(runtime.prepareAgentStarted(result)).rejects.toThrow(
            'could not be stored',
          );
        expect(write).toHaveBeenCalledTimes(1);
        write.mockClear();
        const withoutAgent = {
          ...result,
          task: { ...task, sessionId: 'agent-session' },
        };
        await runtime.prepareAgentStarted(withoutAgent);
        await runtime.publishAgentStarted(withoutAgent);
        expect(write).not.toHaveBeenCalled();
      } finally {
        await runtime.close();
      }
    },
  );

  test.each([
    'committed',
    'duplicate',
    'throwing-observer',
    'revoked-subscriber',
  ] as const)(
    'gives %s document delivery an event-loop turn without validating unrequested evidence',
    async (mode) => {
      const order: string[] = [];
      let armed = false;
      let revoked = false;
      const { runtime } = fixture({
        ...(mode === 'duplicate' ? { receipt: 'duplicate' } : {}),
        requestAuthority: {
          resolve: async (request) => {
            const deviceId = request.headers.get('x-room-device') ?? 'writer';
            return revoked && deviceId === 'subscriber'
              ? { kind: 'revoked' }
              : {
                  kind: 'granted',
                  operatorId: 'operator-1',
                  deviceId,
                  policyRevision: 'pairing-v1',
                };
          },
        },
        revisionEvidence: {
          available: () => {
            if (armed) {
              order.push('evidence-validation');
              // Model the actual synchronous ledger restore, without making
              // elapsed time itself the assertion or weakening validation.
              const until = performance.now() + 30;
              while (performance.now() < until) {}
            }
            return false;
          },
          recordPublication: () => ({ kind: 'unavailable' }),
          links: { resolve: async () => ({ kind: 'unavailable' }) },
          close: () => {},
        },
      });
      const writer = new Request('http://station', {
        headers: { 'x-room-device': 'writer' },
      });
      const subscription = await runtime.subscribe({
        taskId: task.id,
        request: new Request('http://station', {
          headers: { 'x-room-device': 'subscriber' },
        }),
        emit: (event) => {
          if (!armed) return;
          const type = (event as { type?: unknown }).type;
          if (type !== 'document' && type !== 'terminal') return;
          order.push(String(type));
          setImmediate(() => order.push('delivery-turn'));
          if (mode === 'throwing-observer') throw new Error('observer failed');
        },
      });
      if (subscription.kind !== 'subscribed')
        throw new Error('expected subscription');
      subscription.activate();
      try {
        const plan =
          mode === 'duplicate'
            ? {
                kind: 'planned' as const,
                intentId: 'persisted-plan',
                digest: 'a'.repeat(64),
              }
            : await runtime.editPlan({
                taskId: task.id,
                request: writer,
                intentId: 'publication-priority',
                desiredText: 'next',
                selection: { anchor: 4, focus: 4 },
              });
        if (plan.kind !== 'planned') throw new Error('expected plan');
        armed = true;
        revoked = mode === 'revoked-subscriber';
        const result = await runtime.submitBatch({
          taskId: task.id,
          request: writer,
          intentId: plan.intentId,
          intentDigest: plan.digest,
        });
        expect(result.kind).toBe(
          mode === 'duplicate' ? 'duplicate' : 'committed',
        );
        expect(order).toEqual([
          mode === 'revoked-subscriber' ? 'terminal' : 'document',
          'delivery-turn',
        ]);
      } finally {
        subscription.unsubscribe();
        await runtime.close();
      }
    },
  );
  test('liveActivity: deterministically scans a bounded room prefix and caps authorized rooms', () => {
    const entries = Array.from(
      { length: LIVE_ACTIVITY_MAX_ROOM_SCAN + 12 },
      (_, index) => ({
        room: {
          scope: {
            projectId: 'project',
            taskId: `task-${String(LIVE_ACTIVITY_MAX_ROOM_SCAN + 11 - index).padStart(3, '0')}`,
            surfaceId: 'document',
          },
        },
      }),
    );
    const selected = orderedLiveActivityEntries(entries);
    expect(selected).toHaveLength(LIVE_ACTIVITY_MAX_ROOM_SCAN);
    expect(selected[0]?.room.scope.taskId).toBe('task-000');
    expect(selected.at(-1)?.room.scope.taskId).toBe('task-255');
    expect(canCollectLiveActivityRoom(63)).toBe(true);
    expect(canCollectLiveActivityRoom(64)).toBe(false);
  });
  test('liveActivity: projects only current published human and agent work without creating another room', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-live-activity-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const associatedTask: TaskRecord = {
      ...task,
      agentId: 'codex',
      sessionId: 'agent-session',
      dispatchedAt: task.createdAt,
    };
    const composed = runtimeComposition(store, { taskRecord: associatedTask });
    const request = new Request('http://station');
    await composed.runtime.discover({ taskId: task.id, request });
    await composed.runtime.live({ taskId: task.id, request, command: 'join' });
    await composed.runtime.live({
      taskId: task.id,
      request,
      command: 'announce',
    });
    await expect(
      composed.runtime.live({ taskId: task.id, request, command: 'announce' }),
    ).resolves.toMatchObject({
      kind: 'available',
      result: { outcome: 'refreshed' },
    });
    await composed.runtime.publishAgentStarted({
      task: associatedTask,
      dispatch: {
        id: 'dispatch-live-activity',
        taskId: task.id,
        sessionId: 'agent-session',
        provider: 'codex',
        outcome: 'started',
        createdAt: task.createdAt,
        sourceSurface: 'task-dispatch',
      },
      session: {
        provider: 'codex',
        threadId: 'agent-session',
        status: 'running',
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      },
      links: [],
    } as any);
    const activity = await composed.runtime.liveActivity({ request });
    expect(activity).toMatchObject({ kind: 'available' });
    if (activity.kind !== 'available') throw new Error('expected activity');
    expect(activity.projection.participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor: { kind: 'human', label: expect.any(String) },
        }),
        expect.objectContaining({
          actor: { kind: 'agent', label: 'codex' },
          work: expect.objectContaining({ sessionId: 'agent-session' }),
        }),
      ]),
    );
    await composed.runtime.close();
    store.close();
  });

  test('liveActivity: skips a private participant and removes departed work', async () => {
    let revoked = false;
    const { runtime } = fixture({
      requestAuthority: {
        resolve: async (request) => {
          const deviceId = request.headers.get('x-room-device') ?? 'private';
          return revoked
            ? { kind: 'revoked' as const }
            : {
                kind: 'granted' as const,
                operatorId: 'operator-1',
                deviceId,
                policyRevision: 'pairing-v1',
              };
        },
      },
    });
    const privateRequest = new Request('http://station', {
      headers: { 'x-room-device': 'private' },
    });
    const publishedRequest = new Request('http://station', {
      headers: { 'x-room-device': 'published' },
    });
    await runtime.live({
      taskId: task.id,
      request: privateRequest,
      command: 'join',
    });
    await runtime.live({
      taskId: task.id,
      request: publishedRequest,
      command: 'join',
    });
    await runtime.live({
      taskId: task.id,
      request: publishedRequest,
      command: 'announce',
    });
    await expect(
      runtime.liveActivity({ request: publishedRequest }),
    ).resolves.toMatchObject({
      kind: 'available',
      projection: { participants: [{ actor: { kind: 'human' } }] },
    });
    await runtime.live({
      taskId: task.id,
      request: publishedRequest,
      command: 'depart',
    });
    await expect(
      runtime.liveActivity({ request: publishedRequest }),
    ).resolves.toMatchObject({
      kind: 'available',
      projection: { participants: [] },
    });
    revoked = true;
    await expect(
      runtime.liveActivity({ request: privateRequest }),
    ).resolves.toMatchObject({
      kind: 'available',
      projection: { participants: [] },
    });
  });

  // The other way a participant leaves, and the one that actually happens:
  // `depart` above is only ever sent by a button
  // (`src-ui/src/workspace-panes/ProjectTaskRoomPresence.tsx`), never on tab
  // close, so an ordinary browser that goes away leaves nothing behind but a
  // stale lease. What removes it is TTL expiry — `expiresAt` is renewed by the
  // heartbeat and `#prune` drops the participant on the next read.
  //
  // A reader of the live-activity projection sees a participant that stops
  // heartbeating dropped at most this lease after its last heartbeat, plus
  // however long that reader waits between polls (the SDK's
  // `LIVE_ACTIVITY_POLL_INTERVAL_MS`). Nothing else in the projection's chain
  // expires a human participant.
  test('liveActivity: a participant that stops heartbeating expires from the projection', async () => {
    // Only `Date` is faked: the runtime reads the clock through `Date.now()`
    // and its sqlite/async work must keep running for real.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-20T00:00:00.000Z'));
    const { runtime } = fixture();
    const request = new Request('http://station');
    await runtime.live({ taskId: task.id, request, command: 'join' });
    await runtime.live({ taskId: task.id, request, command: 'announce' });
    await expect(runtime.liveActivity({ request })).resolves.toMatchObject({
      kind: 'available',
      projection: { participants: [{ actor: { kind: 'human' } }] },
    });

    // Still present one tick BEFORE the lease runs out — without this the test
    // would pass against a projection that dropped the participant instantly,
    // which is the opposite of the bound the tray describes.
    vi.setSystemTime(Date.now() + DEFAULT_LIVE_WORK_BOUNDS.ttlMs - 1);
    await expect(runtime.liveActivity({ request })).resolves.toMatchObject({
      kind: 'available',
      projection: { participants: [{ actor: { kind: 'human' } }] },
    });

    // The expiry INSTANT itself, which the pair above brackets without
    // pinning: `#prune` drops on `expiresAt <= now`, so the lease is over at
    // exactly `ttlMs`, not one tick later. Asserting only `ttlMs + 1` would
    // leave an off-by-one at the boundary free to move in either direction.
    vi.setSystemTime(Date.now() + 1);
    await expect(runtime.liveActivity({ request })).resolves.toMatchObject({
      kind: 'available',
      projection: { participants: [] },
    });

    // And past it, with no heartbeat and no `depart`: still gone.
    vi.setSystemTime(Date.now() + 1);
    await expect(runtime.liveActivity({ request })).resolves.toMatchObject({
      kind: 'available',
      projection: { participants: [] },
    });

    // The literal lease, pinned alongside the arithmetic above (which is
    // derived from the same constant) so widening the bound cannot quietly
    // keep this test green.
    expect(DEFAULT_LIVE_WORK_BOUNDS.ttlMs).toBe(30_000);
  });

  test('liveActivity: returns unavailable after close or in hosted mode', async () => {
    const hosted = fixture({ hosted: true }).runtime;
    await expect(
      hosted.liveActivity({ request: new Request('http://station') }),
    ).resolves.toEqual({ kind: 'unavailable' });
    const { runtime } = fixture();
    await runtime.close();
    await expect(
      runtime.liveActivity({ request: new Request('http://station') }),
    ).resolves.toEqual({ kind: 'unavailable' });
  });

  test('liveActivity: final authorization recheck withholds a mid-read revocation and persists nothing', async () => {
    let reading = false;
    let reads = 0;
    const fixtureValue = fixture({
      requestAuthority: {
        resolve: async () => {
          if (reading && ++reads >= 3) return { kind: 'revoked' as const };
          return {
            kind: 'granted' as const,
            operatorId: 'operator-1',
            deviceId: 'device-1',
            policyRevision: 'pairing-v1',
          };
        },
      },
    });
    const request = new Request('http://station');
    await fixtureValue.runtime.live({
      taskId: task.id,
      request,
      command: 'join',
    });
    await fixtureValue.runtime.live({
      taskId: task.id,
      request,
      command: 'announce',
    });
    const writesBefore = fixtureValue.recoveryValues().length;
    reading = true;
    await expect(
      fixtureValue.runtime.liveActivity({ request }),
    ).resolves.toMatchObject({
      kind: 'available',
      projection: { participants: [] },
    });
    expect(fixtureValue.recoveryValues()).toHaveLength(writesBefore);
  });

  test('liveActivity: projects watch state only for a currently visible target', async () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'station-live-activity-watch-'),
    );
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const composed = runtimeComposition(store, {
      requestAuthority: {
        resolve: async (request) => {
          const deviceId = request.headers.get('x-room-device') ?? 'device-one';
          return {
            kind: 'granted' as const,
            operatorId: 'operator-1',
            deviceId,
            policyRevision: `credential:${deviceId}`,
          };
        },
      },
    });
    const first = new Request('http://station', {
      headers: { 'x-room-device': 'device-one' },
    });
    const second = new Request('http://station', {
      headers: { 'x-room-device': 'device-two' },
    });
    await composed.runtime.discover({ taskId: task.id, request: first });
    await composed.runtime.live({
      taskId: task.id,
      request: first,
      command: 'join',
    });
    await composed.runtime.live({
      taskId: task.id,
      request: first,
      command: 'announce',
    });
    await composed.runtime.live({
      taskId: task.id,
      request: second,
      command: 'join',
    });
    const secondAnnounced = await composed.runtime.live({
      taskId: task.id,
      request: second,
      command: 'announce',
    });
    if (
      secondAnnounced.kind !== 'available' ||
      secondAnnounced.snapshot.outcome !== 'available'
    )
      throw new Error('expected second live snapshot');
    const target = secondAnnounced.snapshot.snapshot.participants.find(
      (participant) =>
        participant.actor.actorId !== secondAnnounced.viewerActorId,
    );
    if (!target) throw new Error('expected visible target');
    await composed.runtime.live({
      taskId: task.id,
      request: second,
      command: 'watch',
      paneId: 'activity-test',
      targetActorId: target.actor.actorId,
    });
    const activity = await composed.runtime.liveActivity({ request: second });
    if (activity.kind !== 'available') throw new Error('expected activity');
    expect(
      activity.projection.participants.some(
        (participant) =>
          participant.watching?.state === 'watching' &&
          participant.watching.targetLabel === target.actor.label,
      ),
    ).toBe(true);
    await composed.runtime.live({
      taskId: task.id,
      request: first,
      command: 'depart',
    });
    const afterDeparture = await composed.runtime.liveActivity({
      request: second,
    });
    if (afterDeparture.kind !== 'available')
      throw new Error('expected activity after departure');
    expect(
      afterDeparture.projection.participants.some(
        (participant) => participant.watching !== undefined,
      ),
    ).toBe(false);
    await composed.runtime.close();
    store.close();
  });
  test('seeds exactly 10k canonical SQLite operations and distinguishes retained replay from fallback', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-perf-seed-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const { runtime } = runtimeComposition(store, {
      maxRetainedOperations: 10_000,
      maxWorkingSnapshotBytes: 16 * 1024 * 1024,
      responseTimeoutMs: 120_000,
    });
    const scope = {
      projectId: task.projectId,
      taskId: task.id,
      documentId: projectTaskRoomDocumentId({
        projectId: task.projectId,
        taskId: task.id,
      }),
    };
    const seeded = await runtime.seedPerformanceOperations({
      taskId: task.id,
      count: 10_000,
    });
    expect(seeded).toMatchObject({
      kind: 'seeded',
      operationCount: 10_000,
      baseRevision: expect.stringMatching(/^swsr-v2:/),
      revision: expect.stringMatching(/^swsr-v2:/),
    });
    const reader = store.createProjectTaskRoomWorkingState({
      maxRetainedOperations: 10_000,
      maxWorkingSnapshotBytes: 16 * 1024 * 1024,
      responseTimeoutMs: 120_000,
    });
    await expect(
      reader.read({ scope, after: seeded.baseRevision }),
    ).resolves.toMatchObject({
      kind: 'delta',
      revision: seeded.revision,
    });
    const beyond = await runtime.seedPerformanceOperations({
      taskId: task.id,
      count: 1,
    });
    expect(beyond.operationCount).toBe(1);
    await expect(
      reader.read({ scope, after: seeded.baseRevision }),
    ).resolves.toMatchObject({ kind: 'gap' });
    await reader.close();
    await runtime.close();
    store.close();
  }, 600_000);

  test('settles an associated agent edit with exact operation attribution and projects its live identity', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-agent-edit-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const associatedTask: TaskRecord = {
      ...task,
      agentId: 'agent-1',
      sessionId: 'session-1',
      createdBy: 'owner-1',
    };
    const backing = store.createProjectTaskRoomWorkingState();
    const operations: unknown[] = [];
    let settleAttempts = 0;
    const runtime = new ProjectTaskRoomRuntime({
      taskGraph: {
        readTaskView: (id) =>
          id === associatedTask.id ? associatedTask : null,
      },
      projectForId: (id) =>
        id === associatedTask.projectId ? { id, slug: 'project' } : undefined,
      history: (authority) =>
        store.createProjectTaskRoomHistory({
          capabilities: authority.capabilities,
          agents: authority.agents,
        }),
      working: {
        ...backing,
        settle: async (input) => {
          operations.push(...input.operations);
          settleAttempts += 1;
          if (settleAttempts === 1)
            return {
              kind: 'rejected' as const,
              reason: 'revision-publication-pending' as const,
            };
          return backing.settle(input);
        },
      },
      requestAuthority: {
        resolve: async () => ({
          kind: 'granted' as const,
          operatorId: 'owner-1',
          deviceId: 'device-1',
          policyRevision: 'pairing-v1',
        }),
      },
    });
    const request = new Request('http://station');
    await runtime.live({ taskId: task.id, request, command: 'join' });
    await runtime.publishAgentStarted({
      task: associatedTask,
      dispatch: {
        id: 'dispatch-1',
        taskId: task.id,
        sessionId: 'session-1',
        provider: 'task-dispatch',
        outcome: 'seeded',
        createdAt: task.createdAt,
        sourceSurface: 'e2e-task-room-control',
      },
      session: {
        provider: 'task-dispatch',
        threadId: 'session-1',
        status: 'running',
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      },
      links: [],
    });
    const edit = await runtime.publishAgentDocumentEdit({
      taskId: task.id,
      agentId: 'agent-1',
      sessionId: 'session-1',
      provider: 'task-dispatch',
      desiredText: 'Agent-authored text',
    });
    expect(edit).toMatchObject({
      kind: 'committed',
      text: 'Agent-authored text',
      sessionId: 'session-1',
      runId: 'orchestration:task-dispatch:session-1',
    });
    expect(settleAttempts).toBe(2);
    expect(operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor: expect.objectContaining({
            kind: 'agent',
            displayLabel: 'agent-1',
          }),
          attribution: {
            projectId: 'project-1',
            taskId: 'task-1',
            agentSessionId: 'session-1',
            runId: 'orchestration:task-dispatch:session-1',
            correlationId: 'agent-edit:task-1:session-1',
          },
        }),
      ]),
    );
    const live = await runtime.live({
      taskId: task.id,
      request,
      command: 'heartbeat',
    });
    expect(live).toMatchObject({
      kind: 'available',
      snapshot: {
        snapshot: {
          participants: expect.arrayContaining([
            {
              actor: expect.objectContaining({
                kind: 'agent',
                label: 'agent-1',
              }),
              work: expect.objectContaining({
                sessionId: 'session-1',
                runId: 'orchestration:task-dispatch:session-1',
              }),
              publication: 'published',
            },
          ]),
        },
      },
    });
    await expect(
      runtime.document({ taskId: task.id, request }),
    ).resolves.toMatchObject({ text: 'Agent-authored text' });
    await runtime.close();
    store.close();
  });

  test('rolls back an agent edit when its Task association changes at the worker fence', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-agent-fence-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const associatedTask: TaskRecord = {
      ...task,
      agentId: 'agent-1',
      sessionId: 'session-1',
      createdBy: 'owner-1',
    };
    const backing = store.createProjectTaskRoomWorkingState();
    const runtime = new ProjectTaskRoomRuntime({
      taskGraph: {
        readTaskView: (id) =>
          id === associatedTask.id ? associatedTask : null,
      },
      projectForId: (id) =>
        id === associatedTask.projectId ? { id, slug: 'project' } : undefined,
      history: (authority) =>
        store.createProjectTaskRoomHistory({
          capabilities: authority.capabilities,
          agents: authority.agents,
        }),
      working: {
        ...backing,
        settle: async (input) => {
          associatedTask.sessionId = 'revoked-session';
          return backing.settle(input);
        },
      },
      requestAuthority: {
        resolve: async () => ({
          kind: 'granted' as const,
          operatorId: 'owner-1',
          deviceId: 'device-1',
          policyRevision: 'pairing-v1',
        }),
      },
    });
    await expect(
      runtime.publishAgentDocumentEdit({
        taskId: task.id,
        agentId: 'agent-1',
        sessionId: 'session-1',
        provider: 'task-dispatch',
        desiredText: 'must not commit',
      }),
    ).resolves.toEqual({ kind: 'not-found' });
    const snapshot = await backing.privateSnapshot({
      scope: {
        projectId: task.projectId,
        taskId: task.id,
        documentId: projectTaskRoomDocumentId({
          projectId: task.projectId,
          taskId: task.id,
        }),
      },
    });
    expect(
      new SharedWorkingState({
        scope: snapshot!.scope,
        snapshot: snapshot!,
      }).text(),
    ).toBe('');
    await runtime.close();
    store.close();
  });

  test('publishes and recovers independently requested agents only with a matching durable room binding and Task incarnation', async () => {
    const directory = makeTempDir('station-room-request-publication-');
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const work = new TaskRoomWorkModule(join(directory, 'requests.json'));
    const currentTask: TaskRecord = {
      ...task,
      agentId: 'lead-agent',
      sessionId: 'lead-session',
    };
    const scope = {
      projectId: task.projectId,
      projectSlug: 'project',
      roomProjectId: task.projectId,
      taskCreatedAt: task.createdAt,
      requesterId: 'requesting-owner',
    };
    const submitted = await work.submit(
      task.id,
      scope.requesterId,
      {
        operationId: 'request-publication',
        agentId: 'research-agent',
        prompt: 'Investigate this task.',
      },
      async () => scope,
      async (sessionId) => ({ sessionId }),
    );
    if (submitted.kind !== 'recorded') throw new Error('Request not recorded');
    const sessionId = submitted.record.sessionId;
    const readAgentRequests = async () =>
      (
        await work.readPublicationRequests({
          taskId: task.id,
          projectId: task.projectId,
          roomProjectId: task.projectId,
          taskCreatedAt: currentTask.createdAt,
          readBinding: (id) => store.readProjectTaskRoomExecutionBinding(id),
        })
      ).map((record) => ({
        sessionId: record.sessionId,
        agentId: record.agentId,
        ownerOperatorId: record.ownerId,
        taskCreatedAt: record.taskCreatedAt,
        createdAt: record.createdAt,
      }));
    const readAgentLifecycle = async ({
      sessionId: id,
    }: {
      sessionId: string;
    }) =>
      id === sessionId
        ? { provider: 'claude', outcome: 'completed' as const }
        : undefined;
    let runtime = runtimeComposition(store, {
      taskRecord: currentTask,
      readAgentRequests,
      readAgentLifecycle,
    }).runtime;
    const request = new Request('http://station');
    await runtime.discover({ taskId: task.id, request });
    await runtime.reconcileAgentLifecycles([task.id]);
    let history = await runtime.history({ taskId: task.id, request });
    expect(history).toMatchObject({ kind: 'available' });
    if (history.kind !== 'available') throw new Error('History unavailable');
    expect(
      history.records.filter((record) => record.correlationId === sessionId),
    ).toHaveLength(0);
    expect(
      await store.bindProjectTaskRoomExecution({
        projectId: task.projectId,
        taskId: task.id,
        sessionId,
      }),
    ).toEqual({ kind: 'bound' });
    await runtime.reconcileAgentLifecycles([task.id]);
    history = await runtime.history({ taskId: task.id, request });
    if (history.kind !== 'available') throw new Error('History unavailable');
    expect(
      history.records.filter((record) => record.correlationId === sessionId),
    ).toMatchObject([
      {
        principal: {
          kind: 'agent',
          agentId: 'research-agent',
          ownerOperatorId: 'requesting-owner',
        },
        body: { kind: 'live-work-started', sessionId },
      },
      {
        principal: { kind: 'agent', agentId: 'research-agent' },
        body: { kind: 'live-work-finished', sessionId, outcome: 'completed' },
      },
    ]);
    expect(currentTask).toMatchObject({
      agentId: 'lead-agent',
      sessionId: 'lead-session',
    });
    await runtime.close();
    runtime = runtimeComposition(store, {
      taskRecord: currentTask,
      readAgentRequests,
      readAgentLifecycle,
    }).runtime;
    await runtime.reconcileAgentLifecycles([task.id]);
    currentTask.createdAt = '2026-10-01T00:00:00.000Z';
    await runtime.publishAgentFinished({
      taskId: task.id,
      sessionId,
      provider: 'claude',
      outcome: 'failed',
    });
    history = await runtime.history({ taskId: task.id, request });
    if (history.kind !== 'available') throw new Error('History unavailable');
    expect(
      history.records.filter((record) => record.correlationId === sessionId),
    ).toHaveLength(2);
    await runtime.close();
    store.close();
  });

  test('publishes the exact dispatch-associated agent as a server-only room author', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const associatedTask = {
      ...task,
      agentId: 'agent-1',
      sessionId: 'session-1',
      createdBy: 'owner-1',
    };
    const runtime = new ProjectTaskRoomRuntime({
      taskGraph: {
        readTaskView: (id) =>
          id === associatedTask.id ? associatedTask : null,
      },
      projectForId: (id) =>
        id === associatedTask.projectId ? { id, slug: 'project' } : undefined,
      history: (authority) =>
        store.createProjectTaskRoomHistory({
          capabilities: authority.capabilities,
          agents: authority.agents,
        }),
      working: store.createProjectTaskRoomWorkingState(),
      requestAuthority: {
        resolve: async () => ({
          kind: 'granted' as const,
          operatorId: 'owner-1',
          deviceId: 'device-1',
          policyRevision: 'pairing-v1',
        }),
      },
    });
    // Models a process that died after graph association but before it could
    // persist the room outbox record. Startup reconstructs this one idempotent
    // publication from the Task association; it never retries the provider.
    await runtime.reconcileAgentLifecycles([associatedTask.id]);
    await runtime.publishAgentStarted({
      task: associatedTask,
      dispatch: {
        id: 'dispatch-1',
        taskId: associatedTask.id,
        sessionId: 'session-1',
        provider: 'claude',
        outcome: 'started',
        createdAt: '2026-08-20T00:00:00.000Z',
        sourceSurface: 'task-dispatch',
      },
      session: {
        provider: 'claude',
        threadId: 'session-1',
        status: 'running',
        createdAt: '2026-08-20T00:00:00.000Z',
        updatedAt: '2026-08-20T00:00:00.000Z',
      },
      links: [],
    });
    await runtime.publishAgentFinished({
      taskId: associatedTask.id,
      sessionId: 'session-1',
      provider: 'claude',
      outcome: 'completed',
    });
    await expect(
      runtime.discover({
        taskId: associatedTask.id,
        request: new Request('http://station'),
      }),
    ).resolves.toMatchObject({
      kind: expect.stringMatching(/opened|existing/),
    });
    const records = await runtime.history({
      taskId: associatedTask.id,
      request: new Request('http://station'),
    });
    expect(records).toMatchObject({
      kind: 'available',
      records: [
        {
          principal: {
            kind: 'agent',
            agentId: 'agent-1',
            ownerOperatorId: 'owner-1',
          },
          body: { kind: 'live-work-started', sessionId: 'session-1' },
        },
        {
          principal: { kind: 'agent', agentId: 'agent-1' },
          body: {
            kind: 'live-work-finished',
            sessionId: 'session-1',
            outcome: 'completed',
          },
        },
      ],
    });
    await runtime.close();
    store.close();
  });

  test('reconstructs a terminal agent room record from the durable-session reader after restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const associatedTask: TaskRecord = {
      ...task,
      agentId: 'agent-1',
      sessionId: 'session-terminal',
      createdBy: 'owner-1',
    };
    const readAgentLifecycle = vi.fn(async () => ({
      provider: 'claude',
      outcome: 'failed' as const,
    }));
    const composed = runtimeComposition(store, {
      taskRecord: associatedTask,
      readAgentLifecycle,
    });

    await composed.runtime.reconcileAgentLifecycles([associatedTask.id]);
    const history = await composed.runtime.history({
      taskId: associatedTask.id,
      request: new Request('http://station'),
    });
    expect(readAgentLifecycle).toHaveBeenCalledWith({
      sessionId: 'session-terminal',
    });
    expect(history).toMatchObject({
      kind: 'available',
      records: [
        { body: { kind: 'live-work-started', sessionId: 'session-terminal' } },
        {
          body: {
            kind: 'live-work-finished',
            sessionId: 'session-terminal',
            outcome: 'failed',
          },
        },
      ],
    });
    await composed.runtime.close();
    store.close();
  });

  test('reconstructs the exact running agent provider and run link after restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const associatedTask: TaskRecord = {
      ...task,
      agentId: 'agent-1',
      sessionId: 'session-running',
      createdBy: 'owner-1',
    };
    const readAgentLifecycle = vi.fn(async () => ({
      provider: 'task-dispatch',
    }));
    const composed = runtimeComposition(store, {
      taskRecord: associatedTask,
      readAgentLifecycle,
    });
    await composed.runtime.reconcileAgentLifecycles([associatedTask.id]);
    const live = await composed.runtime.live({
      taskId: associatedTask.id,
      request: new Request('http://station'),
      command: 'join',
    });
    expect(readAgentLifecycle).toHaveBeenCalledWith({
      sessionId: 'session-running',
    });
    expect(live).toMatchObject({
      kind: 'available',
      snapshot: {
        snapshot: {
          participants: expect.arrayContaining([
            expect.objectContaining({
              actor: expect.objectContaining({
                kind: 'agent',
                label: 'agent-1',
              }),
              work: expect.objectContaining({
                sessionId: 'session-running',
                runId: 'orchestration:task-dispatch:session-running',
              }),
              publication: 'published',
            }),
          ]),
        },
      },
    });
    await composed.runtime.close();
    store.close();
  });

  test('uses one room-wide policy epoch across paired devices and the associated agent', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const associatedTask: TaskRecord = {
      ...task,
      createdBy: 'operator-1',
    };
    const composed = runtimeComposition(store, {
      taskRecord: associatedTask,
      requestAuthority: {
        resolve: async (request) => {
          const deviceId = request.headers.get('x-room-device');
          return deviceId === 'device-one' || deviceId === 'device-two'
            ? {
                kind: 'granted' as const,
                operatorId: 'operator-1',
                deviceId,
                policyRevision: `credential:${deviceId}`,
              }
            : { kind: 'revoked' as const };
        },
      },
    });
    const first = new Request('http://station', {
      headers: { 'x-room-device': 'device-one' },
    });
    const second = new Request('http://station', {
      headers: { 'x-room-device': 'device-two' },
    });
    await composed.runtime.discover({ taskId: task.id, request: first });
    // Task dispatch and status transitions legitimately mutate updatedAt. They
    // must not revoke a room whose policy has not changed.
    Object.assign(associatedTask, {
      agentId: 'agent-1',
      sessionId: 'session-policy',
      status: 'in_progress' as const,
      dispatchedAt: '2026-08-20T00:01:00.000Z',
      updatedAt: '2026-08-20T00:01:00.000Z',
    });
    await composed.runtime.message({
      taskId: task.id,
      request: first,
      proposalId: 'message-one',
      text: 'one',
    });
    await composed.runtime.message({
      taskId: task.id,
      request: second,
      proposalId: 'message-two',
      text: 'two',
    });
    await composed.runtime.publishAgentStarted({
      task: associatedTask,
      dispatch: {
        id: 'dispatch-policy',
        taskId: task.id,
        sessionId: 'session-policy',
        provider: 'claude',
        outcome: 'started',
        createdAt: task.createdAt,
        sourceSurface: 'task-dispatch',
      },
      session: {
        provider: 'claude',
        threadId: 'session-policy',
        status: 'running',
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      },
      links: [],
    });
    const history = await composed.runtime.history({
      taskId: task.id,
      request: first,
    });
    if (history.kind !== 'available') throw new Error('expected history');
    expect(
      new Set(history.records.map((record) => record.envelope.policyRevision))
        .size,
    ).toBe(1);
    expect(history.records.map((record) => record.principal.kind)).toEqual([
      'operator',
      'operator',
      'agent',
    ]);
    await composed.runtime.close();
    store.close();
  });
  test('keeps one fresh-generation live room per exact task document and derives the human actor', async () => {
    const { runtime } = fixture();
    const request = new Request('http://station');
    const joined = await runtime.live({
      taskId: 'task-1',
      request,
      command: 'join',
    });
    expect(joined).toMatchObject({
      kind: 'available',
      result: { outcome: 'joined' },
    });
    if (joined.kind !== 'available') throw new Error('expected live room');
    const heartbeat = await runtime.live({
      taskId: 'task-1',
      request,
      command: 'heartbeat',
    });
    expect(heartbeat).toMatchObject({
      kind: 'available',
      generation: joined.generation,
      result: { outcome: 'updated' },
    });
  });

  test('refreshes a same-principal rejoin while rotating only its private grant', async () => {
    const { runtime } = fixture();
    const request = new Request('http://station');
    await expect(
      runtime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toMatchObject({
      kind: 'available',
      result: { outcome: 'joined' },
    });
    await expect(
      runtime.live({ taskId: task.id, request, command: 'announce' }),
    ).resolves.toMatchObject({
      kind: 'available',
      result: { outcome: 'updated' },
    });
    const refreshed = await runtime.live({
      taskId: task.id,
      request,
      command: 'join',
    });
    expect(refreshed).toMatchObject({
      kind: 'available',
      result: { outcome: 'refreshed' },
    });
    if (refreshed.kind !== 'available') throw new Error('expected refresh');
    const participant =
      refreshed.snapshot.outcome === 'available'
        ? refreshed.snapshot.snapshot.participants[0]
        : undefined;
    expect(participant?.publication).toBe('published');
    expect(refreshed.viewerActorId).toBe(participant?.actor.actorId);
  });

  test('does not publish a cursor when its actor is revoked across the worker read', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-cursor-fence-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const backing = store.createProjectTaskRoomWorkingState();
    let armed = false;
    let actorARevoked = false;
    const working = {
      ...backing,
      read: async (input: Parameters<typeof backing.read>[0]) => {
        const result = await backing.read(input);
        if (armed) actorARevoked = true;
        return result;
      },
    };
    const runtime = new ProjectTaskRoomRuntime({
      taskGraph: { readTaskView: (id) => (id === task.id ? task : null) },
      projectForId: (id) =>
        id === task.projectId ? { id, slug: 'project' } : undefined,
      history: (authority) =>
        store.createProjectTaskRoomHistory({
          capabilities: authority.capabilities,
          agents: authority.agents,
        }),
      working,
      requestAuthority: {
        resolve: async (request) => {
          const deviceId = request.headers.get('x-room-device');
          return deviceId === 'actor-b' ||
            (deviceId === 'actor-a' && !actorARevoked)
            ? {
                kind: 'granted' as const,
                operatorId: 'operator-1',
                deviceId,
                policyRevision: 'pairing-v1',
              }
            : { kind: 'revoked' as const };
        },
      },
    });
    const actorA = new Request('http://station', {
      headers: { 'x-room-device': 'actor-a' },
    });
    const actorB = new Request('http://station', {
      headers: { 'x-room-device': 'actor-b' },
    });
    for (const request of [actorA, actorB]) {
      await runtime.live({ taskId: task.id, request, command: 'join' });
      await runtime.live({ taskId: task.id, request, command: 'announce' });
    }
    const document = await runtime.document({
      taskId: task.id,
      request: actorA,
    });
    if (
      (document.kind !== 'snapshot' && document.kind !== 'delta') ||
      !document.revision
    )
      throw new Error('expected document revision');
    const delivered: unknown[] = [];
    const subscribed = await runtime.subscribe({
      taskId: task.id,
      request: actorB,
      emit: (event) => delivered.push(event),
    });
    if (subscribed.kind !== 'subscribed')
      throw new Error('expected actor B subscription');
    subscribed.activate();
    armed = true;
    await expect(
      runtime.live({
        taskId: task.id,
        request: actorA,
        command: 'cursor',
        generation: subscribed.initial.generation,
        workingRevision: document.revision,
        selection: { anchor: 0, focus: 0 },
      }),
    ).resolves.toEqual({ kind: 'not-found' });
    armed = false;
    const heartbeat = await runtime.live({
      taskId: task.id,
      request: actorB,
      command: 'heartbeat',
    });
    expect(heartbeat).toMatchObject({
      kind: 'available',
      snapshot: { outcome: 'available', snapshot: { cursors: [] } },
    });
    await vi.waitFor(() =>
      expect(
        delivered
          .filter(
            (
              event,
            ): event is {
              type: string;
              snapshot?: { snapshot?: { cursors?: unknown[] } };
            } =>
              !!event &&
              typeof event === 'object' &&
              (event as { type?: unknown }).type === 'live',
          )
          .flatMap((event) => event.snapshot?.snapshot?.cursors ?? []),
      ).toEqual([]),
    );
    subscribed.unsubscribe();
    await runtime.close();
    store.close();
  });

  test('distinguishes paired-device live actors and renews a same-device TTL closure safely', async () => {
    vi.useFakeTimers();
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const composed = runtimeComposition(store, {
      requestAuthority: {
        resolve: async (request) => {
          const deviceId = request.headers.get('x-room-device');
          return deviceId === 'device-one' || deviceId === 'device-two'
            ? {
                kind: 'granted' as const,
                operatorId: 'operator-1',
                deviceId,
                policyRevision: `credential:${deviceId}`,
              }
            : { kind: 'revoked' as const };
        },
      },
    });
    const first = new Request('http://station', {
      headers: { 'x-room-device': 'device-one' },
    });
    const second = new Request('http://station', {
      headers: { 'x-room-device': 'device-two' },
    });
    vi.setSystemTime(new Date('2026-08-20T00:00:00.000Z'));
    await composed.runtime.discover({ taskId: task.id, request: first });
    await composed.runtime.live({
      taskId: task.id,
      request: first,
      command: 'join',
    });
    await composed.runtime.live({
      taskId: task.id,
      request: first,
      command: 'announce',
    });
    const beforeRefresh = await composed.runtime.recovery({
      taskId: task.id,
      request: first,
    });
    if (beforeRefresh.kind !== 'available')
      throw new Error('expected recovery');
    const priorTtl = (beforeRefresh.value as LiveWorkRecoveryState)
      .lifecycles[0]?.identity.ttlClosureRequestId;
    vi.setSystemTime(new Date('2026-08-20T00:00:10.000Z'));
    await expect(
      composed.runtime.live({
        taskId: task.id,
        request: first,
        command: 'join',
      }),
    ).resolves.toMatchObject({ result: { outcome: 'refreshed' } });
    const afterRefresh = await composed.runtime.recovery({
      taskId: task.id,
      request: first,
    });
    if (afterRefresh.kind !== 'available') throw new Error('expected recovery');
    expect(
      (afterRefresh.value as LiveWorkRecoveryState).lifecycles[0]?.identity
        .ttlClosureRequestId,
    ).not.toBe(priorTtl);

    await composed.runtime.live({
      taskId: task.id,
      request: second,
      command: 'join',
    });
    const secondAnnounced = await composed.runtime.live({
      taskId: task.id,
      request: second,
      command: 'announce',
    });
    if (secondAnnounced.kind !== 'available') throw new Error('expected live');
    expect(
      new Set(
        secondAnnounced.snapshot.outcome === 'available'
          ? secondAnnounced.snapshot.snapshot.participants.map(
              (participant) => participant.actor.actorId,
            )
          : [],
      ).size,
    ).toBe(2);

    // The lapse is recorded only once they have stayed away for the whole
    // absence, with the credential their last join renewed.
    const expiredAfter = async (at: string) => {
      vi.setSystemTime(new Date(at));
      await expect(
        composed.runtime.subscriptionCadence({
          taskId: task.id,
          request: first,
        }),
      ).resolves.toBe(true);
      const history = await composed.runtime.history({
        taskId: task.id,
        request: first,
      });
      if (history.kind !== 'available') throw new Error('expected history');
      return history.records.some(
        (record) =>
          record.body.kind === 'live-work-presence-ended' &&
          record.body.reason === 'expired',
      );
    };
    expect(await expiredAfter('2026-08-20T00:00:41.000Z')).toBe(false);
    expect(await expiredAfter('2026-08-20T12:00:41.000Z')).toBe(true);
    await composed.runtime.close();
    store.close();
  });

  describe('people who go quiet (#6937)', () => {
    const MINUTE = 60_000;
    const makeTempDir = trackTempDirs();
    function quietRoom() {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-08-20T08:00:00.000Z'));
      const directory = makeTempDir('station-room-quiet-');
      const store = new EventStore(join(directory, 'orchestration.sqlite'));
      const signedOut = new Set<string>();
      let changed: ((principalId: string) => void) | undefined;
      const principal = (request: Request) => {
        const deviceId = request.headers.get('x-room-device')!;
        return {
          kind: 'granted' as const,
          operatorId: `person-${deviceId}`,
          deviceId,
          policyRevision: 'credential',
        };
      };
      const start = () =>
        runtimeComposition(store, {
          requestAuthority: {
            resolve: async (request) =>
              signedOut.has(principal(request).deviceId)
                ? { kind: 'revoked' as const }
                : principal(request),
            isCurrent: (request) => !signedOut.has(principal(request).deviceId),
          },
          subscribeMembershipChanges: (listener) => {
            changed = (principalId) =>
              listener({ projectId: task.projectId, principalId, revision: 2 });
            return () => {};
          },
        }).runtime;
      let runtime = start();
      const as = (device: string, tab?: string) => ({
        taskId: task.id,
        request: new Request('http://station', {
          headers: {
            'x-room-device': device,
            ...(tab ? { 'X-Station-Client-Session': tab } : {}),
          },
        }),
      });
      return {
        signedOut,
        membershipChanged: (device: string) => changed?.(`person-${device}`),
        as,
        runtime: () => runtime,
        pass: (ms: number) => vi.setSystemTime(Date.now() + ms),
        async enter(device: string, tab?: string) {
          await runtime.live({ ...as(device, tab), command: 'join' });
          await runtime.live({ ...as(device, tab), command: 'announce' });
        },
        heartbeat: (device: string, tab?: string) =>
          runtime.live({ ...as(device, tab), command: 'heartbeat' }),
        leave: (device: string, tab?: string) =>
          runtime.live({ ...as(device, tab), command: 'depart' }),
        /** How many people someone who is only reading is told are here. */
        async present() {
          const activity = await runtime.liveActivity(as('reader'));
          if (activity.kind !== 'available')
            throw new Error('expected activity');
          return activity.projection.participants.length;
        },
        async recorded() {
          const history = await runtime.history(as('reader'));
          if (history.kind !== 'available') throw new Error('expected history');
          return history.checkpoint.throughSeq;
        },
        async restart() {
          await runtime.close();
          runtime = start();
          // The first reader after a restart settles what it interrupted.
          const subscribed = await runtime.subscribe({
            ...as('reader'),
            emit: () => {},
          });
          if (subscribed.kind !== 'subscribed')
            throw new Error('expected a subscription');
          subscribed.unsubscribe();
        },
        async close() {
          await runtime.close();
          store.close();
        },
      };
    }

    test('a day of hiding one tab adds nothing to the Task history', async () => {
      const HIDES = 50;
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('one'));
        await room.enter('one');
        const before = await room.recorded();
        for (let hide = 0; hide < HIDES; hide += 1) {
          room.pass(10 * MINUTE);
          expect(await room.present()).toBe(0);
          await room.enter('one');
          expect(await room.present()).toBe(1);
        }
        expect(await room.recorded()).toBe(before);

        // The cost this avoids: leaving on purpose is still recorded.
        for (let leave = 0; leave < HIDES; leave += 1) {
          room.pass(10 * MINUTE);
          await room.leave('one');
          await room.enter('one');
        }
        expect(await room.recorded()).toBe(before + 2 * HIDES);
      } finally {
        await room.close();
      }
    });

    test('a visible tab keeps the person present while their other tab is hidden', async () => {
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('one'));
        await room.enter('one');
        const before = await room.recorded();
        // The hidden tab sends nothing; the visible one keeps its cadence.
        for (let beat = 0; beat < 30; beat += 1) {
          room.pass(10_000);
          await room.heartbeat('one');
          expect(await room.present()).toBe(1);
        }
        expect(await room.recorded()).toBe(before);
      } finally {
        await room.close();
      }
    });

    test('closing one of two tabs keeps the person; closing the last one does not', async () => {
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('one'));
        await room.enter('one', 'tab-a');
        await room.enter('one', 'tab-b');
        const before = await room.recorded();
        await room.leave('one', 'tab-a');
        expect(await room.present()).toBe(1);
        expect(await room.recorded()).toBe(before);
        // Straight after: the closed tab must not still count as open.
        await room.leave('one', 'tab-b');
        expect(await room.present()).toBe(0);
        expect(await room.recorded()).toBe(before + 1);
      } finally {
        await room.close();
      }
    });

    test("one person's open tabs never keep another person", async () => {
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('one'));
        for (const person of ['one', 'two'])
          for (const tab of ['tab-a', 'tab-b']) await room.enter(person, tab);
        await room.leave('one', 'tab-a');
        expect(await room.present()).toBe(2);
        await room.leave('one', 'tab-b');
        expect(await room.present()).toBe(1);
        await room.leave('two', 'tab-a');
        expect(await room.present()).toBe(1);
        await room.leave('two', 'tab-b');
        expect(await room.present()).toBe(0);
      } finally {
        await room.close();
      }
    });

    test('a hidden tab does not keep someone who closed the one they were using', async () => {
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('one'));
        await room.enter('one', 'hidden');
        await room.enter('one', 'shown');
        for (let beat = 0; beat < 4; beat += 1) {
          room.pass(10_000);
          await room.heartbeat('one', 'shown');
        }
        await room.leave('one', 'shown');
        expect(await room.present()).toBe(0);
      } finally {
        await room.close();
      }
    });

    test('a client that names no tab still leaves at once', async () => {
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('one'));
        await room.enter('one', 'tab-a');
        await room.leave('one');
        expect(await room.present()).toBe(0);
      } finally {
        await room.close();
      }
    });

    test('an old Task opens on its messages, not on an empty page', async () => {
      const room = quietRoom();
      const page = async (
        cursor?: Parameters<ProjectTaskRoomRuntime['history']>[0]['cursor'],
      ) => {
        const history = await room.runtime().history({
          ...room.as('reader'),
          project: true,
          ...(cursor ? { cursor } : {}),
        });
        if (history.kind !== 'available') throw new Error('expected history');
        return history;
      };
      try {
        await room.runtime().discover(room.as('one'));
        const comeAndGo = async (times: number) => {
          for (let visit = 0; visit < times; visit += 1) {
            await room.enter('one');
            await room.leave('one');
            room.pass(10 * MINUTE);
          }
        };
        const say = async (text: string) => {
          const sent = await room.runtime().message({
            ...room.as('one'),
            proposalId: `say-${text}`,
            occurredAt: new Date().toISOString(),
            text,
          });
          expect(sent.kind).toBe('committed');
        };
        await comeAndGo(120);
        await say('first');
        await comeAndGo(60);
        await say('second');
        // 240 records of coming and going lie before the first message.
        const first = await page();
        expect(first.records.map(({ body }) => body.kind)).toEqual([
          'human-message',
          'human-message',
        ]);
        expect(first.hasMore).toBe(false);
      } finally {
        await room.close();
      }
    });

    test('two devices come and go separately', async () => {
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('laptop'));
        await room.enter('laptop');
        await room.enter('phone');
        expect(await room.present()).toBe(2);
        room.pass(20_000);
        await room.heartbeat('laptop');
        room.pass(20_000);
        expect(await room.present()).toBe(1);
        await room.enter('phone');
        expect(await room.present()).toBe(2);
      } finally {
        await room.close();
      }
    });

    test('a restart records each absence once, however often it restarts', async () => {
      const PEOPLE = 5;
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('reader'));
        for (let person = 0; person < PEOPLE; person += 1)
          await room.enter(`person-${person}`);
        const before = await room.recorded();
        room.pass(MINUTE);
        expect(await room.present()).toBe(0);
        await room.restart();
        expect(await room.present()).toBe(0);
        expect(await room.recorded()).toBe(before + PEOPLE);
        for (let again = 0; again < 3; again += 1) await room.restart();
        expect(await room.recorded()).toBe(before + PEOPLE);
      } finally {
        await room.close();
      }
    });

    test.each([
      { state: 'present', quietFor: 0 },
      { state: 'away', quietFor: 5 * MINUTE },
    ])(
      'someone $state who is signed out is gone at once and cannot return',
      async ({ quietFor }) => {
        const room = quietRoom();
        try {
          await room.runtime().discover(room.as('one'));
          await room.enter('one');
          const before = await room.recorded();
          room.pass(quietFor);
          await room.present();
          room.signedOut.add('one');
          expect(await room.present()).toBe(0);
          await expect(room.heartbeat('one')).resolves.toMatchObject({
            kind: 'not-found',
          });
          expect(await room.present()).toBe(0);
          // The end of their access is recorded now, not after an absence.
          await room
            .runtime()
            .subscribe({ ...room.as('reader'), emit: () => {} });
          await room.runtime().subscriptionCadence(room.as('reader'));
          expect(await room.recorded()).toBe(before + 1);
        } finally {
          await room.close();
        }
      },
    );

    test('everyone watching is told at once when someone is removed', async () => {
      const room = quietRoom();
      try {
        await room.runtime().discover(room.as('reader'));
        await room.enter('one');
        const seen: number[] = [];
        const subscribed = await room.runtime().subscribe({
          ...room.as('reader'),
          emit: (event) => {
            const live = event as {
              type?: string;
              snapshot?: { snapshot?: { participants: unknown[] } };
            };
            if (live.type === 'live' && live.snapshot?.snapshot)
              seen.push(live.snapshot.snapshot.participants.length);
          },
        });
        if (subscribed.kind !== 'subscribed')
          throw new Error('expected a subscription');
        subscribed.activate();
        room.signedOut.add('one');
        room.membershipChanged('one');
        await vi.waitFor(() => expect(seen.at(-1)).toBe(0));
        subscribed.unsubscribe();
      } finally {
        await room.close();
      }
    });
  });

  test('uses one monotonic time for material checkpoints and cadence projections', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const { runtime } = runtimeComposition(store);
    const request = new Request('http://station');
    const seedClock = vi.spyOn(Date, 'now').mockReturnValue(100);
    await runtime.discover({ taskId: task.id, request });
    await runtime.live({
      taskId: task.id,
      request,
      command: 'join',
    });
    seedClock.mockRestore();
    const materialClock = vi
      .spyOn(Date, 'now')
      // Old code sampled this in the pre-effect checkpoint, then used 150 for
      // the command and rejected it against the live session's safe clock.
      .mockReturnValueOnce(200)
      .mockReturnValueOnce(150);
    const announced = await runtime.live({
      taskId: task.id,
      request,
      command: 'announce',
    });
    expect(announced).toMatchObject({
      kind: 'available',
      result: { outcome: 'updated' },
      snapshot: { outcome: 'available' },
    });
    expect(materialClock).toHaveBeenCalledTimes(1);
    materialClock.mockRestore();

    const cadenceClock = vi
      .spyOn(Date, 'now')
      .mockReturnValueOnce(31_000)
      .mockReturnValueOnce(30_000);
    await expect(
      runtime.subscriptionCadence({ taskId: task.id, request }),
    ).resolves.toBe(true);
    expect(cadenceClock).toHaveBeenCalledTimes(1);
    await runtime.close();
    store.close();
  });

  test('reports a cursor read rate limit without misclassifying it as lost authorization', async () => {
    const { runtime } = fixture();
    const request = new Request('http://station');
    const joined = await runtime.live({
      taskId: task.id,
      request,
      command: 'join',
    });
    const document = await runtime.document({ taskId: task.id, request });
    if (
      joined.kind !== 'available' ||
      (document.kind !== 'snapshot' && document.kind !== 'delta')
    )
      throw new Error('Expected joined room document');
    for (let index = 0; index < 119; index++)
      await runtime.live({ taskId: task.id, request, command: 'heartbeat' });
    expect(
      await runtime.live({
        taskId: task.id,
        request,
        command: 'cursor',
        generation: joined.generation,
        workingRevision: document.revision,
        selection: { anchor: 0, focus: 0 },
      }),
    ).toMatchObject({ kind: 'available', result: { outcome: 'rate_limited' } });
  });

  test('admits the intended 120 live transitions per minute', async () => {
    const { runtime } = fixture();
    const request = new Request('http://station');
    await runtime.live({ taskId: task.id, request, command: 'join' });
    let outcome: unknown;
    for (let index = 0; index < 119; index += 1)
      outcome = await runtime.live({
        taskId: task.id,
        request,
        command: 'heartbeat',
      });
    expect(outcome).toMatchObject({ result: { outcome: 'updated' } });
  });

  test('admits 40 paired devices through 80 join and announce commands without internal budget charges', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const store = new EventStore(join(directory, 'orchestration.sqlite'));
    const { runtime } = runtimeComposition(store, {
      requestAuthority: {
        resolve: async (request) => {
          const deviceId = request.headers.get('x-room-device');
          return deviceId && /^device-[0-9]+$/.test(deviceId)
            ? {
                kind: 'granted' as const,
                operatorId: 'operator-1',
                deviceId,
                policyRevision: `credential:${deviceId}`,
              }
            : { kind: 'revoked' as const };
        },
      },
    });
    const requests = Array.from(
      { length: 40 },
      (_, index) =>
        new Request('http://station', {
          headers: { 'x-room-device': `device-${index}` },
        }),
    );
    await runtime.discover({ taskId: task.id, request: requests[0]! });
    for (const request of requests)
      await expect(
        runtime.live({ taskId: task.id, request, command: 'join' }),
      ).resolves.toMatchObject({ result: { outcome: 'joined' } });
    for (const request of requests)
      await expect(
        runtime.live({ taskId: task.id, request, command: 'announce' }),
      ).resolves.toMatchObject({ result: { outcome: 'updated' } });
    await runtime.close();
    store.close();
  }, 30_000);
  test('derives scope and opaque authority from the server request, never the body', async () => {
    const { runtime, calls } = fixture();
    expect(
      await runtime.discover({
        taskId: 'task-1',
        request: new Request('http://station'),
      }),
    ).toMatchObject({
      kind: 'opened',
      scope: {
        projectId: 'project-1',
        projectSlug: 'project',
        taskId: 'task-1',
      },
    });
    await runtime.message({
      taskId: 'task-1',
      request: new Request('http://station'),
      proposalId: 'message-1',
      text: 'hello',
    });
    expect(calls[0]).toMatchObject({
      intent: {
        proposalId: 'message-1',
        body: { kind: 'human-message', text: 'hello' },
      },
    });
    expect(JSON.stringify(calls[0])).not.toContain('operator-1');
  });

  test('rechecks paired-device authority after a recovery checkpoint before material append', async () => {
    const { runtime, calls, recoveryValues } = fixture({
      revokeAfterRecoveryCheckpoint: true,
    });
    const request = new Request('http://station');
    await expect(
      runtime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toMatchObject({ kind: 'available' });
    await expect(
      runtime.live({
        taskId: task.id,
        request,
        command: 'announce',
      }),
    ).resolves.toEqual({ kind: 'not-found' });
    expect(calls).toEqual([]);
    expect(recoveryValues().at(-1)).toMatchObject({
      state: { pending: [] },
      armedIntentIds: [],
    });
    expect(
      (recoveryValues().at(-1) as { authorities?: unknown[] }).authorities,
    ).toHaveLength(1);
  });

  test('returns no live projection when a checkpoint revokes the exact paired device', async () => {
    const { runtime } = fixture({ revokeOnRecoveryWrite: 1 });
    await expect(
      runtime.live({
        taskId: task.id,
        request: new Request('http://station'),
        command: 'join',
      }),
    ).resolves.toEqual({ kind: 'not-found' });
  });

  test('withholds a successful material result when its post-effect checkpoint revokes the device', async () => {
    const { runtime, calls } = fixture({ revokeOnRecoveryWrite: 4 });
    const request = new Request('http://station');
    await runtime.live({ taskId: task.id, request, command: 'join' });
    await expect(
      runtime.live({ taskId: task.id, request, command: 'announce' }),
    ).resolves.toEqual({ kind: 'not-found' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      intent: { body: { kind: 'live-work-started' } },
    });
  });

  test('awaits a finish history settlement before checkpointing its recovery image', async () => {
    const { runtime, calls } = fixture();
    const request = new Request('http://station');
    await runtime.live({
      taskId: task.id,
      request,
      command: 'join',
      requestId: 'join',
    });
    await runtime.live({
      taskId: task.id,
      request,
      command: 'announce',
      requestId: 'announce',
    });
    await expect(
      runtime.live({
        taskId: task.id,
        request,
        command: 'finish',
        requestId: 'finish',
        outcome: 'completed',
      }),
    ).resolves.toMatchObject({
      kind: 'available',
      result: { outcome: 'updated' },
    });
    expect(
      calls.some(
        (call) =>
          (call as { intent?: { body?: { kind?: string } } }).intent?.body
            ?.kind === 'live-work-finished',
      ),
    ).toBe(true);
  });

  test('makes missing task, changed authority, and hosted mode content-free unavailable', async () => {
    const ordinary = fixture().runtime;
    expect(
      await ordinary.discover({
        taskId: 'missing',
        request: new Request('http://station'),
      }),
    ).toEqual({ kind: 'not-found' });
    expect(
      await fixture({ revoked: true }).runtime.discover({
        taskId: 'task-1',
        request: new Request('http://station'),
      }),
    ).toEqual({ kind: 'not-found' });
    expect(
      await fixture({ hosted: true }).runtime.discover({
        taskId: 'task-1',
        request: new Request('http://station'),
      }),
    ).toEqual({ kind: 'not-found' });
  });

  test('revalidates the exact request principal after a working-state read before disclosure', async () => {
    let revoked = false;
    const guarded = new ProjectTaskRoomRuntime({
      taskGraph: { readTaskView: (id) => (id === task.id ? task : null) },
      projectForId: (id) =>
        id === task.projectId ? { id, slug: 'project' } : undefined,
      history: () =>
        ({
          open: async () => ({ kind: 'unavailable' }),
          read: async () => ({ kind: 'unavailable' }),
          append: async () => ({ kind: 'unavailable' }),
          close: async () => ({ kind: 'closed' }),
        }) as ProjectTaskRoomAuthority,
      working: {
        readRevisionOrdinals: async () => ({ kind: 'unavailable' as const }),
        read: async () => {
          revoked = true;
          return { kind: 'snapshot' as const, revision: 'one', text: 'secret' };
        },
        settle: async () => ({ kind: 'unavailable' as const }),
        receipt: async () => ({ kind: 'missing' as const }),
        readRevisionPublication: async () => ({ kind: 'missing' as const }),
        markRevisionPublication: async () => 'unavailable' as const,
        removeRevisionPublication: async () => 'unavailable' as const,
        recovery: async () => 'unavailable' as const,
        readRecovery: async () => ({ kind: 'unavailable' as const }),
        privateSnapshot: async () => undefined,
        agentLifecycle: async () => 'stored' as const,
        readAgentLifecycles: async () => [],
        removeAgentLifecycle: async () => 'removed' as const,
        watch: () => () => {},
        close: async () => {},
      },
      requestAuthority: {
        resolve: async () =>
          revoked
            ? { kind: 'revoked' as const }
            : {
                kind: 'granted' as const,
                operatorId: 'operator-1',
                deviceId: 'device-1',
                policyRevision: 'pairing-v1',
              },
      },
    });
    await expect(
      guarded.document({
        taskId: task.id,
        request: new Request('http://station'),
      }),
    ).resolves.toEqual({ kind: 'not-found' });
    await guarded.close();
  });

  test('releases the membership listener when subscription setup throws', async () => {
    let active = 0;
    const { runtime } = fixture({
      subscribeMembershipChanges: () => {
        active += 1;
        return () => {
          active -= 1;
        };
      },
      failTaskReadAfterWorkingRead: true,
    });
    try {
      await expect(
        runtime.subscribe({
          taskId: task.id,
          request: new Request('http://station'),
          emit: () => {},
        }),
      ).rejects.toThrow('Task graph read failed');
      expect(active).toBe(0);
    } finally {
      await runtime.close();
    }
  });

  test('releases the room watch immediately when initial subscription authorization fails', async () => {
    const { runtime, watches, unwatches } = fixture({
      revokeAfterWorkingRead: true,
    });
    await expect(
      runtime.subscribe({
        taskId: task.id,
        request: new Request('http://station'),
        emit: () => {},
      }),
    ).resolves.toEqual({ kind: 'not-found' });
    expect(watches()).toBe(1);
    expect(unwatches()).toBe(1);
    await runtime.close();
    expect(unwatches()).toBe(1);
  });

  test('shared listeners only see committed public changes to their own Task', async () => {
    const { runtime } = fixture({ receipt: 'duplicate' });
    const request = new Request('http://station');
    const here = vi.fn();
    const elsewhere = vi.fn();
    const stop = runtime.watchSharedTask(task.id, here);
    const stopOther = runtime.watchSharedTask('another-task', elsewhere);
    try {
      const plan = await runtime.editPlan({
        taskId: task.id,
        request,
        intentId: 'private-edit',
        desiredText: 'Private edit until saved',
        selection: { anchor: 0, focus: 0 },
      });
      if (plan.kind !== 'planned') throw new Error('Expected edit plan');
      const edit = {
        taskId: task.id,
        request,
        intentId: plan.intentId,
        intentDigest: plan.digest,
      };
      expect(
        (await runtime.submitBatch({ ...edit, intentDigest: '0'.repeat(64) }))
          .kind,
      ).toBe('rejected');
      expect(
        (await runtime.submitBatch({ ...edit, intentId: 'restored-intent' }))
          .kind,
      ).toBe('duplicate');
      expect(
        (
          await runtime.message({
            taskId: task.id,
            request,
            proposalId: 'private-agent-turn',
            text: 'private context',
            correlationId: 'private',
          })
        ).kind,
      ).toBe('committed');
      expect(here).not.toHaveBeenCalled();
      expect((await runtime.submitBatch(edit)).kind).toBe('committed');
      expect(here.mock.calls).toEqual([['document']]);
      expect(
        (
          await runtime.message({
            taskId: task.id,
            request,
            proposalId: 'public-message',
            text: 'public discussion',
          })
        ).kind,
      ).toBe('committed');
      expect(here.mock.calls).toEqual([['document'], ['history']]);
      expect(elsewhere).not.toHaveBeenCalled();
      stop();
      expect(
        (
          await runtime.message({
            taskId: task.id,
            request,
            proposalId: 'after-unsubscribe',
            text: 'last message',
          })
        ).kind,
      ).toBe('committed');
      expect(here).toHaveBeenCalledTimes(2);
    } finally {
      stopOther();
      stop();
      await runtime.close();
    }
  });

  test('plans atom operations privately and settles only the exact issued receipt', async () => {
    const { runtime, settled } = fixture();
    const request = new Request('http://station');
    const plan = await runtime.editPlan({
      taskId: 'task-1',
      request,
      intentId: 'browser-intent',
      desiredText: 'hello',
      selection: { anchor: 5, focus: 5 },
    });
    expect(plan).toMatchObject({
      kind: 'planned',
      optimistic: { text: 'hello' },
      operationCount: 1,
    });
    expect(JSON.stringify(plan)).not.toContain('operationId');
    if (plan.kind !== 'planned') throw new Error('expected plan');
    expect(
      await runtime.submitBatch({
        taskId: 'task-1',
        request,
        intentId: plan.intentId,
        intentDigest: '0'.repeat(64),
      }),
    ).toEqual({ kind: 'rejected' });
    expect(
      await runtime.submitBatch({
        taskId: 'task-1',
        request,
        intentId: plan.intentId,
        intentDigest: plan.digest,
      }),
    ).toMatchObject({ kind: 'committed', text: 'next' });
    expect(settled).toHaveLength(1);
    expect(JSON.stringify(settled[0])).toContain('hello');
    expect(
      await runtime.submitBatch({
        taskId: 'task-1',
        request,
        intentId: plan.intentId,
        intentDigest: plan.digest,
      }),
    ).toMatchObject({ kind: 'committed' });
    expect(settled).toHaveLength(2);
  });

  test('does not hold a durable document projection behind an ephemeral live reauthorization', async () => {
    let holdLiveDelivery = false;
    let liveDeliveryBlocked = false;
    let liveDeliveryHeld = false;
    let releaseLiveDelivery = () => {};
    const liveDeliveryGate = new Promise<void>((resolve) => {
      releaseLiveDelivery = resolve;
    });
    const authority: ProjectTaskRoomRequestAuthority = {
      resolve: async (request) => {
        if (
          holdLiveDelivery &&
          !liveDeliveryHeld &&
          request.headers.get('x-room-device') === 'slow-subscriber'
        ) {
          liveDeliveryHeld = true;
          liveDeliveryBlocked = true;
          await liveDeliveryGate;
        }
        return {
          kind: 'granted',
          operatorId: 'operator-1',
          deviceId: request.headers.get('x-room-device') ?? 'writer',
          policyRevision: 'pairing-v1',
        };
      },
    };
    const { runtime } = fixture({ requestAuthority: authority });
    const writer = new Request('http://station', {
      headers: { 'x-room-device': 'writer' },
    });
    const subscriber = new Request('http://station', {
      headers: { 'x-room-device': 'slow-subscriber' },
    });
    const delivered: unknown[] = [];
    const subscription = await runtime.subscribe({
      taskId: task.id,
      request: subscriber,
      emit: (event) => delivered.push(event),
    });
    if (subscription.kind !== 'subscribed')
      throw new Error('expected subscription');
    subscription.activate();

    holdLiveDelivery = true;
    await runtime.live({
      taskId: task.id,
      request: writer,
      command: 'typing',
      active: true,
    });
    await vi.waitFor(() => expect(liveDeliveryBlocked).toBe(true));

    try {
      const plan = await runtime.editPlan({
        taskId: task.id,
        request: writer,
        intentId: 'prioritized-document',
        desiredText: 'durable text',
        selection: { anchor: 12, focus: 12 },
      });
      if (plan.kind !== 'planned') throw new Error('expected edit plan');
      await expect(
        runtime.submitBatch({
          taskId: task.id,
          request: writer,
          intentId: plan.intentId,
          intentDigest: plan.digest,
        }),
      ).resolves.toMatchObject({ kind: 'committed', text: 'next' });
      await vi.waitFor(() =>
        expect(
          delivered.some(
            (event) =>
              !!event &&
              typeof event === 'object' &&
              (event as { type?: unknown }).type === 'document',
          ),
        ).toBe(true),
      );
    } finally {
      releaseLiveDelivery();
      subscription.unsubscribe();
      await runtime.close();
    }
  });

  test('reauthorizes a durable document delivery exactly once', async () => {
    const resolvedDevices: string[] = [];
    const authority: ProjectTaskRoomRequestAuthority = {
      resolve: async (request) => {
        const deviceId = request.headers.get('x-room-device') ?? 'writer';
        resolvedDevices.push(deviceId);
        return {
          kind: 'granted',
          operatorId: 'operator-1',
          deviceId,
          policyRevision: 'pairing-v1',
        };
      },
    };
    const { runtime } = fixture({ requestAuthority: authority });
    const writer = new Request('http://station', {
      headers: { 'x-room-device': 'writer' },
    });
    const subscriber = new Request('http://station', {
      headers: { 'x-room-device': 'subscriber' },
    });
    const delivered: unknown[] = [];
    const subscription = await runtime.subscribe({
      taskId: task.id,
      request: subscriber,
      emit: (event) => delivered.push(event),
    });
    if (subscription.kind !== 'subscribed')
      throw new Error('expected subscription');
    subscription.activate();
    resolvedDevices.length = 0;

    try {
      const plan = await runtime.editPlan({
        taskId: task.id,
        request: writer,
        intentId: 'single-delivery-authorization',
        desiredText: 'durable text',
        selection: { anchor: 12, focus: 12 },
      });
      if (plan.kind !== 'planned') throw new Error('expected edit plan');
      await runtime.submitBatch({
        taskId: task.id,
        request: writer,
        intentId: plan.intentId,
        intentDigest: plan.digest,
      });
      await vi.waitFor(() =>
        expect(
          delivered.some(
            (event) =>
              !!event &&
              typeof event === 'object' &&
              (event as { type?: unknown }).type === 'document',
          ),
        ).toBe(true),
      );
      expect(
        resolvedDevices.filter((device) => device === 'subscriber'),
      ).toHaveLength(1);
    } finally {
      subscription.unsubscribe();
      await runtime.close();
    }
  });

  test('returns a durable duplicate after restart without retaining atom operations', async () => {
    const { runtime } = fixture({ receipt: 'duplicate' });
    const durableSettlement = vi.fn();
    expect(
      await runtime.submitBatch({
        taskId: 'task-1',
        request: new Request('http://station'),
        intentId: 'settled-before-restart',
        intentDigest: 'a'.repeat(64),
        onDurableSettlementForDiagnostic: durableSettlement,
      }),
    ).toMatchObject({ kind: 'duplicate', text: 'hello' });
    expect(durableSettlement).toHaveBeenCalledOnce();
  });

  test('fails closed rather than publishing a room from corrupt recovery state', async () => {
    const { runtime } = fixture({ corruptRecovery: true });
    expect(
      await runtime.live({
        taskId: 'task-1',
        request: new Request('http://station'),
        command: 'join',
      }),
    ).toEqual({ kind: 'unavailable' });
  });

  test('fails closed when a valid-shaped recovery image is bound to another room row', async () => {
    const documentId = `project-task-document-v1:${createHash('sha256')
      .update('project-1\u0000task-1')
      .digest('hex')}`;
    const scope = {
      projectId: 'project-1',
      taskId: 'task-1',
      surfaceId: documentId,
      sessionId: 'old-generation',
      channelId: `room:${documentId}`,
    };
    const source = new LiveWorkSession(
      scope,
      {},
      {},
      {
        recoveryAuthority: { authorize: () => true },
      },
    );
    const exported = source.exportRecovery(
      { kind: 'system', recoveryId: 'room-recovery:old-generation', scope },
      1,
    );
    if (exported.outcome !== 'available') throw new Error('expected recovery');
    const { runtime, calls } = fixture({
      recoveryValue: {
        ...exported.state,
        scope: { ...exported.state.scope, projectId: 'foreign-project' },
      },
    });
    await expect(
      runtime.live({
        taskId: task.id,
        request: new Request('http://station'),
        command: 'join',
      }),
    ).resolves.toEqual({ kind: 'unavailable' });
    expect(calls).toEqual([]);
  });

  test('close fences a recovery still awaiting its private persistence read', async () => {
    let release: ((value: { kind: 'unavailable' }) => void) | undefined;
    const pending = new Promise<{ kind: 'unavailable' }>((resolve) => {
      release = resolve;
    });
    const { runtime } = fixture({ readRecovery: async () => pending });
    const attempt = runtime.live({
      taskId: 'task-1',
      request: new Request('http://station'),
      command: 'join',
    });
    await runtime.close();
    release?.({ kind: 'unavailable' });
    await expect(attempt).resolves.toEqual({ kind: 'unavailable' });
  });

  test('retries a material pending intent once, then starts a fresh room without presence', async () => {
    const documentId = `project-task-document-v1:${createHash('sha256')
      .update('project-1\u0000task-1')
      .digest('hex')}`;
    const scope = {
      projectId: 'project-1',
      taskId: 'task-1',
      surfaceId: documentId,
      sessionId: 'old-generation',
      channelId: `room:${documentId}`,
    };
    const actorId = `human:${createHash('sha256')
      .update('operator-1\u0000device-1')
      .digest('hex')}`;
    let sourceHistoryAttempts = 0;
    const source = new LiveWorkSession(
      scope,
      {},
      {
        history: {
          asynchronous: true,
          commit: async () =>
            ++sourceHistoryAttempts === 1
              ? { state: 'committed', receipt: {} }
              : { state: 'indeterminate' },
        },
      },
      {
        identityAuthority: {
          resolve: ({ actorId }) => ({
            state: 'AVAILABLE',
            identity: {
              actor: { actorId, kind: 'human', label: actorId },
              occurrenceId: `old-generation:${actorId}`,
              sessionId: 'old-generation',
              workName: 'Recovered work',
              workState: 'working',
              startedAt: 1,
              ttlClosureRequestId: 'old-generation:ttl',
            },
          }),
        },
        recoveryAuthority: { authorize: () => true },
      },
    );
    const authorization = {
      actorId,
      scope,
      capabilities: new Set([
        'join',
        'announce',
        'write',
        'read',
        'history-read',
      ] as const),
    };
    expect(
      source.join({ actorId, requestId: 'join' }, authorization, 1),
    ).toMatchObject({ outcome: 'joined' });
    expect(
      await source.announceAsync(
        { actorId, requestId: 'announce' },
        authorization,
        2,
      ),
    ).toMatchObject({ outcome: 'updated' });
    expect(
      source.finish(
        { actorId, requestId: 'finish', outcome: 'completed' },
        authorization,
        3,
      ),
    ).toMatchObject({ outcome: 'degraded' });
    const recovered = source.exportRecovery(
      { kind: 'system', recoveryId: 'room-recovery:old-generation', scope },
      4,
    );
    if (recovered.outcome !== 'available') throw new Error('expected recovery');
    const { runtime, calls } = fixture({
      recoveryValue: {
        schemaVersion: 'station.project-task-room-runtime-recovery/v1',
        state: recovered.state,
        armedIntentIds: recovered.state.pending.map(
          (pending) => pending.intent.intentId,
        ),
        authorities: [
          {
            token: 'finish',
            principal: {
              kind: 'granted',
              operatorId: 'operator-1',
              deviceId: 'device-1',
              policyRevision: 'pairing-v1',
            },
          },
          {
            token: 'old-generation:ttl',
            principal: {
              kind: 'granted',
              operatorId: 'operator-1',
              deviceId: 'device-1',
              policyRevision: 'pairing-v1',
            },
          },
        ],
      },
    });
    const joined = await runtime.live({
      taskId: 'task-1',
      request: new Request('http://station'),
      command: 'join',
    });
    expect(
      calls.filter(
        (call) =>
          (call as { intent?: { body?: { kind?: string } } }).intent?.body
            ?.kind === 'live-work-finished',
      ),
    ).toHaveLength(1);
    expect(joined).toMatchObject({
      kind: 'available',
      result: { outcome: 'joined' },
    });
    if (joined.kind !== 'available') throw new Error('expected fresh room');
    expect(joined.generation).not.toBe('old-generation');
    expect(joined.snapshot).toMatchObject({
      outcome: 'available',
      snapshot: { participants: [{ actor: { actorId: expect.any(String) } }] },
    });
  });

  test('persists a successful announce lifecycle before restart so its TTL closure emits exactly once', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const path = join(directory, 'orchestration.sqlite');
    const request = new Request('http://station');
    const sourceStore = new EventStore(path);
    const source = runtimeComposition(sourceStore);
    await source.runtime.discover({ taskId: task.id, request });
    await source.runtime.live({ taskId: task.id, request, command: 'join' });
    await expect(
      source.runtime.live({ taskId: task.id, request, command: 'announce' }),
    ).resolves.toMatchObject({ result: { outcome: 'updated' } });
    await source.runtime.close();
    sourceStore.close();

    const restartedStore = new EventStore(path);
    const restarted = runtimeComposition(restartedStore);
    await expect(
      restarted.runtime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toMatchObject({ result: { outcome: 'joined' } });
    const recoveredHistory = await restarted.runtime.history({
      taskId: task.id,
      request,
    });
    if (recoveredHistory.kind !== 'available')
      throw new Error('expected durable history');
    expect(
      recoveredHistory.records.filter(
        (record) => record.body.kind === 'live-work-started',
      ),
    ).toHaveLength(1);
    expect(
      recoveredHistory.records.filter(
        (record) => record.body.kind === 'live-work-presence-ended',
      ),
    ).toHaveLength(1);
    await restarted.runtime.close();
    restartedStore.close();

    const secondStore = new EventStore(path);
    const second = runtimeComposition(secondStore);
    const dedupedHistory = await second.runtime.history({
      taskId: task.id,
      request,
    });
    if (dedupedHistory.kind !== 'available')
      throw new Error('expected durable history');
    expect(
      dedupedHistory.records.filter(
        (record) => record.body.kind === 'live-work-presence-ended',
      ),
    ).toHaveLength(1);
    await second.runtime.close();
    secondStore.close();
  }, 20_000);

  test('hard-exit after durable start reconstructs exactly one closure with no pending recovery', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const path = join(directory, 'orchestration.sqlite');
    const child = hardExitRoomRuntime(path, 'post-commit');
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(86);

    const restartedStore = new EventStore(path);
    const restarted = runtimeComposition(restartedStore);
    const request = new Request('http://station');
    await expect(
      restarted.runtime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toMatchObject({ result: { outcome: 'joined' } });
    const history = await restarted.runtime.history({
      taskId: task.id,
      request,
    });
    if (history.kind !== 'available') throw new Error('expected history');
    expect(
      history.records.filter(
        (record) => record.body.kind === 'live-work-started',
      ),
    ).toHaveLength(1);
    expect(
      history.records.filter(
        (record) => record.body.kind === 'live-work-presence-ended',
      ),
    ).toHaveLength(1);
    const recovery = await restarted.runtime.recovery({
      taskId: task.id,
      request,
    });
    expect(recovery).toMatchObject({
      kind: 'available',
      value: { pending: [] },
    });
    await restarted.runtime.close();
    restartedStore.close();
  }, 30_000);

  test('hard-exit after an unarmed prepared write never replays a revoked start', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const path = join(directory, 'orchestration.sqlite');
    const child = hardExitRoomRuntime(path, 'prepared');
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(88);

    const restartedStore = new EventStore(path);
    const restarted = runtimeComposition(restartedStore);
    const request = new Request('http://station');
    await expect(
      restarted.runtime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toMatchObject({ result: { outcome: 'joined' } });
    const history = await restarted.runtime.history({
      taskId: task.id,
      request,
    });
    if (history.kind !== 'available') throw new Error('expected history');
    expect(
      history.records.filter(
        (record) => record.body.kind === 'live-work-started',
      ),
    ).toHaveLength(0);
    const recovery = await restarted.runtime.recovery({
      taskId: task.id,
      request,
    });
    expect(recovery).toMatchObject({
      kind: 'available',
      value: { pending: [] },
    });
    await restarted.runtime.close();
    restartedStore.close();
  }, 30_000);

  test('discarding one unarmed prepared block preserves an earlier armed participant closure', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const path = join(directory, 'orchestration.sqlite');
    const child = hardExitRoomRuntime(path, 'mixed-prepared');
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(88);

    const restartedStore = new EventStore(path);
    const restarted = runtimeComposition(restartedStore);
    const request = new Request('http://station');
    await expect(
      restarted.runtime.live({ taskId: task.id, request, command: 'join' }),
    ).resolves.toMatchObject({ result: { outcome: 'joined' } });
    const history = await restarted.runtime.history({
      taskId: task.id,
      request,
    });
    if (history.kind !== 'available') throw new Error('expected history');
    expect(
      history.records.filter(
        (record) => record.body.kind === 'live-work-started',
      ),
    ).toHaveLength(1);
    expect(
      history.records.filter(
        (record) => record.body.kind === 'live-work-presence-ended',
      ),
    ).toHaveLength(1);
    const recovery = await restarted.runtime.recovery({
      taskId: task.id,
      request,
    });
    expect(recovery).toMatchObject({
      kind: 'available',
      value: { pending: [] },
    });
    await restarted.runtime.close();
    restartedStore.close();
  }, 30_000);

  test('recovers a post-commit lost room response across real EventStore instances without duplicating history', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'station-room-runtime-'));
    directories.push(directory);
    const path = join(directory, 'orchestration.sqlite');
    const request = new Request('http://station');
    const sourceStore = new EventStore(path);
    const source = runtimeComposition(sourceStore, {
      unavailableAfterCommitOnce: true,
    });

    await expect(
      source.runtime.discover({ taskId: task.id, request }),
    ).resolves.toMatchObject({ kind: 'opened' });
    expect(
      await source.runtime.live({
        taskId: task.id,
        request,
        command: 'join',
        requestId: 'join-before-loss',
      }),
    ).toMatchObject({ kind: 'available', result: { outcome: 'joined' } });
    const lost = await source.runtime.live({
      taskId: task.id,
      request,
      command: 'announce',
      requestId: 'stable-announce-proposal',
    });
    expect(lost).toMatchObject({
      kind: 'available',
      result: { outcome: 'degraded', state: 'indeterminate' },
    });
    if (lost.kind !== 'available') throw new Error('expected live room');
    const sourceRecovery = await source.runtime.recovery({
      taskId: task.id,
      request,
    });
    if (sourceRecovery.kind !== 'available')
      throw new Error('expected pending recovery');
    const sourcePending = sourceRecovery.value as LiveWorkRecoveryState;
    expect(sourceRecovery.generation).toBe(lost.generation);
    const pendingAnnouncement = sourcePending.pending.find(
      (pending) => pending.intent.kind === 'announce',
    );
    expect(pendingAnnouncement).toMatchObject({
      intent: { intentId: expect.any(String), kind: 'announce' },
    });
    if (!pendingAnnouncement) throw new Error('expected pending announce');

    await expect(source.runtime.close()).resolves.toEqual({ kind: 'closed' });
    expect(sourceStore.close()).toEqual({ kind: 'closed' });

    const restartedStore = new EventStore(path);
    const restarted = runtimeComposition(restartedStore);
    const subscribed = await restarted.runtime.subscribe({
      taskId: task.id,
      request,
      emit: () => {},
    });
    expect(subscribed).toMatchObject({
      kind: 'subscribed',
      initial: {
        generation: expect.any(String),
        live: {
          outcome: 'available',
          snapshot: { participants: [], panes: [], cursors: [], typing: [] },
        },
      },
    });
    if (subscribed.kind !== 'subscribed')
      throw new Error('expected subscription');
    expect(subscribed.initial.generation).not.toBe(lost.generation);
    // A real history append revalidates at admission, before dispatch, and
    // immediately before its SQLite commit. One three-check retry reached the
    // durable identity, whose single record below proves it was a duplicate.
    expect(restarted.lifecycleAppendChecks()).toBeGreaterThan(0);
    expect(restarted.appendOutcomes()).toContain('duplicate');

    const recovered = await restarted.runtime.recovery({
      taskId: task.id,
      request,
    });
    expect(recovered).toMatchObject({
      kind: 'available',
      value: { pending: [] },
    });
    const durable = await restarted.runtime.history({
      taskId: task.id,
      request,
    });
    expect(durable).toMatchObject({ kind: 'available' });
    if (durable.kind !== 'available') throw new Error('expected history');
    const recoveredAnnouncement = durable.records.filter(
      (record) =>
        record.envelope.proposal.proposalId ===
        pendingAnnouncement.intent.intentId,
    );
    expect(recoveredAnnouncement).toHaveLength(1);
    expect(
      await restarted.runtime.live({
        taskId: task.id,
        request,
        command: 'join',
        requestId: 'join-after-recovery',
      }),
    ).toMatchObject({ kind: 'available', result: { outcome: 'joined' } });

    subscribed.unsubscribe();
    await expect(restarted.runtime.close()).resolves.toEqual({
      kind: 'closed',
    });
    expect(restartedStore.close()).toEqual({ kind: 'closed' });
  }, 20_000);
});

test('feedback delivery rechecks authority and Task incarnation after a durable append settles', async () => {
  const path = join(
    makeTempDir('station-feedback-delivery-'),
    'orchestration.sqlite',
  );
  const store = new EventStore(path);
  const currentTask: TaskRecord = { ...task };
  let revokeAfterAppend = false;
  let revoked = false;
  const validate = vi.fn(async () => 'admitted' as const);
  const { runtime } = runtimeComposition(store, {
    taskRecord: currentTask,
    outputFeedbackTargets: { validate },
    requestAuthority: {
      resolve: async () =>
        revoked
          ? { kind: 'revoked' }
          : {
              kind: 'granted',
              operatorId: 'operator-1',
              deviceId: 'device-1',
              policyRevision: 'pairing-v1',
            },
    },
    afterAppend: () => {
      if (revokeAfterAppend) revoked = true;
    },
  });
  const request = new Request('http://station');
  const input = {
    taskId: task.id,
    request,
    proposalId: 'exact-review',
    occurredAt: '2026-10-03T00:00:00.000Z',
    feedback: {
      kind: 'output-feedback' as const,
      target: {
        outputId: 'output-1',
        digest: `sha256:${'a'.repeat(64)}` as const,
        taskCreatedAt: task.createdAt,
      },
      review: 'accepted' as const,
      text: 'Human statement',
    },
  };
  try {
    expect((await runtime.discover({ taskId: task.id, request })).kind).toBe(
      'opened',
    );
    revokeAfterAppend = true;
    expect(await runtime.outputFeedback(input)).toEqual({ kind: 'not-found' });
    const db = new DatabaseSync(path);
    expect(
      db
        .prepare(
          'SELECT proposal_id FROM project_task_room_records WHERE proposal_id=?',
        )
        .get(input.proposalId),
    ).toEqual({ proposal_id: input.proposalId });
    db.close();
    expect(validate).toHaveBeenCalledOnce();
    revoked = false;
    revokeAfterAppend = false;
    expect((await runtime.outputFeedback(input)).kind).toBe('duplicate');
    expect(validate).toHaveBeenCalledOnce();
    currentTask.createdAt = '2026-10-03T01:00:00.000Z';
    expect(await runtime.outputFeedback(input)).toEqual({ kind: 'not-found' });
    expect(validate).toHaveBeenCalledOnce();
  } finally {
    await runtime.close();
    store.close();
  }
});

describe('shared room answers', () => {
  async function boundRoom(
    options: Parameters<typeof runtimeComposition>[1] = {},
  ) {
    const store = new EventStore(
      join(makeTempDir('shared-answer-'), 'events.sqlite'),
    );
    const epoch = store.eventStreamEpoch();
    const turn: SharedTaskRoomTurn = {
      sessionId: 'shared-session',
      turnId: 'first-turn',
      claimId: 'claim',
      roomProjectId: options.taskRecord?.projectId ?? task.projectId,
      shareId: 'share',
      thread: {
        projectId: task.projectId,
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        conversationId: 'shared-thread',
        originSessionId: 'shared-session',
      },
      actorId: 'member-alice',
      operationId: 'operation',
      inputDigest: 'a'.repeat(64),
      inferenceDigest: 'b'.repeat(64),
      agentId: 'reviewer',
      modelId: 'selected-model',
      definitionFingerprint: `sha256:${'c'.repeat(64)}`,
      computeDigest: 'd'.repeat(64),
      agent: {
        kind: 'agent',
        subject: 'reviewer',
        epoch,
        generation: 1,
        digest: 'e'.repeat(64),
      },
      compute: {
        kind: 'provider',
        subject: 'approved-provider',
        epoch,
        generation: 1,
        digest: 'f'.repeat(64),
      },
    };
    expect(await store.bindSharedTaskRoomTurn(turn, () => true)).toEqual({
      kind: 'bound',
    });
    const composition = runtimeComposition(store, {
      sharedTurns: true,
      ...options,
    });
    return {
      ...composition,
      store,
      turn,
      close: async () => {
        await composition.runtime.close();
        store.close();
      },
    };
  }
  const current = () => true;

  test('publishes the exact retained text once and never hydrates a personal run for the shared actor', async () => {
    const readAgentRequests = vi.fn(async () => []);
    const readAgentLifecycle = vi.fn(async () => undefined);
    const { runtime, turn, close, appendOutcomes } = await boundRoom({
      readAgentRequests,
      readAgentLifecycle,
      taskRecord: { ...task, projectId: 'project' },
    });
    try {
      const emit = vi.fn();
      const request = new Request('http://station');
      expect(
        await runtime.discover({ taskId: task.id, request }),
      ).toMatchObject({ kind: 'opened' });
      const subscription = await runtime.subscribe({
        request,
        taskId: task.id,
        emit,
      });
      if (subscription.kind !== 'subscribed')
        throw new Error('expected a room subscription');
      subscription.activate();
      readAgentRequests.mockClear();
      const markdown = 'A 🌱 **shared** answer.\n';
      const answer = await runtime.publishSharedAnswer(turn, markdown, current);
      expect(isSharedResultRef(answer)).toBe(true);
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'history',
          records: [
            expect.objectContaining({
              body: { kind: 'human-message', text: markdown },
            }),
          ],
        }),
      );
      subscription.unsubscribe();
      const record = await runtime.readSharedAnswer(turn, current);
      expect(record).toMatchObject({
        principal: {
          kind: 'agent',
          agentId: turn.agentId,
          ownerOperatorId: turn.actorId,
        },
        scope: { projectId: 'project', taskId: task.id },
        body: { kind: 'human-message', text: markdown },
      });
      expect(answer).toMatchObject({
        ...turn.thread,
        sessionId: turn.sessionId,
        turnId: turn.turnId,
        sequence: record?.envelope.seq,
        proposalDigest: record?.envelope.proposalDigest,
        contentDigest: createHash('sha256').update(markdown).digest('hex'),
      });
      expect(
        await runtime.publishSharedAnswer(turn, markdown, current),
      ).toEqual(answer);
      expect(
        await runtime.publishSharedAnswer(turn, 'Replacement', current),
      ).toBeUndefined();
      expect(appendOutcomes()).toEqual(['committed']);
      const history = await runtime.history({
        taskId: task.id,
        request: new Request('http://station'),
        project: true,
      });
      expect(history).toMatchObject({
        kind: 'available',
        records: [{ body: { text: markdown } }],
      });
      expect(JSON.stringify(history)).not.toContain(turn.sessionId);
      expect(JSON.stringify(history)).not.toContain(turn.actorId);
      expect(readAgentRequests).not.toHaveBeenCalled();
      expect(readAgentLifecycle).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  test('rejects stale bindings and unrepresentable answers before append', async () => {
    const taskRecord: TaskRecord = { ...task };
    const { runtime, turn, close, appendOutcomes } = await boundRoom({
      taskRecord,
    });
    try {
      for (const changed of [
        { shareId: 'other' },
        { actorId: 'other' },
        { agentId: 'other' },
        { inferenceDigest: '0'.repeat(64) },
      ]) {
        expect(
          await runtime.publishSharedAnswer(
            { ...turn, ...changed },
            'Answer',
            current,
          ),
        ).toBeUndefined();
      }
      for (const text of ['', '\ud800', '🌱'.repeat(2049), '"'.repeat(8192)]) {
        expect(
          await runtime.publishSharedAnswer(turn, text, current),
        ).toBeUndefined();
      }
      taskRecord.createdAt = '2026-10-30T00:00:00.000Z';
      expect(
        await runtime.publishSharedAnswer(turn, 'Stale incarnation', current),
      ).toBeUndefined();
      expect(appendOutcomes()).toEqual([]);
    } finally {
      await close();
    }
  });

  test('an agent revalidation refusal cannot be mistaken for a missing answer', async () => {
    let active = true;
    const revalidating = vi.fn((checking: boolean) => {
      active = !checking;
    });
    const { runtime, turn, close, appendOutcomes } = await boundRoom({
      revalidating,
    });
    try {
      expect(
        await runtime.publishSharedAnswer(turn, 'Lost access', () => active),
      ).toBeUndefined();
      expect(revalidating).toHaveBeenCalledWith(true);
      expect(active).toBe(true);
      expect(appendOutcomes()).toEqual([]);
      expect(await runtime.readSharedAnswer(turn, current)).toBeUndefined();
    } finally {
      await close();
    }
  });

  test('a personal Task association cannot substitute for a missing shared binding reader', async () => {
    const { runtime, turn, close, appendOutcomes } = await boundRoom({
      sharedTurns: false,
      taskRecord: { ...task, agentId: 'reviewer', sessionId: 'shared-session' },
    });
    try {
      expect(
        await runtime.publishSharedAnswer(turn, 'Unauthorized', current),
      ).toBeUndefined();
      expect(appendOutcomes()).toEqual([]);
    } finally {
      await close();
    }
  });

  test('withdrawal at SQLite admission stops the write even after the room was opened', async () => {
    let active = true;
    const beforeAdmission = vi.fn(() => {
      active = false;
    });
    const { runtime, turn, close, appendOutcomes } = await boundRoom({
      beforeAdmission,
    });
    try {
      expect(
        await runtime.publishSharedAnswer(turn, 'Revoked', () => active),
      ).toBeUndefined();
      expect(beforeAdmission).toHaveBeenCalledOnce();
      expect(appendOutcomes()).toEqual(['denied']);
      expect(await runtime.readSharedAnswer(turn, current)).toBeUndefined();
    } finally {
      await close();
    }
  });

  test('recovers a lost response and rechecks standing after the verified lookup', async () => {
    let active = true;
    const afterLookup = vi.fn();
    const { runtime, turn, close, appendOutcomes } = await boundRoom({
      afterLookup,
      unavailableAfterCommitOnce: true,
    });
    try {
      const reference = await runtime.publishSharedAnswer(
        turn,
        'Durable',
        current,
      );
      expect(isSharedResultRef(reference)).toBe(true);
      expect(appendOutcomes()).toEqual(['unavailable']);
      afterLookup.mockImplementationOnce(() => {
        active = false;
      });
      expect(
        await runtime.readSharedAnswer(turn, () => active),
      ).toBeUndefined();
      expect(active).toBe(false);
      expect(
        await runtime.readSharedAnswer({ ...turn, claimId: 'other' }, current),
      ).toBeUndefined();
      expect(await runtime.readSharedAnswer(turn, current)).toMatchObject({
        body: { text: 'Durable' },
      });
    } finally {
      await close();
    }
  });
});
