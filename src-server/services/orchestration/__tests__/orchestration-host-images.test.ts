import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import { ACP_SESSION_STARTED_FRESH_CODE } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { createAttachmentRoutes } from '../../../routes/orchestration/attachments.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { receiptBus } from '../../infra/receipt-bus.js';
import {
  commitEngineLaunch,
  engineSessionTmpDir,
  installSessionTmpDirPolicy,
  sessionTempRoot,
} from '../../infra/session-tmpdir.js';
import { workloadBudgetEngineContext } from '../../infra/workload-budget.js';
import { ChatHostImagesSetting } from '../chat-host-images-setting.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { hostImageAgentInstruction } from '../host-image-turn-capture.js';
import { OrchestrationService } from '../orchestration-service.js';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(actual.homedir) };
});

/**
 * chat-host-images through the real service and store: a settled reply's
 * host image becomes a blob bound to its own thread, the attachment route
 * serves it only to a reader of that thread, and with the preview off
 * nothing is read, stored or told to the agent.
 */

const FIXTURE = readFileSync(
  join(import.meta.dirname, 'fixtures', 'host-images', 'chromium.png'),
);

class FakeAdapter implements ProviderAdapterShape {
  readonly metadata: ProviderAdapterMetadata = {
    displayName: 'codex Runtime',
    description: 'codex adapter for tests',
    capabilities: ['agent-runtime'],
    engineId: engineId('codex'),
    builtin: true,
  };
  readonly provider = 'codex' as const;
  readonly sessions = new Map<string, ProviderSession>();
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly turns: ProviderSendTurnInput[] = [];

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    // As every spawning adapter does at its session start: prepare, then
    // commit once the session is registered.
    const dir = engineSessionTmpDir(input.threadId);
    commitEngineLaunch(input.threadId, dir ? { own: dir } : undefined);
    const now = new Date().toISOString();
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      cwd: input.cwd,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    return session;
  }
  async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    this.turns.push(input);
    return { threadId: input.threadId, turnId: `turn-${this.turns.length}` };
  }
  async interruptTurn() {
    return { outcome: 'no-active-turn' } as const;
  }
  async respondToRequest(): Promise<void> {}
  async stopSession(threadId: string): Promise<void> {
    this.sessions.delete(threadId);
  }
  async stopAll(): Promise<void> {
    this.sessions.clear();
  }
  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }
  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }
  async getPrerequisites() {
    return [];
  }
}

const registryOf = (
  adapter: ProviderAdapterShape,
): IProviderAdapterRegistry => ({
  register() {},
  get: (provider) => (provider === adapter.provider ? adapter : undefined),
  list: () => [adapter],
});

