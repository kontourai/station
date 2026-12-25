import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import legacy from '../../../domain/__fixtures__/shared-working-state-v1.json';
import { PROJECT_TASK_ROOM_REVISION_PUBLICATION_MIGRATION } from '../../../domain/migrations/008-project-task-room-revision-publication.js';
import { ensureProjectTaskRoomRevisionAttributionColumn } from '../../../domain/migrations/009-project-task-room-revision-attribution.js';
import { revisionEvidenceSnapshotBytes } from '../../../domain/revision-bound-evidence.js';
import {
  MAX_WORKING_STATE_SNAPSHOT_BYTES,
  SharedWorkingState,
} from '../../../domain/shared-working-state.js';
import type { Logger } from '../../../utils/logger.js';
import { createProjectTaskRoomWorkingState } from '../project-task-room-working-state.js';

const { warnings } = vi.hoisted(() => ({ warnings: vi.fn<Logger['warn']>() }));
vi.mock('../../../utils/logger.js', () => ({
  createLogger: (): Pick<Logger, 'warn'> => ({ warn: warnings }),
}));
const workers = vi.hoisted(() => ({
  constructed: 0,
  terminated: 0,
  /** Starts and ends, in the order they happened. */
  life: [] as string[],
}));
// Count construction and termination while keeping the real worker and SQLite.
vi.mock('node:worker_threads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:worker_threads')>();
  class CountedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      workers.constructed += 1;
      workers.life.push('start');
      this.once('exit', () => workers.life.push('end'));
    }
    override terminate() {
      workers.terminated += 1;
      return super.terminate();
    }
  }
  return { ...actual, Worker: CountedWorker };
});

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (
    path: string,
    options?: { timeout?: number },
  ) => {
    prepare(sql: string): {
      run(...values: unknown[]): unknown;
      get(...values: unknown[]): unknown;
      all(...values: unknown[]): unknown[];
    };
    exec(sql: string): void;
    close(): void;
  };
};

const scope = { projectId: 'project', taskId: 'task', documentId: 'document' };
const makeTempDir = trackTempDirs();
let directory = '';
afterEach(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = '';
  warnings.mockReset();
});
const operation = (id: string, text: string) => ({
  schemaVersion: 1 as const,
  operationId: id,
  documentId: scope.documentId,
  replicaId: 'replica',
  actor: { actorId: 'operator', kind: 'human' as const },
  parents: [],
  authorizationEpoch: 1,
  kind: 'insert' as const,
  after: null,
  text,
});
async function finishPublication(
  working: ReturnType<typeof createProjectTaskRoomWorkingState>,
) {
  const read = await working.readRevisionPublication({ scope });
  if (read.kind !== 'available') throw new Error('expected publication');
  const evidenceRevision = `revision-evidence-v1:${createHash('sha256')
    .update(read.publication.intentId)
    .digest('hex')}`;
  expect(
    await working.markRevisionPublication({
      scope,
      intentId: read.publication.intentId,
      evidenceRevision,
    }),
  ).toBe('marked');
  expect(
    await working.removeRevisionPublication({
      scope,
      intentId: read.publication.intentId,
      evidenceRevision,
    }),
  ).toBe('removed');
  return { ...read.publication, evidenceRevision };
}

