import { once } from 'node:events';
import { mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import type { ChatAttachmentInput } from '@kontourai/station-contracts/chat-attachment';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { afterEach, expect, test, vi } from 'vitest';
import {
  appendProjectTaskRoomHumanMessage,
  fetchProjectTaskRoomHistory,
  fetchTaskRoomAttachment,
  uploadTaskRoomAttachments,
} from '../../../../packages/sdk/src/client/project-task-rooms.js';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { attachmentBlobRefFor } from '../../../services/orchestration/attachment-blob-store.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { projectTaskRoomChannelId } from '../../../services/orchestration/project-task-room-history.js';
import { replicaDigest } from '../../../services/orchestration/project-task-room-replica.js';
import { ProjectTaskRoomRuntime } from '../../../services/orchestration/project-task-room-runtime.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { TaskRoomAttachments } from '../../../services/projects/task-room-attachments.js';
import { createProjectTaskRoomRoutes } from '../project-task-rooms.js';

const makeTempDir = trackTempDirs();
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const image: ChatAttachmentInput = {
  kind: 'image',
  name: 'screen.png',
  mimeType: 'image/png',
  size: 8,
  dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

test('Task attachment transport preserves history and bytes across restart and enforces current Task authority', async () => {
  const root = makeTempDir('task-attachments-');
  vi.stubEnv('STATION_ATTACHMENT_MAX_BYTES', '19');
  const task: TaskRecord = {
    id: 'task',
    projectId: 'project',
    title: 'Screenshots',
    description: '',
    priority: 'normal',
    status: 'ready',
    createdBy: 'alice',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
  const createdAt = task.createdAt;
  let revoked = false;
  const start = () => {
    const store = new EventStore(join(root, 'events.sqlite'));
    const runtime = new ProjectTaskRoomRuntime({
      taskGraph: {
        readTaskView: (id) =>
          id === task.id ? task : id === 'other' ? { ...task, id } : null,
      },
      projectForId: (id) =>
        id === task.projectId ? { id, slug: 'project' } : undefined,
      history: (authority) =>
        store.createProjectTaskRoomHistory({
          capabilities: authority.capabilities,
          agents: authority.agents,
        }),
      working: store.createProjectTaskRoomWorkingState(),
      attachments: new TaskRoomAttachments(join(root, 'assets')),
      requestAuthority: {
        resolve: async () =>
          revoked
            ? { kind: 'revoked' }
            : {
                kind: 'granted',
                operatorId: 'alice',
                deviceId: 'device',
                policyRevision: 'test',
              },
      },
    });
    const app = createProjectTaskRoomRoutes(runtime);
    vi.stubGlobal(
      'fetch',
      (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        return app.request(
          new Request(
            `http://station${url.pathname.replace('/api/tasks', '')}${url.search}`,
            request,
          ),
        );
      },
    );
    return { store, runtime };
  };
  let instance = start();
  const opts = { authentication: 'omit' as const };
  try {
    await instance.runtime.discover({
      taskId: task.id,
      request: new Request('http://station'),
    });
    const attachments = await uploadTaskRoomAttachments(
      'http://station',
      task.id,
      createdAt,
      [image],
      opts,
    );
    expect(attachments).toEqual([
      {
        id: expect.any(String),
        kind: 'image',
        name: 'screen.png',
        mimeType: 'image/png',
        size: 8,
      },
    ]);
    const sent = await appendProjectTaskRoomHumanMessage(
      'http://station',
      {
        taskId: task.id,
        proposalId: 'screenshot',
        text: 'Look here',
        occurredAt: createdAt,
        expectedTaskCreatedAt: createdAt,
        attachments,
      },
      opts,
    );
    expect(sent.kind).toBe('committed');
    const blobPath = (bytes: Buffer) => {
      const digest = attachmentBlobRefFor(bytes).slice('sha256-'.length);
      return join(root, 'assets', 'blobs', digest.slice(0, 2), digest);
    };
    const live = blobPath(Buffer.from('iVBORw0KGgo=', 'base64'));
    const seedOrphan = async (bytes: Buffer, timestamp: Date) => {
      const path = blobPath(bytes);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
      await utimes(path, timestamp, timestamp);
      return path;
    };
    const day = 86_400_000;
    const now = Date.now();
    const old = new Date(now - 200 * day);
    const expiredOrphan = await seedOrphan(Buffer.from('age'), old);
    await utimes(live, old, old);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + day);
    // The age sweep runs below the byte cap. Existing content is still readable.
    const read = () =>
      fetchTaskRoomAttachment(
        'http://station',
        task.id,
        createdAt,
        attachments[0].id,
        opts,
      );
    const upload = (...inputs: ChatAttachmentInput[]) =>
      uploadTaskRoomAttachments(
        'http://station',
        task.id,
        createdAt,
        inputs,
        opts,
      );
    const variant: ChatAttachmentInput = {
      ...image,
      name: 'variant.png',
      size: 9,
      dataUrl: 'data:image/png;base64,iVBORw0KGgoh',
    };
    await expect(upload(variant)).resolves.toHaveLength(1);
    await expect(stat(expiredOrphan)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await read()).status).toBe(200);

    // A fresh orphan puts the store over the cap. Reclaim it even though
    // a live blob has the older timestamp and is outside the incoming batch.
    const freshOrphan = await seedOrphan(
      Buffer.from('size'),
      new Date(now + day),
    );
    await utimes(live, old, old);
    await expect(upload(variant)).resolves.toHaveLength(1);
    await expect(stat(freshOrphan)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await read()).status).toBe(200);
    const fill: ChatAttachmentInput = {
      kind: 'file',
      name: 'fill.txt',
      mimeType: 'text/plain',
      size: 2,
      dataUrl: 'data:text/plain;base64,b2s=',
    };
    const other: ChatAttachmentInput = {
      ...fill,
      name: 'other.txt',
      dataUrl: 'data:text/plain;base64,bm8=',
    };
    const bindings = join(root, 'assets', 'bindings');
    const [binding] = await readdir(bindings);
    const directory = join(bindings, binding!);
    const records = (await readdir(directory)).sort();
    // Only the first file would fit. The rejected batch must publish neither.
    await expect(upload(fill, other)).rejects.toThrow(
      'set with STATION_ATTACHMENT_MAX_BYTES',
    );
    expect((await readdir(directory)).sort()).toEqual(records);
    for (const bytes of ['ok', 'no'])
      await expect(stat(blobPath(Buffer.from(bytes)))).rejects.toMatchObject({
        code: 'ENOENT',
      });

    // With an unknown reference, the store cannot safely reclaim under pressure.
    const unclassified = await seedOrphan(
      Buffer.from('size'),
      new Date(now + day),
    );
    const damaged = join(directory, 'damaged.json');
    await writeFile(damaged, '{');
    await expect(upload(fill)).rejects.toThrow(
      'set with STATION_ATTACHMENT_MAX_BYTES',
    );
    expect((await stat(unclassified)).isFile()).toBe(true);
    await rm(damaged);
    await expect(upload(fill)).resolves.toHaveLength(1);
    await expect(stat(unclassified)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(upload(image)).resolves.toHaveLength(1);
    clock.mockRestore();

    await instance.runtime.close();
    instance.store.close();
    instance = start();
    const history = await fetchProjectTaskRoomHistory(
      'http://station',
      task.id,
      undefined,
      opts,
    );
    expect(history).toMatchObject({
      kind: 'available',
      records: [
        { body: { kind: 'human-message', text: 'Look here', attachments } },
      ],
    });
    const probe = new DatabaseSync(join(root, 'events.sqlite'));
    // Reproduce the reopened runtime worker's independent startup write lock.
    const writer = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       const { DatabaseSync } = require('node:sqlite');
       const db = new DatabaseSync(workerData);
       db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
       parentPort.postMessage('locked');
       setTimeout(() => { db.exec('COMMIT'); db.close(); }, 250);`,
      { eval: true, workerData: join(root, 'events.sqlite') },
    );
    try {
      expect(await once(writer, 'message')).toEqual(['locked']);
      // Reach the format fence after bounded contention, rather than SQLITE_BUSY.
      probe.exec('PRAGMA busy_timeout = 5000');
      const row = probe
        .prepare('SELECT * FROM project_task_room_records LIMIT 1')
        .get();
      if (!row || typeof row.record_json !== 'string')
        throw new Error('Stored image record missing');
      expect(JSON.parse(row.record_json).schemaVersion).toBe(
        'station.project-task-room/v4',
      );
      expect(() =>
        probe
          .prepare(
            "INSERT INTO project_task_room_records SELECT channel_id,epoch,seq+1,'old-writer',proposal_digest,envelope_digest,checkpoint_digest,json_set(record_json,'$.schemaVersion','station.project-task-room/v3'),record_bytes FROM project_task_room_records LIMIT 1",
          )
          .run(),
      ).toThrow('room requires v4 writer');
    } finally {
      probe.close();
      await writer.terminate();
    }
    const response = await read();
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).toString('base64')).toBe(
      'iVBORw0KGgo=',
    );
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(
      (
        await fetchTaskRoomAttachment(
          'http://station',
          'other',
          createdAt,
          attachments[0].id,
          opts,
        )
      ).status,
    ).toBe(404);
    await expect(
      appendProjectTaskRoomHumanMessage(
        'http://station',
        {
          taskId: task.id,
          proposalId: 'forged',
          text: 'Forged',
          expectedTaskCreatedAt: createdAt,
          attachments: [{ ...attachments[0], name: 'different.png' }],
        },
        opts,
      ),
    ).rejects.toThrow();
    revoked = true;
    expect((await read()).status).toBe(404);
    await expect(
      uploadTaskRoomAttachments(
        'http://station',
        task.id,
        createdAt,
        [image],
        opts,
      ),
    ).rejects.toThrow();
    revoked = false;
    await rm(join(root, 'assets', 'blobs'), { recursive: true });
    expect((await read()).status).toBe(404);
    await expect(
      appendProjectTaskRoomHumanMessage(
        'http://station',
        {
          taskId: task.id,
          proposalId: 'screenshot',
          text: 'Look here',
          occurredAt: createdAt,
          expectedTaskCreatedAt: createdAt,
          attachments,
        },
        opts,
      ),
    ).resolves.toMatchObject({ kind: 'duplicate' });
    await expect(
      appendProjectTaskRoomHumanMessage(
        'http://station',
        {
          taskId: task.id,
          proposalId: 'missing-file-fresh-message',
          text: 'Look here',
          occurredAt: createdAt,
          expectedTaskCreatedAt: createdAt,
          attachments,
        },
        opts,
      ),
    ).rejects.toThrow();
    task.createdAt = '2026-10-02T00:00:00.000Z';
    expect((await read()).status).toBe(404);
    expect(
      (
        await fetchTaskRoomAttachment(
          'http://station',
          task.id,
          task.createdAt,
          attachments[0].id,
          opts,
        )
      ).status,
    ).toBe(404);
  } finally {
    await instance.runtime.close();
    instance.store.close();
  }
});

function transferFixture() {
  const projectId = 'project',
    taskId = '9d30f683-12c8-44e7-851a-8f46bcb0061c';
  const channelId = projectTaskRoomChannelId({
    projectId,
    taskId,
    projectSlug: projectId,
  });
  const request = new Request('http://station');
  const operation = {
    operationId: 'copy-files',
    sourceHomeRef: 'source',
    targetHomeRef: 'target',
    channelId,
    taskId,
    request,
    controllerDeviceId: 'controller',
    current: () => true,
  };
  return async function host(environmentId: string) {
    const root = makeTempDir('task-file-transfer-');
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
    const task = await graph.createTask(
      { projectId, title: 'Files' },
      undefined,
      taskId,
    );
    let revoked = false;
    const database = join(root, 'events.sqlite');
    const compose = () => {
      const store = new EventStore(database);
      const runtime = new ProjectTaskRoomRuntime({
        taskGraph: graph,
        authorOf: () => TEST_AUTHOR,
        projectForId: (id) => ({ id, slug: id }),
        attachments: new TaskRoomAttachments(join(root, 'files')),
        history: (authority) => store.createProjectTaskRoomHistory(authority),
        working: store.createProjectTaskRoomWorkingState(),
        requestAuthority: {
          resolve: async () =>
            revoked
              ? { kind: 'revoked' }
              : {
                  kind: 'granted',
                  operatorId: 'alice',
                  deviceId: 'device',
                  policyRevision: 'v1',
                },
        },
      });
      return { store, runtime };
    };
    let instance = compose();
    async function close() {
      await instance.runtime.close();
      instance.store.close();
    }
    return {
      root,
      graph,
      database,
      action: { ...operation, environmentId },
      get runtime() {
        return instance.runtime;
      },
      close,
      async restart() {
        await close();
        instance = compose();
      },
      revoke() {
        revoked = true;
      },
      access: { taskId, request, taskCreatedAt: task.createdAt },
      read(id: string, createdAt = task.createdAt) {
        return createProjectTaskRoomRoutes(instance.runtime).request(
          `/${taskId}/room/attachments/${id}?taskCreatedAt=${createdAt}`,
        );
      },
    };
  };
}

test.each([
  ['history admission', 3, false],
  ['worker precommit', 4, false],
  ['delivery', 5, true],
] as const)(
  'Task reservation denied at %s preserves the graph fence only after commit',
  async (_, deniedAt, committed) => {
    const host = transferFixture();
    const target = await host('target');
    try {
      const begin = vi.spyOn(target.graph, 'transferRoom');
      expect(
        await target.runtime.transferRoomReplica({
          ...target.action,
          replica: { action: 'reserve', scopeDigest: 'malformed' },
        }),
      ).toEqual({ kind: 'denied' });
      expect(begin).not.toHaveBeenCalled();
      const ready = await target.runtime.transferRoomReplica({
        ...target.action,
        replica: { action: 'check' },
      });
      if (ready.kind !== 'ready')
        throw new Error('Expected target to be ready');
      // The runtime and graph first authorize the request, then the history
      // owner checks at admission, worker precommit and result delivery.
      let checks = 0;
      expect(
        await target.runtime.transferRoomReplica({
          ...target.action,
          current: () => ++checks < deniedAt,
          replica: { action: 'reserve', scopeDigest: ready.scopeDigest },
        }),
      ).toEqual({ kind: 'denied' });
      expect(checks).toBe(deniedAt);
      const db = new DatabaseSync(target.database, { readOnly: true });
      try {
        expect(
          db
            .prepare('SELECT operation_id FROM project_task_room_source_seals')
            .all(),
        ).toEqual(
          committed ? [{ operation_id: target.action.operationId }] : [],
        );
      } finally {
        db.close();
      }
      const rename = target.graph.updateTaskTitle(
        target.access.taskId,
        'Editable',
        target.access.taskCreatedAt,
      );
      if (committed)
        await expect(rename).rejects.toThrow('locked for transfer');
      else await expect(rename).resolves.toMatchObject({ title: 'Editable' });
    } finally {
      await target.close();
    }
  },
);

test('Task transfer binds only posted files to the approved target and verifies their bytes after restart', async () => {
  const host = transferFixture();
  const source = await host('source');
  const target = await host('target');
  try {
    expect((await source.runtime.discover(source.access)).kind).toBe('opened');
    const files = await source.runtime.storeAttachments({
      ...source.access,
      attachments: [image, { ...image, name: 'never-posted.png' }],
    });
    if (!files) throw new Error('Expected stored files');
    const [file, unposted] = files;
    expect(
      (
        await source.runtime.message({
          ...source.access,
          proposalId: 'posted',
          text: 'See this',
          attachments: [file],
          expectedTaskCreatedAt: source.access.taskCreatedAt,
        })
      ).kind,
    ).toBe('committed');
    const ready = await target.runtime.transferRoomReplica({
      ...target.action,
      replica: { action: 'check' },
    });
    if (ready.kind !== 'ready') throw new Error('Expected target to be ready');
    expect(
      await source.runtime.transferRoomReplica({
        ...source.action,
        replica: { action: 'inspect', scopeDigest: ready.scopeDigest },
      }),
    ).toEqual(ready);
    expect(
      await target.runtime.transferRoomReplica({
        ...target.action,
        replica: { action: 'reserve', scopeDigest: ready.scopeDigest },
      }),
    ).toEqual(ready);
    await target.restart();
    expect(
      await target.runtime.transferRoomReplica({
        ...target.action,
        replica: { action: 'check' },
      }),
    ).toEqual(ready);
    const archive = await source.runtime.transferRoomReplica({
      ...source.action,
      replica: { action: 'export', scopeDigest: ready.scopeDigest },
    });
    expect(archive.kind).toBe('exported');
    if (archive.kind !== 'exported') throw new Error('Expected a file archive');
    expect(archive.packet).not.toContain(unposted.id);
    expect(archive.packet).not.toContain(source.root);
    expect(archive.packet).not.toContain('data:image');
    await rm(join(source.root, 'files', 'blobs'), { recursive: true });
    await source.restart();
    expect(
      await source.runtime.transferRoomReplica({
        ...source.action,
        replica: { action: 'export', scopeDigest: ready.scopeDigest },
      }),
    ).toEqual(archive);
    const packet = archive.packet.replace('iVBORw0KGgo=', 'iVBORw0KGgE=');
    expect(packet).not.toBe(archive.packet);
    expect(
      await target.runtime.transferRoomReplica({
        ...target.action,
        replica: { action: 'import', packet },
      }),
    ).toEqual({ kind: 'conflict' });
    expect((await target.read(file.id)).status).toBe(404);
    expect(
      await target.runtime.transferRoomReplica({
        ...target.action,
        replica: { action: 'import', packet: archive.packet },
      }),
    ).toEqual({ kind: 'imported' });
    expect(
      await target.runtime.transferRoomReplica({
        ...target.action,
        replica: {
          action: 'activate',
          packetDigest: replicaDigest(archive.packet),
        },
      }),
    ).toEqual({ kind: 'activated' });
    await target.restart();
    const response = await target.read(file.id);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).toString('base64')).toBe(
      'iVBORw0KGgo=',
    );
    expect((await target.read(unposted.id)).status).toBe(404);
    expect((await target.read(file.id, 'old')).status).toBe(404);
    expect(
      await target.runtime.resolveAttachments({
        ...target.access,
        attachments: [file],
      }),
    ).toEqual([image]);
    expect(
      (
        await target.runtime.message({
          ...target.access,
          proposalId: 'reuse',
          text: 'Again',
          attachments: [file],
          expectedTaskCreatedAt: target.access.taskCreatedAt,
        })
      ).kind,
    ).toBe('committed');
    await expect(
      target.runtime.resolveAttachments({
        ...target.access,
        attachments: [{ ...file, name: 'forged.png' }],
      }),
    ).rejects.toThrow();
    const db = new DatabaseSync(target.database);
    try {
      db.prepare(
        'UPDATE project_task_room_replica_files SET encoded_bytes=?',
      ).run('iVBORw0KGgE=');
    } finally {
      db.close();
    }
    expect((await target.read(file.id)).status).toBe(404);
    const repaired = new DatabaseSync(target.database);
    try {
      repaired
        .prepare('UPDATE project_task_room_replica_files SET encoded_bytes=?')
        .run('iVBORw0KGgo=');
    } finally {
      repaired.close();
    }
    expect((await target.read(file.id)).status).toBe(200);
    target.revoke();
    expect((await target.read(file.id)).status).toBe(404);
  } finally {
    await source.close();
    await target.close();
  }
});