async function waitUntil<T>(
  read: () => T | undefined,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const makeTempDir = trackTempDirs();

describe('chat-host-images through OrchestrationService', () => {
  // Alice is the Station's owner, at her own Station: her chats start a
  // coding engine. Bob is somebody else and only reads.
  testUsesOwnerIds('alice');
  const OWNER = { userId: 'alice' };
  let base: string;
  let workspace: string;
  let store: EventStore;
  let service: OrchestrationService;
  let adapter: FakeAdapter;
  let configLoader: ConfigLoader;
  let setting: ChatHostImagesSetting;
  /** The operator's Settings choice, through the real app config store. */
  const setImages = (on: boolean) =>
    configLoader.updateAppConfig({ chatHostImages: on });

  beforeEach(async () => {
    base = realpathSync(makeTempDir('orchestration-host-images-'));
    // A checkout can be under a hidden directory in the real user's home.
    const userHome = join(base, 'user-home');
    mkdirSync(userHome);
    vi.mocked(homedir).mockReturnValue(userHome);
    workspace = join(base, 'workspace');
    mkdirSync(workspace);
    writeFileSync(join(workspace, 'comparison.png'), FIXTURE);
    store = new EventStore(join(base, 'orchestration.sqlite'));
    const silent = {
      debug() {},
      info() {},
      warn() {},
      error() {},
    } as never;
    const previews = new FeaturePreviewRegistry(join(base, 'home'), silent);
    configLoader = new ConfigLoader({ projectHomeDir: join(base, 'home') });
    // The runtime's composition: one setting read at every consuming branch.
    setting = new ChatHostImagesSetting({
      readAppConfig: () => configLoader.readAppConfigSync(),
      savedPreviewChoice: () => previews.savedChoice('chat-host-images'),
      forgetSavedPreviewChoice: async () => {},
      mutateAppConfig: (mutate) => configLoader.mutateAppConfig(mutate),
      logger: silent,
    });
    // Each test starts opted out and turns it on where it needs it.
    await setImages(false);
    const hostImagesEnabled = () => setting.enabled();
    adapter = new FakeAdapter();
    service = new OrchestrationService({
      adapterRegistry: registryOf(adapter),
      eventBus: new EventBus(),
      eventStore: store,
      logger: { debug: vi.fn(), warn: vi.fn() },
      hostImagesEnabled,
    });
  });

  afterEach(async () => {
    vi.mocked(homedir).mockReset();
    await service.shutdown();
    store.close();
    receiptBus.resetForTest();
  });

  /** One turn whose reply names `markdown`, emitted the way an engine does. */
  async function replyTurn(
    threadId: string,
    markdown: string | (() => string),
    cwd: string = workspace,
  ): Promise<string> {
    await service.dispatch(
      {
        type: 'startSession',
        input: { threadId, provider: 'codex', cwd, metadata: { ...OWNER } },
      },
      OWNER,
    );
    await service.dispatch(
      {
        type: 'sendTurn',
        input: { threadId, input: 'show me' },
      },
      OWNER,
    );
    const turnId = `turn-${adapter.turns.length}`;
    const at = () => new Date().toISOString();
    const eventContext = { provider: 'codex' as const, threadId, turnId };
    adapter.events.push({
      ...eventContext,
      eventId: `${threadId}-start`,
      createdAt: at(),
      method: 'turn.started',
    });
    adapter.events.push({
      ...eventContext,
      eventId: `${threadId}-delta`,
      createdAt: at(),
      method: 'content.text-delta',
      itemId: `${threadId}-item`,
      delta: typeof markdown === 'function' ? markdown() : markdown,
    });
    adapter.events.push({
      ...eventContext,
      eventId: `${threadId}-done`,
      createdAt: at(),
      method: 'turn.completed',
      finishReason: 'stop',
    });
    await waitUntil(() =>
      store.latestEventByMethod(threadId, 'turn.completed'),
    );
    await service['hostImages'].settled();
    return turnId;
  }

  test('preview on: the agent is told, the image is stored, bound and served to readers of that thread only', async () => {
    await setImages(true);
    const path = join(workspace, 'comparison.png');
    await replyTurn(
      'thread-a',
      `Before and after: ![sizing](${path}) and ![x](/etc/passwd.png)`,
    );
    // No temp root was launched (no TMPDIR policy here): only the folder.
    expect(adapter.turns[0].ambientContext).toContain(
      hostImageAgentInstruction({ workingFolder: true, tmpdir: false }),
    );
    expect(adapter.turns[0].ambientContext).not.toContain('$TMPDIR');

    const stored = store.latestEventByMethod(
      'thread-a',
      'content.host-images',
    )?.payload;
    if (stored?.method !== 'content.host-images')
      throw new Error('no host images event');
    expect(stored.sources).toEqual([
      { path, attachmentIndex: 0 },
      { path: '/etc/passwd.png', refused: 'outside-allowed-roots' },
    ]);
    const ref = stored.attachments?.[0].blobRef;
    expect(ref).toMatch(/^sha256-[0-9a-f]{64}$/);
    // Persisted by reference, never by bytes.
    expect(stored.attachments?.[0].dataUrl).toBeUndefined();
    expect(store.listAttachmentThreads(ref!)).toEqual(['thread-a']);

    // Another session on the same Station, whose reader is someone else.
    await replyTurn('thread-b', 'no images here');
    const readable: Record<string, string[]> = {
      alice: ['thread-a'],
      bob: ['thread-b'],
    };
    const principalOf = (request: Request) =>
      request.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
    const app = new Hono().route(
      '/api/attachments',
      createAttachmentRoutes({
        readAttachment: (candidate) => store.readAttachmentBlob(candidate),
        threadsForAttachment: (candidate, request) =>
          store.listAttachmentCandidateThreads(candidate, principalOf(request)),
        canReadSession: (threadId, request) =>
          (readable[principalOf(request)] ?? []).includes(threadId),
      }),
    );
    const owner = await app.request(`/api/attachments/${ref}`, {
      headers: { Authorization: 'Bearer alice' },
    });
    expect(owner.status).toBe(200);
    expect(Buffer.from(await owner.arrayBuffer()).equals(FIXTURE)).toBe(true);
    const stranger = await app.request(`/api/attachments/${ref}`, {
      headers: { Authorization: 'Bearer bob' },
    });
    expect(stranger.status).toBe(404);

    // The durable projection hands the client the turn's map.
    const messages = projectRuntimeEventsToMessages(
      store.listEvents('thread-a').map((event) => event.payload),
    );
    const reply = messages.find((message) => message.role === 'assistant');
    expect(reply?.metadata?.hostImages).toEqual({
      images: {
        [path]: { blobRef: ref, mimeType: 'image/png', name: 'comparison.png' },
      },
      refused: { '/etc/passwd.png': 'outside-allowed-roots' },
    });
  });

  test('a session launched with its own temp folder is told about $TMPDIR, and an image saved there is kept', async () => {
    await setImages(true);
    const previous = process.env.STATION_HOME;
    process.env.STATION_HOME = join(base, 'station-home');
    const uninstall = installSessionTmpDirPolicy(() => setting.enabled());
    try {
      let saved = '';
      await replyTurn('thread-tmp', () => {
        const tmp = sessionTempRoot('thread-tmp');
        if (!tmp) throw new Error('no temp root was launched');
        saved = join(tmp, 'shot.png');
        writeFileSync(saved, FIXTURE);
        return `![shot](${saved})`;
      });
      const line = adapter.turns[0].ambientContext
        ?.split('\n')
        .find((text) => text.includes('Station chat images'));
      expect(line).toContain('![alt](/absolute/path)');
      expect(line).toContain('PNG/JPEG/GIF/WebP');
      expect(line).toContain('512 KiB');
      expect(line).toContain('only in the working directory or $TMPDIR');
      const stored = store.latestEventByMethod(
        'thread-tmp',
        'content.host-images',
      )?.payload;
      if (stored?.method !== 'content.host-images') throw new Error('none');
      expect(stored.sources).toEqual([{ path: saved, attachmentIndex: 0 }]);
    } finally {
      uninstall();
      if (previous === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previous;
    }
  });

  test('a chat with no admissible folder but its own temp folder is told only about $TMPDIR', async () => {
    await setImages(true);
    const previous = process.env.STATION_HOME;
    process.env.STATION_HOME = join(base, 'station-home');
    const uninstall = installSessionTmpDirPolicy(() => setting.enabled());
    try {
      await replyTurn('thread-tmp-only', 'nothing', homedir());
      expect(adapter.turns[0].ambientContext).toContain(
        hostImageAgentInstruction({ workingFolder: false, tmpdir: true }),
      );
      expect(adapter.turns[0].ambientContext).not.toContain(
        'working directory',
      );
    } finally {
      uninstall();
      if (previous === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previous;
    }
  });

  test('a chat with no admissible folder and no temp folder is not told at all', async () => {
    await setImages(true);
    await replyTurn('thread-home', 'nothing', homedir());
    expect(adapter.turns[0].ambientContext ?? '').not.toContain(
      'Station chat images',
    );
  });

  test('a first turn carries both the workload budget and the host-image instruction', async () => {
    await setImages(true);
    const limits = {
      memoryMaxBytes: 2 * 1024 ** 3,
      swapMaxBytes: 0,
      tasksMax: 512,
    };
    Object.assign(adapter.metadata, { workloadScope: 'engine-process' });
    await service.shutdown();
    service = new OrchestrationService({
      adapterRegistry: registryOf(adapter),
      eventBus: new EventBus(),
      eventStore: store,
      logger: { debug: vi.fn(), warn: vi.fn() },
      hostImagesEnabled: () => setting.enabled(),
      workloadEngineLimits: () => limits,
    });
    await replyTurn('thread-both', 'nothing');
    const context = adapter.turns[0].ambientContext ?? '';
    expect(context).toContain(workloadBudgetEngineContext(limits));
    expect(context).toContain(
      hostImageAgentInstruction({ workingFolder: true, tmpdir: false }),
    );
  });

  test('an engine that started a new session (acp.session-started-fresh) is told about host images again', async () => {
    await setImages(true);
    await replyTurn('thread-images-fresh', 'nothing');
    const instruction = hostImageAgentInstruction({
      workingFolder: true,
      tmpdir: false,
    });
    expect(adapter.turns[0].ambientContext ?? '').toContain(instruction);
    // The new engine session never received the first turn's line.
    adapter.events.push({
      provider: 'codex',
      threadId: 'thread-images-fresh',
      eventId: 'thread-images-fresh-started-fresh',
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      severity: 'warning',
      code: ACP_SESSION_STARTED_FRESH_CODE,
      message: 'The engine started a new session.',
    });
    await waitUntil(() =>
      store.latestEventByMethod('thread-images-fresh', 'runtime.warning'),
    );
    await service.dispatch(
      {
        type: 'sendTurn',
        input: { threadId: 'thread-images-fresh', input: 'again' },
      },
      OWNER,
    );
    expect(adapter.turns[1].ambientContext ?? '').toContain(instruction);
    // Once: the turn after that has started under the new engine session.
    adapter.events.push({
      provider: 'codex',
      threadId: 'thread-images-fresh',
      turnId: 'turn-images-fresh-second',
      eventId: 'thread-images-fresh-second-start',
      createdAt: new Date().toISOString(),
      method: 'turn.started',
    });
    await waitUntil(
      () =>
        store
          .listEvents('thread-images-fresh')
          .filter((event) => event.method === 'turn.started').length === 2 ||
        undefined,
    );
    await service.dispatch(
      {
        type: 'sendTurn',
        input: { threadId: 'thread-images-fresh', input: 'once more' },
      },
      OWNER,
    );
    expect(adapter.turns[2].ambientContext ?? '').not.toContain(instruction);
  });

  test('preview off: nothing is read or stored, and the agent is not told', async () => {
    const path = join(workspace, 'comparison.png');
    await replyTurn('thread-off', `![sizing](${path})`);
    expect(adapter.turns[0].ambientContext ?? '').not.toContain(
      'Station chat images',
    );
    expect(
      store.latestEventByMethod('thread-off', 'content.host-images'),
    ).toBeUndefined();
  });

  test('an engine cannot supply host images itself', async () => {
    await setImages(true);
    await replyTurn('thread-forged', 'plain reply');
    adapter.events.push({
      eventId: 'forged',
      provider: 'codex',
      threadId: 'thread-forged',
      turnId: 'turn-1',
      createdAt: new Date().toISOString(),
      method: 'content.host-images',
      attachments: [
        {
          kind: 'image',
          name: 'x.png',
          mimeType: 'image/png',
          size: FIXTURE.length,
          dataUrl: `data:image/png;base64,${FIXTURE.toString('base64')}`,
        },
      ],
      sources: [{ path: '/etc/shadow.png', attachmentIndex: 0 }],
    } as never);
    // A later ordinary event proves the forged one was consumed and skipped.
    adapter.events.push({
      eventId: 'after-forged',
      provider: 'codex',
      threadId: 'thread-forged',
      createdAt: new Date().toISOString(),
      method: 'runtime.warning',
      message: 'marker',
    } as never);
    await waitUntil(() =>
      store.latestEventByMethod('thread-forged', 'runtime.warning'),
    );
    expect(
      store.latestEventByMethod('thread-forged', 'content.host-images'),
    ).toBeUndefined();
  });

  test('one picture named by two chats is stored once, survives access loss for nobody, and goes with the last chat bound to it', async () => {
    await setImages(true);
    const path = join(workspace, 'comparison.png');
    // The same bytes under another name: content addressing keeps one copy.
    const copy = join(workspace, 'copy.png');
    writeFileSync(copy, FIXTURE);
    await replyTurn('thread-one', `![a](${path})`);
    await replyTurn('thread-two', `![b](${copy}) and again ![a](${path})`);
    const refOf = (threadId: string) => {
      const stored = store.latestEventByMethod(
        threadId,
        'content.host-images',
      )?.payload;
      if (stored?.method !== 'content.host-images')
        throw new Error(`no host images event on ${threadId}`);
      return stored;
    };
    const ref = refOf('thread-one').attachments?.[0].blobRef as string;
    const second = refOf('thread-two');
    // Both paths of the second reply point at the one stored blob.
    expect(second.attachments?.map((item) => item.blobRef)).toEqual([ref, ref]);
    expect(
      readdirSync(join(base, 'attachments'), { recursive: true }).filter(
        (entry) => String(entry).includes(ref.replace(/^sha256-/, '')),
      ),
    ).toHaveLength(1);
    expect(store.listAttachmentThreads(ref).sort()).toEqual([
      'thread-one',
      'thread-two',
    ]);

    // Access to a chat is checked on every read: a cached tag is no pass.
    const readable: Record<string, string[]> = { alice: ['thread-one'] };
    const principalOf = (request: Request) =>
      request.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
    const app = new Hono().route(
      '/api/attachments',
      createAttachmentRoutes({
        readAttachment: (candidate) => store.readAttachmentBlob(candidate),
        threadsForAttachment: (candidate, request) =>
          store.listAttachmentCandidateThreads(candidate, principalOf(request)),
        canReadSession: (threadId, request) =>
          (readable[principalOf(request)] ?? []).includes(threadId),
      }),
    );
    const read = (etag?: string) =>
      app.request(`/api/attachments/${ref}`, {
        headers: {
          Authorization: 'Bearer alice',
          ...(etag ? { 'If-None-Match': etag } : {}),
        },
      });
    const first = await read();
    expect(first.status).toBe(200);
    const etag = first.headers.get('ETag') ?? '';
    expect((await read(etag)).status).toBe(304);
    readable.alice = [];
    expect((await read(etag)).status).toBe(404);
    expect((await read()).status).toBe(404);

    // Deleting one chat keeps the bytes the other still shows; deleting the
    // last one removes them from disk.
    readable.alice = ['thread-one', 'thread-two'];
    store.deleteThread('thread-one');
    expect(store.listAttachmentThreads(ref)).toEqual(['thread-two']);
    expect(store.readAttachmentBlob(ref)?.equals(FIXTURE)).toBe(true);
    expect((await read()).status).toBe(200);
    store.deleteThread('thread-two');
    expect(store.listAttachmentThreads(ref)).toEqual([]);
    expect(store.readAttachmentBlob(ref)).toBeUndefined();
    expect((await read()).status).toBe(404);
  });

  test('opted out: a new chat gets no own temp folder, is not told, and turning the preview back on reads no earlier turn', async () => {
    const previous = process.env.STATION_HOME;
    process.env.STATION_HOME = join(base, 'station-home');
    // The runtime's binding: the same selector decides the engine TMPDIR.
    const uninstall = installSessionTmpDirPolicy(() => setting.enabled());
    try {
      await setImages(false);
      const path = join(workspace, 'comparison.png');
      await replyTurn('thread-opted-out', `![sizing](${path})`);
      expect(sessionTempRoot('thread-opted-out')).toBeUndefined();
      expect(adapter.turns[0].ambientContext ?? '').not.toContain(
        'Station chat images',
      );
      expect(
        store.latestEventByMethod('thread-opted-out', 'content.host-images'),
      ).toBeUndefined();

      // Back on: only a turn that settles from now on is read.
      await setImages(true);
      await service['hostImages'].settled();
      expect(
        store.latestEventByMethod('thread-opted-out', 'content.host-images'),
      ).toBeUndefined();
      await replyTurn('thread-opted-in', `![sizing](${path})`);
      expect(sessionTempRoot('thread-opted-in')).toBeDefined();
      const stored = store.latestEventByMethod(
        'thread-opted-in',
        'content.host-images',
      )?.payload;
      if (stored?.method !== 'content.host-images') throw new Error('none');
      expect(stored.sources).toEqual([{ path, attachmentIndex: 0 }]);
    } finally {
      uninstall();
      if (previous === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previous;
    }
  });

  test('a turn that settles while the preview is off is not read, even behind a capture still in flight', async () => {
    await setImages(true);
    const path = join(workspace, 'comparison.png');
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const capture = service['hostImages'] as unknown as {
      deps: { hooks?: unknown };
    };
    const beforeOpen = vi.fn(() => gate);
    capture.deps.hooks = { beforeOpen };
    await service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId: 'thread-queue',
          provider: 'codex',
          cwd: workspace,
          metadata: { ...OWNER },
        },
      },
      OWNER,
    );
    const emitTurn = async (turnId: string) => {
      await service.dispatch(
        {
          type: 'sendTurn',
          input: { threadId: 'thread-queue', input: 'show me' },
        },
        OWNER,
      );
      const common = {
        provider: 'codex' as const,
        threadId: 'thread-queue',
        turnId,
        createdAt: new Date().toISOString(),
      };
      adapter.events.push({
        ...common,
        eventId: `${turnId}-start`,
        method: 'turn.started',
      });
      adapter.events.push({
        ...common,
        eventId: `${turnId}-delta`,
        method: 'content.text-delta',
        itemId: `${turnId}-item`,
        delta: `![sizing](${path})`,
      });
      adapter.events.push({
        ...common,
        eventId: `${turnId}-done`,
        method: 'turn.completed',
        finishReason: 'stop',
      });
      await waitUntil(() =>
        store
          .listEvents('thread-queue')
          .some(
            (event) =>
              event.method === 'turn.completed' && event.turnId === turnId,
          )
          ? true
          : undefined,
      );
    };
    await emitTurn('turn-q1');
    await waitUntil(() =>
      beforeOpen.mock.calls.length > 0 ? true : undefined,
    );
    // The operator opts out while the first capture is still reading.
    await setImages(false);
    await emitTurn('turn-q2');
    release();
    await service['hostImages'].settled();
    expect(beforeOpen).toHaveBeenCalledOnce();
    expect(
      store.latestEventByMethod('thread-queue', 'content.host-images'),
    ).toBeUndefined();
  });

  test('turning the preview off between settle and publish publishes nothing', async () => {
    await setImages(true);
    const capture = service['hostImages'] as unknown as {
      deps: { hooks?: unknown };
    };
    const beforeOpen = vi.fn(async () => {
      await setImages(false);
    });
    capture.deps.hooks = { beforeOpen };
    await replyTurn(
      'thread-toggle',
      `![sizing](${join(workspace, 'comparison.png')})`,
    );
    expect(beforeOpen).toHaveBeenCalledOnce();
    expect(
      store.latestEventByMethod('thread-toggle', 'content.host-images'),
    ).toBeUndefined();
  });
});