describe('project task room working state', () => {
  test.each([0, 1])(
    'pins the default worker and evidence snapshot limits at the shared bound + %i bytes',
    async (excess) => {
      directory = makeTempDir('station-room-bound-');
      const path = join(directory, 'orchestration.sqlite');
      const deletion = {
        ...operation('bound-delete', ''),
        kind: 'delete' as const,
        target: ['bound-seed:0'],
      };
      const authorization = {
        scope,
        epoch: 1,
        allowedActorIds: new Set(['operator']),
      };
      const targetBytes = MAX_WORKING_STATE_SNAPSHOT_BYTES + excess;
      let padding = 100;
      const fixture = () => {
        const state = new SharedWorkingState({ scope });
        expect(
          state.apply(
            operation('bound-seed', 'a' + 'x'.repeat(padding)),
            authorization,
          ).outcome,
        ).toBe('applied');
        const prior = state.snapshot();
        expect(state.apply(deletion, authorization).outcome).toBe('applied');
        return { prior, next: state.snapshot() };
      };
      let snapshots = fixture();
      // Padding changes the run-length digit count too. Recompute from the
      // actual serialized snapshot rather than estimating the boundary.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const bytes = Buffer.byteLength(JSON.stringify(snapshots.next), 'utf8');
        if (bytes === targetBytes) break;
        padding += targetBytes - bytes;
        snapshots = fixture();
      }
      expect(Buffer.byteLength(JSON.stringify(snapshots.next), 'utf8')).toBe(
        targetBytes,
      );
      expect(revisionEvidenceSnapshotBytes(snapshots.next)).toBe(
        excess ? null : targetBytes,
      );
      const working = createProjectTaskRoomWorkingState(path);
      try {
        await working.read({ scope });
        const database = new DatabaseSync(path);
        try {
          database
            .prepare(
              'INSERT INTO project_task_room_working_states(project_id,task_id,document_id,snapshot_json,revision,compaction_floor,updated_at) VALUES(?,?,?,?,?,?,?)',
            )
            .run(
              scope.projectId,
              scope.taskId,
              scope.documentId,
              JSON.stringify(snapshots.prior),
              snapshots.prior.revision,
              snapshots.prior.revision,
              '2026-10-26T00:00:00Z',
            );
        } finally {
          database.close();
        }
        // Isolate the worker's own default from its evidence preflight, which
        // would otherwise mask an independently raised worker limit (#4239).
        const result = await working.settle({
          scope,
          intentId: 'bound',
          intentDigest: 'bound',
          actorId: 'operator',
          epoch: 1,
          operations: [deletion],
          suppressRevisionPublicationForDiagnostic: true,
        });
        expect(result).toMatchObject(
          excess
            ? { kind: 'rejected', reason: 'document-full' }
            : { kind: 'committed' },
        );
        expect(await working.privateSnapshot({ scope })).toEqual(
          excess ? snapshots.prior : snapshots.next,
        );
      } finally {
        await working.close();
      }
    },
  );

  test('refuses an unsupported stored snapshot instead of returning or saving an empty document', async () => {
    directory = makeTempDir('station-room-future-');
    const path = join(directory, 'orchestration.sqlite');
    const working = createProjectTaskRoomWorkingState(path);
    try {
      expect(
        await working.settle({
          scope,
          intentId: 'seed',
          intentDigest: 'seed',
          actorId: 'operator',
          epoch: 1,
          operations: [operation('seed', 'Preserve this document')],
          suppressRevisionPublicationForDiagnostic: true,
        }),
      ).toMatchObject({ kind: 'committed' });
      const snapshot = await working.privateSnapshot({ scope });
      if (!snapshot) throw new Error('expected stored seed');
      const future = JSON.stringify({ ...snapshot, schemaVersion: 3 });
      const database = new DatabaseSync(path);
      try {
        database
          .prepare(
            'UPDATE project_task_room_working_states SET snapshot_json=?',
          )
          .run(future);
        expect(await working.read({ scope })).toEqual({ kind: 'unavailable' });
        expect(
          await working.settle({
            scope,
            intentId: 'overwrite',
            intentDigest: 'overwrite',
            actorId: 'operator',
            epoch: 1,
            operations: [operation('overwrite', 'Replacement')],
            suppressRevisionPublicationForDiagnostic: true,
          }),
        ).toEqual({ kind: 'unavailable' });
        expect(
          database
            .prepare(
              'SELECT snapshot_json FROM project_task_room_working_states',
            )
            .get(),
        ).toEqual({ snapshot_json: future });
        expect(await working.readRevisionPublication({ scope })).toEqual({
          kind: 'missing',
        });
      } finally {
        database.close();
      }
    } finally {
      await working.close();
    }
  });

  test('loads the exact v1 writer fixture from SQLite and writes runs on the next accepted edit', async () => {
    directory = makeTempDir('station-room-v1-');
    const path = join(directory, 'orchestration.sqlite');
    const initial = createProjectTaskRoomWorkingState(path);
    await initial.read({ scope: legacy.snapshot.scope });
    await initial.close();
    const database = new DatabaseSync(path);
    database
      .prepare(
        'INSERT INTO project_task_room_working_states(project_id,task_id,document_id,snapshot_json,revision,compaction_floor,updated_at) VALUES(?,?,?,?,?,?,?)',
      )
      .run(
        legacy.snapshot.scope.projectId,
        legacy.snapshot.scope.taskId,
        legacy.snapshot.scope.documentId,
        JSON.stringify(legacy.snapshot),
        legacy.snapshot.revision,
        legacy.snapshot.revision,
        '2026-10-26T00:00:00Z',
      );
    database.close();
    const working = createProjectTaskRoomWorkingState(path);
    try {
      expect(
        await working.read({ scope: legacy.snapshot.scope }),
      ).toMatchObject({
        text: legacy.receipt.text,
        revision: legacy.snapshot.revision,
      });
      expect(
        await working.settle({
          scope: legacy.snapshot.scope,
          intentId: 'upgrade',
          intentDigest: 'upgrade',
          actorId: 'legacy-person',
          epoch: 0,
          operations: [
            {
              schemaVersion: 1,
              documentId: legacy.snapshot.scope.documentId,
              replicaId: 'room:legacy-device',
              actor: { actorId: 'legacy-person', kind: 'human' },
              parents: [],
              authorizationEpoch: 0,
              kind: 'insert',
              operationId: '!new-run',
              after: `${legacy.insert.operationId}:3`,
              text: '!',
            },
          ],
        }),
      ).toMatchObject({ kind: 'committed', text: 'A😀! brief' });
      const publication = await working.readRevisionPublication({
        scope: legacy.snapshot.scope,
      });
      expect(publication).toMatchObject({
        kind: 'available',
        publication: {
          baseWorkingRevision: legacy.snapshot.revision,
          snapshot: { schemaVersion: 2 },
        },
      });
    } finally {
      await working.close();
    }
    const reopened = createProjectTaskRoomWorkingState(path);
    try {
      expect(
        await reopened.read({ scope: legacy.snapshot.scope }),
      ).toMatchObject({ text: 'A😀! brief' });
    } finally {
      await reopened.close();
    }
  });

  test('keeps 2,000 insertions and deletions within the document bound across restart (#4007 run capacity)', async () => {
    directory = makeTempDir('station-room-churn-');
    const path = join(directory, 'orchestration.sqlite');
    let working = createProjectTaskRoomWorkingState(path);
    try {
      // Isolate document storage from #4055's unchanged receipt retention cap.
      // Each batch still uses the real worker, SQLite and snapshot admission.
      for (let batch = 0; batch < 100; batch += 1) {
        const operations = Array.from({ length: 10 }, () => {
          const id = randomUUID();
          return [
            operation(id, 'deleted text '.repeat(20)),
            {
              ...operation(randomUUID(), ''),
              kind: 'delete' as const,
              target: Array.from(
                { length: 260 },
                (_, index) => `${id}:${index}`,
              ),
            },
          ];
        }).flat();
        expect(
          await working.settle({
            scope,
            intentId: `churn-${batch}`,
            intentDigest: `churn-${batch}`,
            actorId: 'operator',
            epoch: 1,
            operations,
            suppressRevisionPublicationForDiagnostic: true,
          }),
          `batch ${batch}`,
        ).toMatchObject({ kind: 'committed', text: '' });
        if (batch === 49) {
          await working.close();
          working = createProjectTaskRoomWorkingState(path);
        }
      }
      const database = new DatabaseSync(path);
      try {
        const row = database
          .prepare(
            'SELECT length(CAST(snapshot_json AS BLOB)) AS bytes FROM project_task_room_working_states',
          )
          .get() as { bytes: number };
        expect(row.bytes).toBeLessThanOrEqual(512 * 1024);
      } finally {
        database.close();
      }
    } finally {
      await working.close();
    }
  }, 300_000);

  test('acknowledges only the exact persisted lifecycle intent and preserves it across restart', async () => {
    directory = makeTempDir('station-agent-outbox-');
    const path = join(directory, 'orchestration.sqlite');
    const first = createProjectTaskRoomWorkingState(path);
    const input = {
      scope,
      intentId: 'agent:started:session',
      value: {
        taskId: scope.taskId,
        sessionId: 'session',
        provider: 'codex',
        outcome: 'started',
        dispatchId: 'dispatch',
        occurredAt: '2026-09-05T00:00:00.000Z',
        authorizationReceiptId: 'authority',
      },
    };
    try {
      expect(await first.agentLifecycle(input)).toBe('stored');
      expect(await first.agentLifecycle(input)).toBe('stored');
      expect(warnings).not.toHaveBeenCalled();
      expect(
        await first.agentLifecycle({
          ...input,
          value: { ...input.value, sessionId: 'wrong-session' },
        }),
      ).toBe('unavailable');
      expect(warnings).toHaveBeenCalledWith(
        'Task room working state unavailable',
        {
          event: 'project-task-room-working-state-unavailable',
          operation: 'agent-lifecycle',
          reason: 'worker-unavailable-reply',
        },
      );
      expect(await first.readAgentLifecycles({ scope })).toEqual([
        { intentId: input.intentId, value: input.value },
      ]);
    } finally {
      await first.close();
    }
    const restarted = createProjectTaskRoomWorkingState(path);
    try {
      expect(await restarted.agentLifecycle(input)).toBe('stored');
      expect(await restarted.readAgentLifecycles({ scope })).toEqual([
        { intentId: input.intentId, value: input.value },
      ]);
    } finally {
      await restarted.close();
    }
  });

  test('migrates existing human publication rows explicitly and idempotently', () => {
    directory = makeTempDir('station-room-working-migrate-');
    const database = new DatabaseSync(join(directory, 'orchestration.sqlite'));
    database.exec(PROJECT_TASK_ROOM_REVISION_PUBLICATION_MIGRATION);
    database
      .prepare(
        `INSERT INTO project_task_room_revision_publication_outbox(
          project_id,task_id,document_id,intent_id,base_working_revision,
          working_revision,snapshot_json,snapshot_bytes,actor_id,actor_label,
          operator_id,device_id,policy_revision,correlation_json,
          parent_evidence_revision,evidence_revision,created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        'project',
        'task',
        'document',
        'intent',
        'base',
        'working',
        '{}',
        2,
        'operator',
        null,
        'operator',
        'device',
        'policy',
        '{}',
        null,
        null,
        '2026-08-21T00:00:00.000Z',
      );
    ensureProjectTaskRoomRevisionAttributionColumn(database);
    ensureProjectTaskRoomRevisionAttributionColumn(database);
    expect(
      database
        .prepare(
          'SELECT actor_kind FROM project_task_room_revision_publication_outbox',
        )
        .get(),
    ).toEqual({ actor_kind: 'human' });
    database.close();
  });

  test('settles an owned nonresponsive worker, and again when the next one says nothing either', async () => {
    directory = makeTempDir('station-room-working-');
    const path = join(directory, 'orchestration.sqlite');
    const workerSourceUrl = new URL(
      'data:text/javascript,import { parentPort } from "node:worker_threads"; parentPort.on("message", () => {});',
    );
    const working = createProjectTaskRoomWorkingState(path, {
      workerSourceUrl,
      responseTimeoutMs: 50,
    });
    const pending = working.read({ scope });
    await expect(pending).resolves.toEqual({ kind: 'unavailable' });
    expect(warnings).toHaveBeenCalledWith(
      'Task room working state unavailable',
      {
        event: 'project-task-room-working-state-unavailable',
        operation: 'read',
        reason: 'response-deadline',
      },
    );
    await expect(working.read({ scope })).resolves.toEqual({
      kind: 'unavailable',
    });
    await expect(working.close()).resolves.toBeUndefined();
    await expect(working.close()).resolves.toBeUndefined();
  });

  test.each([
    [
      'worker-error',
      'throw new Error("worker failure with private database data");',
    ],
    ['worker-exit', 'process.exit(7);'],
    [
      'malformed-response',
      'import { parentPort } from "node:worker_threads"; parentPort.on("message", () => parentPort.postMessage({ malformed: true }));',
    ],
  ] as const)(
    'reports %s without exposing worker payload or changing refusal',
    async (reason, source) => {
      directory = makeTempDir('station-room-working-reason-');
      const working = createProjectTaskRoomWorkingState(
        join(directory, 'orchestration.sqlite'),
        {
          workerSourceUrl: new URL(
            `data:text/javascript,${encodeURIComponent(source)}`,
          ),
        },
      );
      try {
        await expect(working.read({ scope })).resolves.toEqual({
          kind: 'unavailable',
        });
        expect(warnings).toHaveBeenCalledWith(
          'Task room working state unavailable',
          {
            event: 'project-task-room-working-state-unavailable',
            operation: 'read',
            reason,
          },
        );
        expect(JSON.stringify(warnings.mock.calls)).not.toContain(
          'private database data',
        );
        await expect(working.read({ scope })).resolves.toEqual({
          kind: 'unavailable',
        });
      } finally {
        await working.close();
      }
    },
  );

  /** A worker whose first start does `first`; later ones answer every read. */
  const workerThatRecovers = (marker: string, first: string) =>
    new URL(
      `data:text/javascript,${encodeURIComponent(`
        import { existsSync, writeFileSync } from 'node:fs';
        import { parentPort } from 'node:worker_threads';
        const answer = ({ id }) => {
          if (id) parentPort.postMessage({ id, result: { kind: 'missing' } });
        };
        const started = existsSync(${JSON.stringify(marker)});
        writeFileSync(${JSON.stringify(marker)}, '');
        parentPort.on('message', started ? answer : (${first}));
      `)}`,
    );

  test.each([
    ['says nothing', '() => {}'],
    ['exits', '() => process.exit(7)'],
  ])(
    'a worker that %s once does not leave every room unavailable',
    async (_, first) => {
      directory = makeTempDir('station-room-working-recover-');
      const working = createProjectTaskRoomWorkingState(
        join(directory, 'orchestration.sqlite'),
        {
          workerSourceUrl: workerThatRecovers(join(directory, 'seen'), first),
          responseTimeoutMs: 300,
        },
      );
      try {
        await expect(working.read({ scope })).resolves.toEqual({
          kind: 'unavailable',
        });
        await expect(working.read({ scope })).resolves.toEqual({
          kind: 'missing',
        });
      } finally {
        await working.close();
      }
    },
  );

  test('someone watching a room hears about it once the worker is back', async () => {
    directory = makeTempDir('station-room-working-rewatch-');
    const working = createProjectTaskRoomWorkingState(
      join(directory, 'orchestration.sqlite'),
      {
        workerSourceUrl: workerThatRecovers(
          join(directory, 'seen'),
          '({ id }) => { if (id) process.exit(7); }',
        ),
        retryPauseMs: 20,
      },
    );
    try {
      const heard = vi.fn();
      working.watch(heard);
      expect(heard).toHaveBeenCalledTimes(1);
      await expect(working.read({ scope })).resolves.toEqual({
        kind: 'unavailable',
      });
      await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
    } finally {
      await working.close();
    }
  });

  test('a save whose answer was lost is not written twice by the next worker', async () => {
    directory = makeTempDir('station-room-working-lost-reply-');
    const lost = join(directory, 'lost');
    const losesOneReply = join(directory, 'worker.ts');
    const real = new URL(
      '../project-task-room-working-state-worker.ts',
      import.meta.url,
    ).href;
    // The real worker. Its first commit lands, and only the answer goes missing.
    writeFileSync(
      losesOneReply,
      `import { existsSync, writeFileSync } from 'node:fs';
       import { parentPort } from 'node:worker_threads';
       const send = parentPort!.postMessage.bind(parentPort);
       if (!existsSync(${JSON.stringify(lost)}))
         parentPort!.postMessage = (message: any) => {
           if (message?.result?.kind !== 'committed') return send(message);
           writeFileSync(${JSON.stringify(lost)}, '');
         };
       void import(${JSON.stringify(real)});`,
    );
    workers.life = [];
    const working = createProjectTaskRoomWorkingState(
      join(directory, 'orchestration.sqlite'),
      {
        workerSourceUrl: pathToFileURL(losesOneReply),
        responseTimeoutMs: 2_000,
      },
    );
    const save = () =>
      working.settle({
        scope,
        intentId: 'intent',
        intentDigest: 'digest',
        actorId: 'operator',
        epoch: 1,
        operations: [operation('op', 'hello')],
      });
    try {
      await working.read({ scope });
      await expect(save()).resolves.toEqual({ kind: 'unavailable' });
      expect(existsSync(lost)).toBe(true);
      await expect(save()).resolves.toMatchObject({
        kind: 'duplicate',
        text: 'hello',
      });
      await expect(working.read({ scope })).resolves.toMatchObject({
        text: 'hello',
      });
      // The first worker had ended before the second one started.
      expect(workers.life).toEqual(['start', 'end', 'start']);
    } finally {
      await working.close();
    }
  }, 30_000);

  test('a worker that keeps failing is tried again only after a pause', async () => {
    directory = makeTempDir('station-room-working-pause-');
    const starts = join(directory, 'starts');
    const working = createProjectTaskRoomWorkingState(
      join(directory, 'orchestration.sqlite'),
      {
        workerSourceUrl: new URL(
          `data:text/javascript,${encodeURIComponent(
            `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(starts)}, 'x'); process.exit(7);`,
          )}`,
        ),
        retryPauseMs: 60_000,
      },
    );
    try {
      for (let tries = 0; tries < 5; tries += 1)
        await expect(working.read({ scope })).resolves.toEqual({
          kind: 'unavailable',
        });
      expect(readFileSync(starts, 'utf8')).toBe('xx');
    } finally {
      await working.close();
    }
  });

  test('a worker that is slow to start still answers, and is then held to the usual limit', async () => {
    directory = makeTempDir('station-room-working-slow-start-');
    const working = createProjectTaskRoomWorkingState(
      join(directory, 'orchestration.sqlite'),
      {
        workerSourceUrl: new URL(
          `data:text/javascript,${encodeURIComponent(`
            import { parentPort } from 'node:worker_threads';
            let asked = 0;
            parentPort.on('message', ({ id }) => setTimeout(
              () => parentPort.postMessage({ id, result: { kind: 'missing' } }),
              ++asked === 1 ? 600 : 3000,
            ));
          `)}`,
        ),
        responseTimeoutMs: 400,
      },
    );
    try {
      await expect(working.read({ scope })).resolves.toEqual({
        kind: 'missing',
      });
      await expect(working.read({ scope })).resolves.toEqual({
        kind: 'unavailable',
      });
    } finally {
      await working.close();
    }
  });

  test('reports a real postMessage clone failure without serializing the request payload', async () => {
    directory = makeTempDir('station-room-working-clone-');
    const working = createProjectTaskRoomWorkingState(
      join(directory, 'orchestration.sqlite'),
    );
    try {
      await expect(
        working.agentLifecycle({
          scope,
          intentId: 'private-intent',
          value: () => 'private-payload',
        }),
      ).resolves.toBe('unavailable');
      expect(warnings).toHaveBeenCalledWith(
        'Task room working state unavailable',
        {
          event: 'project-task-room-working-state-unavailable',
          operation: 'agent-lifecycle',
          reason: 'post-message-failed',
        },
      );
      expect(JSON.stringify(warnings.mock.calls)).not.toContain('private-');
    } finally {
      await working.close();
    }
  });

  test('keeps the unavailable result and owned shutdown when the diagnostic sink fails', async () => {
    directory = makeTempDir('station-room-working-log-failure-');
    warnings.mockImplementation(() => {
      throw new Error('diagnostic sink failed');
    });
    const working = createProjectTaskRoomWorkingState(
      join(directory, 'orchestration.sqlite'),
      { workerSourceUrl: new URL('data:text/javascript,process.exit(7);') },
    );
    await expect(working.read({ scope })).resolves.toEqual({
      kind: 'unavailable',
    });
    await expect(working.close()).resolves.toBeUndefined();
  });

  test('persists an atomically settled batch, returns text-only projections, and detects duplicate/equivocation', async () => {
    directory = makeTempDir('station-room-working-');
    const path = join(directory, 'orchestration.sqlite');
    const first = createProjectTaskRoomWorkingState(path);
    expect(
      await first.settle({
        scope,
        intentId: 'intent',
        intentDigest: 'digest-a',
        actorId: 'operator',
        epoch: 1,
        operations: [operation('op', 'hello')],
      }),
    ).toMatchObject({ kind: 'committed', text: 'hello' });
    const publication = await first.readRevisionPublication({ scope });
    expect(publication).toMatchObject({
      kind: 'available',
      publication: {
        baseWorkingRevision: expect.any(String),
        workingRevision: expect.any(String),
        actorId: 'operator',
        correlation: { projectId: 'project', taskId: 'task' },
      },
    });
    expect(
      await first.settle({
        scope,
        intentId: 'intent',
        intentDigest: 'digest-a',
        actorId: 'operator',
        epoch: 1,
        operations: [operation('op', 'hello')],
      }),
    ).toMatchObject({ kind: 'duplicate', text: 'hello' });
    expect(
      await first.settle({
        scope,
        intentId: 'intent',
        intentDigest: 'digest-b',
        actorId: 'operator',
        epoch: 1,
        operations: [],
      }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await first.receipt({
        scope,
        intentId: 'intent',
        intentDigest: 'digest-a',
      }),
    ).toMatchObject({ kind: 'duplicate', text: 'hello' });
    const read = await first.read({ scope });
    expect(read).toMatchObject({ kind: 'snapshot', text: 'hello' });
    expect(JSON.stringify(read)).not.toContain('atoms');
    await first.close();
    const reopened = createProjectTaskRoomWorkingState(path);
    expect(await reopened.read({ scope })).toMatchObject({
      kind: 'snapshot',
      text: 'hello',
    });
    await reopened.close();
  });

  test('serializes ordinary requests across the asynchronous pre-commit fence', async () => {
    directory = makeTempDir('station-room-working-');
    const path = join(directory, 'orchestration.sqlite');
    const working = createProjectTaskRoomWorkingState(path);
    let releaseCommit!: (allowed: boolean) => void;
    const decision = new Promise<boolean>((resolve) => {
      releaseCommit = resolve;
    });
    let asked = false;
    const first = working.settle({
      scope,
      intentId: 'paused',
      intentDigest: 'paused-digest',
      actorId: 'operator',
      epoch: 1,
      operations: [operation('paused-operation', 'secret')],
      beforeCommit: () => {
        asked = true;
        return decision;
      },
    });
    await expect.poll(() => asked, { timeout: 1_000 }).toBe(true);

    let readSettled = false;
    const read = working.read({ scope }).then((value) => {
      readSettled = true;
      return value;
    });
    const concurrent = working.settle({
      scope,
      intentId: 'after-paused',
      intentDigest: 'after-paused-digest',
      actorId: 'operator',
      epoch: 1,
      operations: [operation('after-paused-operation', '!')],
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(readSettled).toBe(false);

    releaseCommit(true);
    await expect(first).resolves.toMatchObject({
      kind: 'committed',
      text: 'secret',
    });
    await expect(read).resolves.toMatchObject({
      kind: 'snapshot',
      text: 'secret',
    });
    await expect(concurrent).resolves.toMatchObject({
      kind: 'rejected',
      reason: 'revision-publication-pending',
    });
    await finishPublication(working);
    await expect(
      working.settle({
        scope,
        intentId: 'after-published',
        intentDigest: 'after-published-digest',
        actorId: 'operator',
        epoch: 1,
        operations: [operation('after-published-operation', '!')],
      }),
    ).resolves.toMatchObject({ kind: 'committed', text: '!secret' });
    await working.close();
  });

  test.each([
    ['saves the edit once', true],
    ['refuses it when permission ended meanwhile', false],
  ])(
    'frees the database for the main thread, asks again and %s',
    async (_name, stillAllowed) => {
      directory = makeTempDir('station-room-working-');
      const path = join(directory, 'orchestration.sqlite');
      const working = createProjectTaskRoomWorkingState(path);
      await working.read({ scope });
      const writer = new DatabaseSync(path, { timeout: 5_500 });
      writer.exec('CREATE TABLE main_thread_writes(value INTEGER)');
      let asked = 0;
      let waitedMs = Number.POSITIVE_INFINITY;
      try {
        const settled = await working.settle({
          scope,
          intentId: 'overlap',
          intentDigest: 'overlap-digest',
          actorId: 'operator',
          epoch: 1,
          operations: [operation('overlap-operation', 'typed text')],
          beforeCommit: async () => {
            asked += 1;
            if (asked > 1) return stillAllowed;
            const started = performance.now();
            writer.exec('INSERT INTO main_thread_writes VALUES (1)');
            waitedMs = performance.now() - started;
            // Too late: the worker has let go of this attempt.
            return true;
          },
        });
        expect(waitedMs).toBeLessThan(1_000);
        expect(asked).toBeGreaterThanOrEqual(2);
        expect(settled.kind).toBe(stillAllowed ? 'committed' : 'rejected');
        await expect(working.read({ scope })).resolves.toMatchObject({
          text: stillAllowed ? 'typed text' : '',
        });
      } finally {
        writer.close();
        await working.close();
      }
    },
    15_000,
  );

  test('requests that wait behind slow ones keep their own time and end no worker', async () => {
    directory = makeTempDir('station-room-working-');
    const working = createProjectTaskRoomWorkingState(
      join(directory, 'orchestration.sqlite'),
    );
    await working.read({ scope });
    const ended = workers.terminated;
    const settle = (name: string, answersInTime: boolean) =>
      working.settle({
        scope,
        intentId: name,
        intentDigest: `${name}-digest`,
        actorId: 'operator',
        epoch: 1,
        operations: [operation(`${name}-operation`, name)],
        beforeCommit: async () => {
          if (!answersInTime)
            await new Promise((resolve) => setTimeout(resolve, 200));
          return true;
        },
      });
    try {
      // Each slow one takes about two seconds, so the last one waits six.
      const slow = ['one', 'two', 'three'].map((name) => settle(name, false));
      const last = settle('last', true);
      expect((await Promise.all(slow)).map(({ kind }) => kind)).toEqual([
        'unavailable',
        'unavailable',
        'unavailable',
      ]);
      await expect(last).resolves.toMatchObject({
        kind: 'committed',
        text: 'last',
      });
      expect(workers.terminated).toBe(ended);
    } finally {
      await working.close();
    }
  }, 25_000);

  test('an edit outlasts a main process that is merely busy', async () => {
    directory = makeTempDir('station-room-working-');
    const working = createProjectTaskRoomWorkingState(
      join(directory, 'orchestration.sqlite'),
    );
    await working.read({ scope });
    let asked = 0;
    try {
      const settled = await working.settle({
        scope,
        intentId: 'busy',
        intentDigest: 'busy-digest',
        actorId: 'operator',
        epoch: 1,
        operations: [operation('busy-operation', 'typed text')],
        beforeCommit: async () => {
          asked += 1;
          if (asked === 1) {
            // Longer than all the short pauses together, without SQLite.
            const until = performance.now() + 800;
            while (performance.now() < until);
          }
          return true;
        },
      });
      expect(settled).toMatchObject({ kind: 'committed', text: 'typed text' });
      expect(asked).toBeGreaterThanOrEqual(2);
    } finally {
      await working.close();
    }
  }, 15_000);

  test('rolls back a denied pre-commit batch without exposing its text', async () => {
    directory = makeTempDir('station-room-working-');
    const path = join(directory, 'orchestration.sqlite');
    const working = createProjectTaskRoomWorkingState(path);
    await expect(
      working.settle({
        scope,
        intentId: 'denied',
        intentDigest: 'denied-digest',
        actorId: 'operator',
        epoch: 1,
        operations: [operation('denied-operation', 'SECRET')],
        beforeCommit: async () => false,
      }),
    ).resolves.toEqual({ kind: 'rejected' });
    await expect(working.read({ scope })).resolves.toMatchObject({
      kind: 'snapshot',
      text: '',
    });
    await expect(working.readRevisionPublication({ scope })).resolves.toEqual({
      kind: 'missing',
    });
    await working.close();
  });

  test('retains the configured recent revision window across settlements and reports a gap beyond its floor', async () => {
    directory = makeTempDir('station-room-working-');
    const path = join(directory, 'orchestration.sqlite');
    const working = createProjectTaskRoomWorkingState(path, {
      maxRetainedOperations: 1,
    });
    const initial = await working.read({ scope });
    if (!initial.revision) throw new Error('expected initial revision');
    await working.settle({
      scope,
      intentId: 'first',
      intentDigest: 'first-digest',
      actorId: 'operator',
      epoch: 1,
      operations: [operation('first-operation', 'one')],
    });
    await finishPublication(working);
    const first = await working.read({ scope });
    if (!first.revision) throw new Error('expected first revision');
    await working.settle({
      scope,
      intentId: 'second',
      intentDigest: 'second-digest',
      actorId: 'operator',
      epoch: 1,
      operations: [operation('second-operation', 'two')],
    });
    await finishPublication(working);

    const second = await working.read({ scope });
    if (!second.revision) throw new Error('expected second revision');
    await working.settle({
      scope,
      intentId: 'third',
      intentDigest: 'third-digest',
      actorId: 'operator',
      epoch: 1,
      operations: [operation('third-operation', 'three')],
    });

    await expect(
      working.read({ scope, after: second.revision }),
    ).resolves.toMatchObject({
      kind: 'delta',
      text: 'onetwothree',
    });
    await expect(
      working.read({ scope, after: first.revision }),
    ).resolves.toMatchObject({
      kind: 'gap',
      text: 'onetwothree',
    });
    await expect(
      working.read({ scope, after: 'not-a-retained-revision' }),
    ).resolves.toMatchObject({
      kind: 'gap',
      text: 'onetwothree',
    });
    const retained = await working.read({ scope });
    const requested = [first.revision, second.revision, retained.revision!];
    const ordinals = await working.readRevisionOrdinals({
      scope,
      revision: retained.revision!,
      revisions: requested,
    });
    expect(ordinals).toEqual({
      kind: 'available',
      revisionOrdinals: {
        [first.revision]: 1,
        [second.revision]: 2,
        [retained.revision!]: 3,
      },
    });
    await working.close();
    const restarted = createProjectTaskRoomWorkingState(path, {
      maxRetainedOperations: 1,
    });
    try {
      expect(
        await restarted.readRevisionOrdinals({
          scope,
          revision: retained.revision!,
          revisions: requested,
        }),
      ).toEqual(ordinals);
    } finally {
      await restarted.close();
    }
  });

  test('numbers three saves once per committed batch, including multi-op saves and retries', async () => {
    directory = makeTempDir('station-room-saves-');
    const path = join(directory, 'orchestration.sqlite');
    const working = createProjectTaskRoomWorkingState(path, {
      maxRetainedOperations: 1,
    });
    const revisions: string[] = [];
    try {
      const denied = await working.settle({
        scope,
        intentId: 'denied-save',
        intentDigest: 'denied-digest',
        actorId: 'operator',
        epoch: 1,
        operations: [operation('denied-op', 'no')],
        beforeCommit: async () => false,
      });
      expect(denied.kind).toBe('rejected');
      for (let n = 1; n <= 3; n++) {
        const input = {
          scope,
          intentId: `save-${n}`,
          intentDigest: `digest-${n}`,
          actorId: 'operator',
          epoch: 1,
          operations: [
            operation(`save-${n}-a`, 'a'),
            operation(`save-${n}-b`, 'b'),
          ],
        };
        const saved = await working.settle(input);
        expect(saved.kind).toBe('committed');
        if (!saved.revision) throw new Error('expected save revision');
        revisions.push(saved.revision);
        expect(await working.settle(input)).toMatchObject({
          kind: 'duplicate',
          revision: saved.revision,
        });
        expect(
          await working.readRevisionOrdinals({
            scope,
            revision: saved.revision,
            revisions,
          }),
        ).toEqual({
          kind: 'available',
          revisionOrdinals: Object.fromEntries(
            revisions.map((revision, i) => [revision, i + 1]),
          ),
        });
        await finishPublication(working);
      }
    } finally {
      await working.close();
    }
    const restarted = createProjectTaskRoomWorkingState(path, {
      maxRetainedOperations: 1,
    });
    try {
      expect(
        await restarted.readRevisionOrdinals({
          scope,
          revision: revisions[2]!,
          revisions,
        }),
      ).toEqual({
        kind: 'available',
        revisionOrdinals: {
          [revisions[0]!]: 1,
          [revisions[1]!]: 2,
          [revisions[2]!]: 3,
        },
      });
      const db = new DatabaseSync(path);
      try {
        expect(
          db
            .prepare(
              'SELECT COUNT(*) AS count FROM project_task_room_save_revisions WHERE ordinal > 0',
            )
            .get(),
        ).toEqual({ count: 3 });
        expect(
          db
            .prepare(
              'SELECT COUNT(*) AS count FROM project_task_room_working_revisions',
            )
            .get(),
        ).toEqual({ count: 1 });
      } finally {
        db.close();
      }
    } finally {
      await restarted.close();
    }
  });

  test('isolates malformed legacy receipts and retries without inventing ordinals', async () => {
    directory = makeTempDir('station-room-bad-receipt-');
    const path = join(directory, 'orchestration.sqlite');
    const healthy = { ...scope, taskId: 'healthy' };
    const legacy = createProjectTaskRoomWorkingState(path);
    let healthyRevision = '';
    let healthyInitial = '';
    let badRevision = '';
    let badReceipt = '';
    try {
      for (const target of [scope, healthy]) {
        const before = await legacy.read({ scope: target });
        if (target === healthy && before.kind === 'snapshot') {
          if (!before.revision) throw new Error('missing initial revision');
          healthyInitial = before.revision;
        }
        const saved = await legacy.settle({
          scope: target,
          intentId: target.taskId,
          intentDigest: target.taskId,
          actorId: 'operator',
          epoch: 1,
          operations: [operation(target.taskId, 'a')],
          suppressRevisionPublicationForDiagnostic: true,
        });
        expect(saved.kind).toBe('committed');
        if (!saved.revision) throw new Error('missing revision');
        if (target === healthy) healthyRevision = saved.revision;
        else badRevision = saved.revision;
      }
    } finally {
      await legacy.close();
    }
    const db = new DatabaseSync(path);
    badReceipt = (
      db
        .prepare(
          'SELECT receipt_json FROM project_task_room_working_batches WHERE task_id=?',
        )
        .get(scope.taskId) as { receipt_json: string }
    ).receipt_json;
    db.exec('DROP TABLE project_task_room_save_revisions');
    db.prepare(
      'UPDATE project_task_room_working_batches SET receipt_json=? WHERE task_id=?',
    ).run('{}', scope.taskId);
    db.close();
    for (let restart = 0; restart < 2; restart++) {
      const upgraded = createProjectTaskRoomWorkingState(path);
      try {
        expect((await upgraded.read({ scope: healthy })).kind).toBe('snapshot');
        expect(
          await upgraded.readRevisionOrdinals({
            scope: healthy,
            revision: healthyRevision,
            revisions: [healthyInitial, healthyRevision],
          }),
        ).toEqual({
          kind: 'available',
          revisionOrdinals: { [healthyInitial]: 0, [healthyRevision]: 1 },
        });
        expect(
          await upgraded.readRevisionOrdinals({
            scope,
            revision: badRevision,
            revisions: [badRevision],
          }),
        ).toEqual({ kind: 'unavailable' });
      } finally {
        await upgraded.close();
      }
    }
    const pending = createProjectTaskRoomWorkingState(path);
    let nextRevision = '';
    try {
      const next = await pending.settle({
        scope,
        intentId: 'later',
        intentDigest: 'later',
        actorId: 'operator',
        epoch: 1,
        operations: [operation('later', 'b')],
        suppressRevisionPublicationForDiagnostic: true,
      });
      expect(next.kind).toBe('committed');
      if (!next.revision) throw new Error('missing later revision');
      nextRevision = next.revision;
      expect(
        await pending.readRevisionOrdinals({
          scope,
          revision: nextRevision,
          revisions: [badRevision, nextRevision],
        }),
      ).toEqual({ kind: 'unavailable' });
    } finally {
      await pending.close();
    }
    const repaired = new DatabaseSync(path);
    repaired
      .prepare(
        'UPDATE project_task_room_working_batches SET receipt_json=? WHERE task_id=? AND intent_id=?',
      )
      .run(badReceipt, scope.taskId, scope.taskId);
    repaired.close();
    const retried = createProjectTaskRoomWorkingState(path);
    try {
      expect(
        await retried.readRevisionOrdinals({
          scope,
          revision: nextRevision,
          revisions: [badRevision, nextRevision],
        }),
      ).toEqual({
        kind: 'available',
        revisionOrdinals: { [badRevision]: 1, [nextRevision]: 2 },
      });
    } finally {
      await retried.close();
    }
  });

  test('backfills v1 initial no-op and save identities independently of the current default', async () => {
    directory = makeTempDir('station-room-v1-upgrade-');
    const path = join(directory, 'orchestration.sqlite');
    const bootstrap = createProjectTaskRoomWorkingState(path);
    await bootstrap.read({ scope });
    await bootstrap.close();
    // Captured from the v1 writer before the v2 snapshot format was introduced.
    const initial =
      'swsr-v1:3937eaa33e2bf85608ae0fa9dc4198a899092007cd53cbf249be44f092365e76';
    const saved = {
      schemaVersion: 1,
      scope: { projectId: 'project', taskId: 'task', documentId: 'document' },
      checkpointRevision:
        'swsr-v1:c075998f086e3861c4063956f2899e76e94d4d7acf013b7f3402828b8759af69',
      revision:
        'swsr-v1:c075998f086e3861c4063956f2899e76e94d4d7acf013b7f3402828b8759af69',
      atoms: [
        { id: 'legacy-fixture:0', after: null, value: 'a', deleted: false },
      ],
      knownOperations: [
        {
          operationId: 'legacy-fixture',
          digest:
            '12f58990b50d505ed7cd619238fdd45a8ebde9e0816ad918fb987bcfad109def',
        },
      ],
      deferred: [],
    };
    const db = new DatabaseSync(path);
    try {
      db.exec('DROP TABLE project_task_room_save_revisions');
      db.prepare(
        'INSERT INTO project_task_room_working_states VALUES(?,?,?,?,?,?,?)',
      ).run(
        scope.projectId,
        scope.taskId,
        scope.documentId,
        JSON.stringify(saved),
        saved.revision,
        initial,
        '2026-01-01',
      );
      const insert = db.prepare(
        'INSERT INTO project_task_room_working_batches VALUES(?,?,?,?,?,?,?)',
      );
      insert.run(
        scope.projectId,
        scope.taskId,
        scope.documentId,
        'noop',
        'noop',
        JSON.stringify({ revision: initial, text: '' }),
        '2026-01-01',
      );
      insert.run(
        scope.projectId,
        scope.taskId,
        scope.documentId,
        'save',
        'save',
        JSON.stringify({ revision: saved.revision, text: 'a' }),
        '2026-01-01',
      );
    } finally {
      db.close();
    }
    for (let restart = 0; restart < 2; restart++) {
      const upgraded = createProjectTaskRoomWorkingState(path);
      try {
        expect(
          await upgraded.readRevisionOrdinals({
            scope,
            revision: saved.revision,
            revisions: [initial, saved.revision],
          }),
        ).toEqual({
          kind: 'available',
          revisionOrdinals: { [initial]: 0, [saved.revision]: 1 },
        });
      } finally {
        await upgraded.close();
      }
    }
  });

  test('backfills legacy save ordinals from final batch receipts after operation pruning', async () => {
    directory = makeTempDir('station-room-save-upgrade-');
    const path = join(directory, 'orchestration.sqlite');
    const legacy = createProjectTaskRoomWorkingState(path, {
      maxRetainedOperations: 1,
    });
    const revisions: string[] = [];
    try {
      for (let n = 1; n <= 3; n++) {
        const saved = await legacy.settle({
          scope,
          intentId: `legacy-${n}`,
          intentDigest: `legacy-digest-${n}`,
          actorId: 'operator',
          epoch: 1,
          operations: [
            operation(`legacy-${n}-a`, 'a'),
            operation(`legacy-${n}-b`, 'b'),
          ],
        });
        expect(saved.kind).toBe('committed');
        if (!saved.revision) throw new Error('expected save revision');
        revisions.push(saved.revision);
        await finishPublication(legacy);
      }
    } finally {
      await legacy.close();
    }
    // Model the pre-upgrade schema, retaining the real worker's batch receipts.
    const db = new DatabaseSync(path);
    try {
      db.exec('DROP TABLE project_task_room_save_revisions');
    } finally {
      db.close();
    }
    const upgraded = createProjectTaskRoomWorkingState(path, {
      maxRetainedOperations: 1,
    });
    try {
      expect(
        await upgraded.readRevisionOrdinals({
          scope,
          revision: revisions[2]!,
          revisions,
        }),
      ).toEqual({
        kind: 'available',
        revisionOrdinals: {
          [revisions[0]!]: 1,
          [revisions[1]!]: 2,
          [revisions[2]!]: 3,
        },
      });
      const fourth = await upgraded.settle({
        scope,
        intentId: 'upgraded-fourth',
        intentDigest: 'upgraded-fourth',
        actorId: 'operator',
        epoch: 1,
        operations: [
          operation('upgraded-fourth-a', 'a'),
          operation('upgraded-fourth-b', 'b'),
        ],
      });
      expect(fourth.kind).toBe('committed');
      if (!fourth.revision) throw new Error('expected save revision');
      expect(
        await upgraded.readRevisionOrdinals({
          scope,
          revision: fourth.revision,
          revisions: [fourth.revision],
        }),
      ).toEqual({
        kind: 'available',
        revisionOrdinals: { [fourth.revision]: 4 },
      });
    } finally {
      await upgraded.close();
    }
  });

  test('starts its worker on the first request and retires it once idle', async () => {
    directory = makeTempDir('station-room-working-idle-');
    const path = join(directory, 'orchestration.sqlite');
    const constructed = workers.constructed;
    const terminated = workers.terminated;
    const working = createProjectTaskRoomWorkingState(path, {
      idleRetireMs: 50,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(workers.constructed, 'worker started before any request').toBe(
        constructed,
      );
      expect(
        await working.settle({
          scope,
          intentId: 'before-idle',
          intentDigest: 'before-idle',
          actorId: 'operator',
          epoch: 1,
          operations: [operation('before-idle-op', 'kept across retirement')],
        }),
      ).toMatchObject({ kind: 'committed' });
      expect(workers.constructed).toBe(constructed + 1);
      await vi.waitFor(() => expect(workers.terminated).toBe(terminated + 1), {
        timeout: 2_000,
      });
      // The first request after retirement starts a fresh worker over the
      // same durable state.
      expect(await working.read({ scope })).toMatchObject({
        kind: 'snapshot',
        text: 'kept across retirement',
      });
      expect(workers.constructed).toBe(constructed + 2);
      expect(warnings).not.toHaveBeenCalled();
    } finally {
      await working.close();
    }
  });

  test('keeps a watched worker past the idle span and retires it after unwatch', async () => {
    directory = makeTempDir('station-room-working-watch-idle-');
    const path = join(directory, 'orchestration.sqlite');
    const terminated = workers.terminated;
    const working = createProjectTaskRoomWorkingState(path, {
      idleRetireMs: 20,
    });
    try {
      const unwatch = working.watch(() => {});
      expect((await working.read({ scope })).kind).not.toBe('unavailable');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(workers.terminated, 'retired while watched').toBe(terminated);
      unwatch();
      await vi.waitFor(() => expect(workers.terminated).toBe(terminated + 1), {
        timeout: 2_000,
      });
      expect((await working.read({ scope })).kind).not.toBe('unavailable');
    } finally {
      await working.close();
    }
  });

  test('observes a committed change from a second worker only while watched', async () => {
    directory = makeTempDir('station-room-working-');
    const path = join(directory, 'orchestration.sqlite');
    const first = createProjectTaskRoomWorkingState(path);
    const second = createProjectTaskRoomWorkingState(path);
    let resolveChanged: (() => void) | undefined;
    const changed = new Promise<void>((resolve) => {
      resolveChanged = resolve;
    });
    const unwatch = first.watch(() => resolveChanged?.());
    await second.settle({
      scope,
      intentId: 'second-worker',
      intentDigest: 'second-digest',
      actorId: 'operator',
      epoch: 1,
      operations: [operation('second-op', 'from second process')],
    });
    await expect(
      Promise.race([
        changed,
        new Promise<void>((_, reject) =>
          setTimeout(
            () => reject(new Error('data_version did not wake')),
            2_000,
          ),
        ),
      ]),
    ).resolves.toBeUndefined();
    unwatch();
    await first.close();
    await second.close();
  });

  test('persists a bounded publication outbox and advances the exact evidence parent across restart', async () => {
    directory = makeTempDir('station-room-working-');
    const path = join(directory, 'orchestration.sqlite');
    const first = createProjectTaskRoomWorkingState(path);
    await first.settle({
      scope,
      intentId: 'parent-one',
      intentDigest: 'parent-one-digest',
      actorId: 'operator',
      actorLabel: 'Original operator',
      epoch: 1,
      operations: [operation('parent-one-operation', 'one')],
    });
    const firstPublication = await finishPublication(first);
    await first.settle({
      scope,
      intentId: 'parent-two',
      intentDigest: 'parent-two-digest',
      actorId: 'operator',
      actorLabel: 'Second operator',
      epoch: 1,
      operations: [operation('parent-two-operation', 'two')],
    });
    await expect(
      first.readRevisionPublication({ scope }),
    ).resolves.toMatchObject({
      kind: 'available',
      publication: {
        parentEvidenceRevision: firstPublication.evidenceRevision,
        actorId: 'operator',
        actorLabel: 'Second operator',
      },
    });
    await first.close();

    const reopened = createProjectTaskRoomWorkingState(path);
    await expect(
      reopened.readRevisionPublication({ scope }),
    ).resolves.toMatchObject({
      kind: 'available',
      publication: {
        parentEvidenceRevision: firstPublication.evidenceRevision,
        actorId: 'operator',
      },
    });
    await reopened.close();
  });

  test('fails a tampered oversized publication closed before JSON materialization', async () => {
    directory = makeTempDir('station-room-working-');
    const path = join(directory, 'orchestration.sqlite');
    const working = createProjectTaskRoomWorkingState(path);
    await working.settle({
      scope,
      intentId: 'bounded',
      intentDigest: 'bounded-digest',
      actorId: 'operator',
      epoch: 1,
      operations: [operation('bounded-operation', 'safe')],
    });
    await working.close();
    const database = new DatabaseSync(path);
    database
      .prepare(
        'UPDATE project_task_room_revision_publication_outbox SET snapshot_json=?, snapshot_bytes=?',
      )
      .run('x'.repeat(512 * 1024 + 1), 512 * 1024);
    database.close();
    const reopened = createProjectTaskRoomWorkingState(path);
    await expect(reopened.readRevisionPublication({ scope })).resolves.toEqual({
      kind: 'unavailable',
    });
    await reopened.close();
  });
});
