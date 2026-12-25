/** Real browser route/registry, room binding authority, Git pins, SQLite and blobs; only CDP is doubled. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { parseWalkthrough } from '@kontourai/station-contracts/walkthrough';
import * as lifecycle from '@kontourai/station-shared/lifecycle-events';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ProjectFileTransactions } from '../../domain/project-file-transactions.js';
import { bindLocalMediaPreviews } from '../../runtime/bootstrap/local-media-runtime.js';
import { StationRuntime } from '../../runtime/bootstrap/station-runtime.js';
import {
  createStationControlCallerRecordResolver,
  resolveStationControlCallerFromToken,
} from '../../runtime/mcp/station-control-caller.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpToken,
} from '../../runtime/mcp/station-control-mcp-token.js';
import type { BrowserProjectAuthorizer } from '../../services/browser/browser-access.js';
import { createBrowserPrincipalAuthorizer } from '../../services/browser/browser-agent-authority.js';
import { BrowserAutomation } from '../../services/browser/browser-automation.js';
import {
  type BrowserHost,
  type CdpTransport,
  createLocalBrowserHostResolver,
} from '../../services/browser/browser-host.js';
import { BrowserHumanTaskClip } from '../../services/browser/browser-human-task-clip.js';
import { BrowserLiveSurfaces } from '../../services/browser/browser-live-surfaces.js';
import { BrowserProjectSettingsStore } from '../../services/browser/browser-project-settings.js';
import {
  type BrowserSessionActor,
  BrowserSessionRegistry,
} from '../../services/browser/browser-session-registry.js';
import {
  locateExecutable,
  runBoundedToolCapture,
} from '../../services/devices/device-host-tools.js';
import {
  FeaturePreviewRegistry,
  type FeaturePreviewSelector,
} from '../../services/feature-previews/feature-preview-registry.js';
import { jpegSize } from '../../services/live-surface/jpeg-size.js';
import { LiveSurfaceRegistry } from '../../services/live-surface/registry.js';
import {
  ActionOperationService,
  FileActionOperationStore,
} from '../../services/operations/action-operation-service.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { ProjectTaskRoomRuntime } from '../../services/orchestration/project-task-room-runtime.js';
import { SESSION_LOCAL_PROJECT_ID_METADATA_KEY } from '../../services/orchestration/session-project-identity.js';
import { TaskReviewSend } from '../../services/orchestration/task-review-send.js';
import { localProjectIdFor } from '../../services/projects/project-local-id.js';
import { TaskBrowserCapture } from '../../services/projects/task-browser-capture.js';
import { TaskBrowserRecording } from '../../services/projects/task-browser-recording.js';
import { TaskCaptureBlobStore } from '../../services/projects/task-capture-blob-store.js';
import { TaskReviewModule } from '../../services/projects/task-review-module.js';
import { TaskWalkthroughStore } from '../../services/walkthroughs/task-walkthrough-store.js';
import { WalkthroughService } from '../../services/walkthroughs/walkthrough-service.js';
import {
  BROWSER_RECORD_MAX_DURATION_MS,
  BROWSER_RECORD_MAX_ENCODED_BYTES,
} from '../../tools/station-browser-policy.js';
import { STATION_CONTROL_CALLER_TOKEN_HEADER } from '../../tools/station-control-shared.js';
import { execGit } from '../../utils/git-exec.js';
import { createLogger } from '../../utils/logger.js';
import { createBrowserAgentRoutes } from '../browser-agent.js';
import { createTaskReviewRoutes } from '../orchestration/task-review.js';
import { createTaskReviewCaptureRoutes } from '../orchestration/task-review-captures.js';

const temporary = trackTempDirs();
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
  __resetStationControlMcpTokensForTests();
});
const OPERATOR = 'human:local:operator';
const PROJECT_ID = 'bedbf164-242c-48c1-b1f2-ea1d9fddd20e';
const OTHER_PROJECT_ID = '542a89f0-cef2-48fc-8d80-1c0b8446f683';
const PROJECT_SLUG = 'review-demo';
const projects = {
  listProjects: () => [
    { id: PROJECT_ID, slug: PROJECT_SLUG },
    { id: OTHER_PROJECT_ID, slug: 'other-project' },
  ],
};
const projectIdFor = (identity: string) =>
  localProjectIdFor(projects, identity);
const people: Record<string, { id: string; actor: BrowserSessionActor }> = {
  person: { id: OPERATOR, actor: { kind: 'operator' } },
  'admin-a': {
    id: 'admin-a',
    actor: { kind: 'project-admin', principalId: 'admin-a' },
  },
  'admin-b': {
    id: 'admin-b',
    actor: { kind: 'project-admin', principalId: 'admin-b' },
  },
};
const personFor = (request: Request) =>
  people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''];
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=',
  'base64',
);
const PNG_64 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAKklEQVR4nO3NQQ0AAAjEMEjwL5lggvt1AtbeyjbhPwAAAAAAAAAAAHjrAA+jAXywnK1EAAAAAElFTkSuQmCC',
  'base64',
);
const FRAME_RED = Buffer.from(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAE0AAQEAAAAAAAAAAAAAAAAAAAAGAQEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCABAAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLASbfwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH/2Q==',
  'base64',
);
const FRAME_BLUE = Buffer.from(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAE0AAQEAAAAAAAAAAAAAAAAAAAAHAQEBAQAAAAAAAAAAAAAAAAAABQcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCABAAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCOAN/SgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH/2Q==',
  'base64',
);
const mediaOverride = process.env.STATION_WALKTHROUGH_TEST_FFMPEG_DIR;
const ffmpeg = mediaOverride
  ? join(mediaOverride, 'ffmpeg')
  : await locateExecutable('ffmpeg', []);
const ffprobe = mediaOverride
  ? join(mediaOverride, 'ffprobe')
  : await locateExecutable('ffprobe', []);
const mediaReady =
  !!ffmpeg && !!ffprobe && existsSync(ffmpeg) && existsSync(ffprobe);
if (!mediaReady)
  console.warn('SKIP real Task Walkthrough encoding: ffmpeg/ffprobe absent.');
const digest = (bytes: Buffer) =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
async function git(cwd: string, args: string[]) {
  return (
    await execGit(args, {
      cwd,
      windowsHide: true,
      timeout: 10000,
      env: {
        GIT_AUTHOR_NAME: 'Station test',
        GIT_AUTHOR_EMAIL: 'test@station.dev',
        GIT_COMMITTER_NAME: 'Station test',
        GIT_COMMITTER_EMAIL: 'test@station.dev',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    })
  ).stdout.trim();
}
async function harness(
  options: {
    unregisteredTaskProject?: boolean;
    oversized?: boolean;
    tildeWorkspace?: boolean;
    duringShot?: (workspace: string) => void | Promise<void>;
    callerProjectId?: string;
    screenshotBytes?: Buffer;
    maxHomeBytes?: number;
    storageInRepository?: boolean;
    recording?: boolean;
    recordingPreview?: boolean;
    /** The Walkthroughs selector, when a test composes the real previews. */
    walkthroughsPreview?: FeaturePreviewSelector;
    continuousFrames?: boolean;
    stillFrame?: boolean;
    encoderPath?: string;
    beforeResolveFfmpeg?: () => Promise<void>;
    duringFrame?: (workspace: string) => void;
  } = {},
) {
  // Room authority can already be granted when the capture's local registry
  // no longer contains that Project. Keep the two authority reads independent.
  const captureProjectIdFor = (identity: string) =>
    localProjectIdFor(
      {
        listProjects: () =>
          options.unregisteredTaskProject ? [] : projects.listProjects(),
      },
      identity,
    );
  const home = temporary('station-capture-home-');
  const workspace = temporary('station-capture-workspace-');
  const projectFiles = new ProjectFileTransactions(home);
  if (options.recording)
    await projectFiles.createProject(PROJECT_SLUG, {
      id: PROJECT_ID,
      slug: PROJECT_SLUG,
    });
  await git(workspace, ['init']);
  writeFileSync(join(workspace, 'file.txt'), 'committed\n');
  await git(workspace, ['add', 'file.txt']);
  await git(workspace, ['commit', '-m', 'fixture']);
  const commit = await git(workspace, ['rev-parse', 'HEAD']);
  const task: TaskRecord = {
    id: 'task-a',
    projectId: PROJECT_SLUG,
    title: 'Capture',
    description: '',
    priority: 'normal',
    status: 'ready',
    createdBy: OPERATOR,
    createdAt: '2026-10-25T00:00:00.000Z',
    updatedAt: '2026-10-25T00:00:00.000Z',
    agentId: 'claude',
    sessionId: 'agent-a',
    workspaceBinding: {
      availability: 'available',
      workingDirectory: options.tildeWorkspace
        ? `~/${relative(homedir(), workspace)}`
        : workspace,
    },
  };
  const tasks = new Map([
    ['task-a', task],
    ['task-b', { ...task, id: 'task-b', sessionId: undefined }],
  ]);
  const taskGraph = {
    readTaskView: (id: string) => tasks.get(id) ?? null,
    readTaskForOpen: async (id: string) => tasks.get(id) ?? null,
  };
  let shots = 0;
  const listeners = new Map<
    string,
    Set<(params: unknown, sessionId?: string) => void>
  >();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let streams = 0;
  let notifyStreamStarted!: () => void;
  const streamStarted = new Promise<void>((resolve) => {
    notifyStreamStarted = resolve;
  });
  const cdp: CdpTransport = {
    send: async <R>(method: string, _params?: object, sessionId?: string) => {
      if (method === 'Page.startScreencast' && options.recording) {
        streams++;
        notifyStreamStarted();
        const frames = options.stillFrame
          ? [FRAME_RED]
          : options.continuousFrames
            ? Array.from({ length: 8 }, (_, i) =>
                i % 2 === 0 ? FRAME_RED : FRAME_BLUE,
              )
            : [FRAME_RED, FRAME_BLUE];
        for (const [i, frame] of frames.entries()) {
          const timer = setTimeout(
            () => {
              timers.delete(timer);
              if (i === 0) options.duringFrame?.(workspace);
              for (const callback of listeners.get('Page.screencastFrame') ??
                [])
                callback(
                  {
                    data: frame.toString('base64'),
                    sessionId: i + 1,
                    metadata: { deviceWidth: 64, deviceHeight: 64 },
                  },
                  sessionId,
                );
            },
            30 + i * (options.continuousFrames ? 450 : 120),
          );
          timers.add(timer);
        }
      }
      if (method === 'Page.captureScreenshot') {
        shots++;
        await options.duringShot?.(workspace);
        return {
          data: (options.oversized
            ? Buffer.alloc(16 * 1024 * 1024 + 1)
            : (options.screenshotBytes ?? PNG)
          ).toString('base64'),
        } as R;
      }
      return {} as R;
    },
    on: (event, callback) => {
      const callbacks = listeners.get(event) ?? new Set();
      callbacks.add(callback);
      listeners.set(event, callbacks);
      return () => callbacks.delete(callback);
    },
    close: async () => {},
    closed: new Promise(() => {}),
  };
  let target = 0;
  const host: BrowserHost = {
    kind: 'server-chromium',
    shutdown: async () => {},
    openTarget: async () => ({
      targetId: `T${++target}`,
      cdpSessionId: `S${target}`,
    }),
    cdp: () => cdp,
    closeTarget: async () => {},
    onExit: () => () => {},
  };
  const registry = new BrowserSessionRegistry({
    stationHome: home,
    hostResolver: createLocalBrowserHostResolver(() => host),
  });
  const browser = await registry.createSession({
    projectId: PROJECT_ID,
    projectSlug: PROJECT_SLUG,
    actor: { kind: 'operator' },
    // The chat of the bound caller below, whose thread is its session id.
    threadId: 'agent-a',
    url: 'https://example.test/page?secret=value#private',
  });
  const settings = new BrowserProjectSettingsStore(home);
  const automation = new BrowserAutomation({
    sessions: registry,
    surfaces: { get: () => undefined },
    surfaceIdFor: () => undefined,
    settings,
    locatorEngine: async () => undefined,
  });
  const callerRecord = createStationControlCallerRecordResolver({
    actingPrincipal: () => ({ id: OPERATOR, source: 'session-owner' }),
    startedMetadata: () => ({
      projectSlug: PROJECT_SLUG,
      [SESSION_LOCAL_PROJECT_ID_METADATA_KEY]:
        options.callerProjectId ?? PROJECT_ID,
    }),
    localProjectId: () => options.callerProjectId ?? PROJECT_ID,
    conversationId: () => undefined,
  });
  const bound = mintStationControlMcpToken('agent-a', 'sdk-in-process').token;
  const unbound = mintStationControlMcpToken(
    'agent-exposed',
    'url-token',
  ).token;
  const noTask = mintStationControlMcpToken(
    'agent-no-task',
    'sdk-in-process',
  ).token;
  const warnings: { message: string; meta?: Record<string, unknown> }[] = [];
  const logger = {
    warn: (message: string, meta?: Record<string, unknown>) => {
      warnings.push({ message, meta });
    },
  };
  const blobs = new TaskCaptureBlobStore({
    logger,
    homeDir: home,
    forbiddenProjectRoots: options.storageInRepository
      ? [workspace, home]
      : [workspace],
    maxHomeBytes: options.maxHomeBytes,
  });
  const authorizeProject = vi.fn<BrowserProjectAuthorizer>(
    async (request, _projectId, purpose) => {
      expect(purpose).toBe('view');
      return personFor(request)?.actor;
    },
  );
  const surfaces = new LiveSurfaceRegistry();
  const live = options.recording
    ? new BrowserLiveSurfaces({
        sessions: registry,
        surfaces,
        authorizeProject,
      })
    : undefined;
  const preview = options.walkthroughsPreview ?? {
    select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
      options.recordingPreview === false
        ? branches.disabled()
        : branches.enabled(),
  };
  const taskWalkthroughs = options.recording
    ? new TaskWalkthroughStore({
        files: () => projectFiles,
        forbiddenRoots: () =>
          options.storageInRepository ? [home] : [workspace],
        projectSlugFor: (identity) =>
          projectIdFor(identity) === PROJECT_ID ? PROJECT_SLUG : undefined,
      })
    : undefined;
  let events: EventStore;
  let room: ProjectTaskRoomRuntime;
  let app: Hono;
  let recordings: TaskBrowserRecording | undefined;
  let humanTaskClip: BrowserHumanTaskClip | undefined;
  function compose() {
    events = new EventStore(join(home, 'orchestration.sqlite'));
    room = new ProjectTaskRoomRuntime({
      taskGraph,
      projectForId: (id) =>
        projectIdFor(id) === PROJECT_ID
          ? { id, slug: PROJECT_SLUG }
          : undefined,
      history: (authority) => events.createProjectTaskRoomHistory(authority),
      working: events.createProjectTaskRoomWorkingState(),
      requestAuthority: {
        isCurrent: (request, principal) =>
          personFor(request)?.id === principal.operatorId,
        resolve: async (request) =>
          personFor(request)
            ? {
                kind: 'granted',
                operatorId: personFor(request)!.id,
                deviceId: 'test',
                policyRevision: 'test',
              }
            : { kind: 'revoked' },
      },
      readExecutionBinding: (sessionId) =>
        sessionId === 'agent-a'
          ? { projectId: task.projectId, taskId: task.id }
          : undefined,
    });
    const captures = new TaskBrowserCapture({
      localProjectIdFor: captureProjectIdFor,
      store: events.taskReviewStore(),
      taskGraph,
      blobs: () => blobs,
    });
    humanTaskClip = taskWalkthroughs
      ? new BrowserHumanTaskClip({
          runtime: room,
          captures,
          store: taskWalkthroughs,
          preview,
          localProjectIdFor: captureProjectIdFor,
          isCurrent: (request) => personFor(request) !== undefined,
        })
      : undefined;
    recordings =
      live && taskWalkthroughs
        ? new TaskBrowserRecording({
            captures,
            registry,
            surfaces,
            surfaceIdFor: (id) => live.surfaceIdFor(id),
            resolver: {
              resolveFfmpeg: async () => {
                await options.beforeResolveFfmpeg?.();
                return mediaReady || options.encoderPath
                  ? {
                      status: 'ready',
                      origin: 'host',
                      paths: {
                        ffmpeg: options.encoderPath ?? ffmpeg!,
                        ffprobe: ffprobe ?? join(home, 'unused-ffprobe'),
                      },
                    }
                  : { status: 'unsupported-platform', platform: 'test' };
              },
            },
            preview,
            store: taskWalkthroughs,
          })
        : undefined;
    app = new Hono();
    app.route(
      '/api/browser-agent',
      createBrowserAgentRoutes({
        isInternalRequest: (request) =>
          request.headers.get('x-internal') === '1',
        resolveCaller: (request) =>
          resolveStationControlCallerFromToken(
            request.headers.get(STATION_CONTROL_CALLER_TOKEN_HEADER),
            callerRecord,
          ),
        authorizePrincipal: createBrowserPrincipalAuthorizer({
          isOperatorPrincipal: (id) => id === OPERATOR,
        }),
        automation,
        settings,
        browserReady: () => true,
        projectSlug: () => PROJECT_SLUG,
        surfaceIdFor: () => undefined,
        taskCapture: {
          logger,
          localProjectIdFor: captureProjectIdFor,
          runtime: room,
          captures,
          registry,
          ...(recordings ? { recordings } : {}),
        },
      }),
    );
    app.route(
      '/api/tasks',
      createTaskReviewCaptureRoutes({
        localProjectIdFor: captureProjectIdFor,
        logger,
        runtime: room,
        captures,
        registry,
        ...(taskWalkthroughs
          ? { walkthroughs: { store: taskWalkthroughs, preview } }
          : {}),
        authorizeProject,
        isStationInternalRequest: (request) =>
          request.headers.get('x-internal') === '1',
        isAgentRequest: (request) => request.headers.has('x-test-agent'),
        isRequestPrincipalCurrent: (request) =>
          personFor(request) !== undefined,
      }),
    );
    app.route(
      '/api/tasks',
      createTaskReviewRoutes({
        runtime: room,
        send: new TaskReviewSend({
          store: events.taskReviewStore(),
          readTask: taskGraph.readTaskView,
          readLead: async () => undefined,
          startedTurn: () => undefined,
          leadCanReply: () => false,
          readTurn: () => {
            throw new Error('nothing was sent');
          },
          conversationOf: (sessionId) => sessionId,
          inbox: undefined,
          logger,
        }),
        module: new TaskReviewModule({
          logger,
          store: events.taskReviewStore(),
          memory: events.taskMemoryStore(),
          outputs: {
            list: async () => [],
            read: async () => {
              throw new Error('not a kept output');
            },
            readContent: async () => {
              throw new Error('not a kept output');
            },
          },
          freezePlan: async () => true,
          readPlan: async () => ({ kind: 'unavailable' }),
          readAnswers: async () => [],
        }),
        logger: { warn() {} },
      }),
    );
  }
  compose();
  closers.push(async () => {
    await recordings?.dispose();
    await room.close();
    events.close();
    await live?.dispose();
    await surfaces.dispose();
    for (const timer of timers) clearTimeout(timer);
    await registry.shutdown();
  });
  const tool = async (
    token = bound,
    body: unknown = { browserSessionId: browser.browserSessionId },
  ) =>
    (
      await app.request('/api/browser-agent/capture-to-task', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal': '1',
          [STATION_CONTROL_CALLER_TOKEN_HEADER]: token,
        },
        body: JSON.stringify(body),
      })
    ).json();
  const person = (path: string, body?: unknown, token = 'person') =>
    app.request(`/api/tasks/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const record = async (token = bound, body: unknown = { durationMs: 400 }) =>
    (
      await app.request('/api/browser-agent/record-to-task', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal': '1',
          [STATION_CONTROL_CALLER_TOKEN_HEADER]: token,
        },
        body: JSON.stringify(body),
      })
    ).json();
  return {
    home,
    workspace,
    warnings,
    authorizeProject,
    request: (path: string, init: RequestInit) => app.request(path, init),
    seedCaptures: async (count: number) => {
      const blob = await blobs.put(PNG, 'image/png');
      for (let i = 0; i < count; i++) {
        const store = events.taskReviewStore();
        const result = store.createCapture({
          projectId: task.projectId,
          taskId: task.id,
          taskCreatedAt: task.createdAt,
          author: { kind: 'person', principalId: OPERATOR },
          beforeCommit: () => true,
          ...blob,
          sourceKind: 'browser',
          sourceSessionId: browser.browserSessionId,
          commit,
          mediaType: 'image/png',
          operationId: `seed-${store.listCaptures({ taskId: task.id, taskCreatedAt: task.createdAt }).length}`,
        });
        expect(result.success).toBe(true);
      }
    },
    commit,
    browser,
    prepareHumanTask: (token = 'person', session = 'agent-a') =>
      humanTaskClip!.prepare(
        new Request('http://station.test', {
          headers: { authorization: `Bearer ${token}` },
        }),
        session,
        browser,
      ),
    tool,
    record,
    recordSyntheticDevice: async (
      options: {
        current?: () => boolean;
        authorize?: () => Promise<boolean>;
        stopSignal?: AbortSignal;
        onStarted?: () => void;
        rotation?: 90;
        onFrameConsumed?: () => void;
        pngFallback?: boolean;
        pngWidth?: number;
        onAttach?: (
          codec: string | undefined,
          freshOnly: boolean | undefined,
        ) => void;
        pngBurst?: Buffer;
        durationMs?: number;
        holdStill?: boolean;
      } = {},
    ) => {
      const access = await room.sessionTaskReviewAccess('agent-a');
      if (access.kind !== 'granted' || !recordings || !live)
        throw new Error('Recording fixture unavailable');
      const surfaceId = live.surfaceIdFor(browser.browserSessionId);
      const entry = surfaceId ? surfaces.get(surfaceId) : undefined;
      if (!entry) throw new Error('Recording surface unavailable');
      const watching = options.holdStill
        ? entry.hub.attach({
            maxFps: 10,
            quality: 70,
            maxWidth: 1280,
            maxHeight: 1280,
          })
        : undefined;
      try {
        if (watching) {
          let frame: Awaited<ReturnType<typeof watching.next>>;
          do {
            frame = await watching.next();
          } while (frame && frame.kind !== 'frame');
          if (!frame) throw new Error('Still fixture closed');
        }
        const hub =
          options.rotation ||
          options.onFrameConsumed ||
          options.pngFallback ||
          options.onAttach ||
          options.pngBurst
            ? (Object.assign(Object.create(entry.hub), {
                attach: (...args: Parameters<typeof entry.hub.attach>) => {
                  options.onAttach?.(args[2]?.codec, args[2]?.freshOnly);
                  const viewer = entry.hub.attach(...args);
                  let burstFrame: Awaited<ReturnType<typeof viewer.next>>;
                  let burstCount = 0;
                  return {
                    ...viewer,
                    close: () => viewer.close(),
                    next: async (
                      ...nextArgs: Parameters<typeof viewer.next>
                    ) => {
                      const record =
                        burstFrame && burstCount < 8
                          ? burstFrame
                          : await viewer.next(...nextArgs);
                      if (
                        record?.kind === 'frame' &&
                        options.pngBurst &&
                        burstCount < 8
                      ) {
                        burstFrame = {
                          ...record,
                          header: { ...record.header, codec: 'png' },
                          body: options.pngBurst,
                        };
                        burstCount++;
                        options.onFrameConsumed?.();
                        return burstFrame;
                      }
                      if (record?.kind === 'frame') options.onFrameConsumed?.();
                      if (
                        record?.kind === 'frame' &&
                        options.pngFallback &&
                        record.header.seq % 2 === 0
                      )
                        return {
                          ...record,
                          header: {
                            ...record.header,
                            codec: 'png' as const,
                            width: options.pngWidth ?? record.header.width,
                          },
                          body: PNG_64,
                        };
                      return record?.kind === 'frame' && options.rotation
                        ? {
                            ...record,
                            header: {
                              ...record.header,
                              rotation: options.rotation,
                            },
                          }
                        : record;
                    },
                  };
                },
              }) as typeof entry.hub)
            : entry.hub;
        return await recordings.recordSource(
          access,
          {
            durationMs: options.durationMs ?? 500,
            stopSignal: options.stopSignal,
            onStarted: options.onStarted,
          },
          async () => ({
            entry: { ...entry, hub },
            current: options.current ?? (() => true),
            authorize: options.authorize ?? (async () => true),
            checkEachFrame: true,
            platform: 'ios',
            adapter: 'device-live-surface',
            device: {
              hostId: 'ssh-0123456789ab',
              deviceId: 'device-1',
              name: 'Test device',
              runtime: 'iOS',
              appId: null,
              appObservedAt: null,
            },
          }),
        );
      } finally {
        watching?.close();
      }
    },
    streamStarted,
    streams: () => streams,
    stopBrowser: () => live!.dispose(),
    stopRuntime: (configurationDrain: Promise<void> = Promise.resolve()) => {
      // The real shutdown sequence runs over the live recorder and surfaces;
      // unrelated runtime services are inert lifecycle doubles.
      const runtime = Object.create(StationRuntime.prototype) as StationRuntime;
      Object.assign(runtime, {
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        timers: [],
        nativeEngineAdoptionAbort: new AbortController(),
        enginePrerequisitePrimingAbort: new AbortController(),
        agentConfigurationPersistenceQueue: Promise.resolve(),
        agentConfigurationMutationQueue: configurationDrain,
        configurationSourceUnsubscribers: [],
        mcpConfigs: new Map(),
        activeAgents: new Map(),
        acpBridge: { shutdown: async () => {} },
        feedbackService: { stop: () => {} },
        voiceService: { stop: async () => {} },
        scopedTerminals: {},
        configLoader: {
          getProjectHomeDir: () => home,
          dispose: async () => {},
        },
        pluginOperationalEventSubscriptions: {
          close: async () => ({ kind: 'closed' }),
        },
        orchestrationEventStore: { close: () => ({ kind: 'closed' }) },
        taskRecordings: recordings,
        browserService: {
          shutdown: async () => {
            await live?.dispose();
            await registry.shutdown();
          },
        },
        liveSurfaceRegistry: surfaces,
      });
      return runtime.shutdown();
    },
    watch: () => {
      const id = live?.surfaceIdFor(browser.browserSessionId);
      const entry = id ? surfaces.get(id) : undefined;
      if (!entry) throw new Error('missing Browser surface');
      return {
        viewer: entry.hub.attach({
          maxFps: 10,
          quality: 70,
          maxWidth: 1280,
          maxHeight: 1280,
        }),
        count: () => entry.hub.viewerCount,
      };
    },
    projectWalkthroughs: new WalkthroughService({
      files: projectFiles,
      operations: new ActionOperationService(
        new FileActionOperationStore(home),
      ),
      resolver: {
        resolveFfmpeg: async () => ({
          status: 'unsupported-platform',
          platform: 'test',
        }),
      },
      transcriber: {
        transcribeFile: async () => ({
          status: 'unavailable',
          reason: 'unsupported-platform',
          platform: 'test',
        }),
      },
      diagnostic: () => {},
    }),
    bound,
    unbound,
    noTask,
    registry,
    person,
    shots: () => shots,
    captures: () =>
      events
        .taskReviewStore()
        .listCaptures({ taskId: task.id, taskCreatedAt: task.createdAt }),
    restart: async () => {
      await room.close();
      events.close();
      compose();
    },
  };
}

test('person recording binds a clean Task at start and publishes through the Task clip store', async () => {
  const h = await harness({ recording: true });
  const prepared = await h.prepareHumanTask();
  expect(prepared.kind).toBe('ready');
  if (prepared.kind !== 'ready') throw new Error('Expected Task pin');
  const request = new Request('http://station.test', {
    headers: { authorization: 'Bearer person' },
  });
  const result = await prepared.clip.publish({
    bytes: Buffer.from('webm'),
    durationMs: 500,
    width: 640,
    height: 480,
    request,
    signal: new AbortController().signal,
    browserCurrent: async () => true,
  });
  const response = await h.person(
    `task-a/review/walkthroughs/${result.walkthroughId}`,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    success: true,
    data: {
      walkthrough: {
        source: {
          commit: h.commit,
          recording: { mediaType: 'video/webm', byteLength: 4 },
        },
      },
    },
  });
  const video = await h.person(
    `task-a/review/walkthroughs/${result.walkthroughId}/video`,
  );
  expect(Buffer.from(await video.arrayBuffer()).toString()).toBe('webm');
});

test('a person Task clip follows Walkthroughs alone through preparation, publication and retry', async () => {
  const previews = new FeaturePreviewRegistry(
    temporary('station-capture-previews-'),
    createLogger({ name: 'task-clip-preview-test', level: 'error' }),
  );
  const { walkthroughsPreview } = bindLocalMediaPreviews(previews);
  await previews.setEnabled('walkthroughs', true);
  const h = await harness({ recording: true, walkthroughsPreview });
  const clips = join(
    h.home,
    'projects',
    PROJECT_SLUG,
    'walkthroughs',
    '.task-clips',
  );
  const pending = () =>
    existsSync(clips)
      ? readdirSync(clips, { recursive: true }).filter((name) =>
          String(name).includes('.pending-'),
        )
      : [];
  const publishInput = () => ({
    bytes: Buffer.from('webm'),
    durationMs: 500,
    width: 640,
    height: 480,
    request: new Request('http://station.test', {
      headers: { authorization: 'Bearer person' },
    }),
    signal: new AbortController().signal,
    browserCurrent: async () => true,
  });
  // Prepared with Walkthroughs on and Local speech (dictation) off.
  const prepared = await h.prepareHumanTask();
  if (prepared.kind !== 'ready') throw new Error('Expected Task pin');

  // Local speech cannot stand in for Walkthroughs before publication.
  await previews.setEnabled('local-speech', true);
  await previews.setEnabled('walkthroughs', false);
  expect((await h.prepareHumanTask()).kind).toBe('none');
  await expect(prepared.clip.publish(publishInput())).rejects.toThrow(
    'Task access changed.',
  );
  expect(pending()).toEqual([]);

  // Turned off during publication: the staged clip is removed unpublished.
  await previews.setEnabled('walkthroughs', true);
  const publish = TaskWalkthroughStore.prototype.publish;
  const spy = vi
    .spyOn(TaskWalkthroughStore.prototype, 'publish')
    .mockImplementationOnce(async function (
      this: TaskWalkthroughStore,
      ...args
    ) {
      await previews.setEnabled('walkthroughs', false);
      return publish.apply(this, args);
    });
  await expect(prepared.clip.publish(publishInput())).rejects.toThrow();
  expect(spy).toHaveBeenCalledOnce();
  expect(pending()).toEqual([]);

  // Back on, the same prepared clip publishes once, with nothing left staged.
  await previews.setEnabled('walkthroughs', true);
  const result = await prepared.clip.publish(publishInput());
  expect(pending()).toEqual([]);
  expect(
    await (await h.person('task-a/review/walkthroughs')).json(),
  ).toMatchObject({
    success: true,
    data: { items: [{ id: result.walkthroughId }] },
  });
});

test('person recording refuses dirty or unauthorized Task preparation and rechecks the pin', async () => {
  const h = await harness({ recording: true });
  expect((await h.prepareHumanTask('nobody')).kind).toBe('none');
  expect((await h.prepareHumanTask('person', 'agent-no-task')).kind).toBe(
    'none',
  );
  const prepared = await h.prepareHumanTask();
  expect(prepared.kind).toBe('ready');
  if (prepared.kind !== 'ready') throw new Error('Expected Task pin');
  writeFileSync(join(h.workspace, 'untracked.txt'), 'dirty');
  expect(await h.prepareHumanTask()).toMatchObject({
    kind: 'unavailable',
    reason: 'Commit or stash changes to add recordings to the Task.',
  });
  const request = new Request('http://station.test', {
    headers: { authorization: 'Bearer person' },
  });
  await expect(
    prepared.clip.publish({
      bytes: Buffer.from('webm'),
      durationMs: 500,
      width: 640,
      height: 480,
      request,
      signal: new AbortController().signal,
      browserCurrent: async () => true,
    }),
  ).rejects.toThrow();
  const list = await h.person('task-a/review/walkthroughs');
  expect(await list.json()).toMatchObject({
    success: true,
    data: { items: [] },
  });
});

test('person recording reports success when cleanup fails after publication', async () => {
  const h = await harness({ recording: true });
  const prepared = await h.prepareHumanTask();
  if (prepared.kind !== 'ready') throw new Error('Expected Task pin');
  const discard = vi
    .spyOn(TaskWalkthroughStore.prototype, 'discard')
    .mockRejectedValueOnce(new Error('cleanup failed'));
  const cleanupFailure = vi.fn();
  const result = await prepared.clip.publish({
    bytes: Buffer.from('webm'),
    durationMs: 500,
    width: 640,
    height: 480,
    request: new Request('http://station.test', {
      headers: { authorization: 'Bearer person' },
    }),
    signal: new AbortController().signal,
    browserCurrent: async () => true,
    onCleanupFailure: cleanupFailure,
  });
  expect(
    await (await h.person('task-a/review/walkthroughs')).json(),
  ).toMatchObject({
    success: true,
    data: { items: [{ id: result.walkthroughId }] },
  });
  expect(discard).toHaveBeenCalledOnce();
  expect(cleanupFailure).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'cleanup failed' }),
  );
});

test('person recording refuses a workspace change during Task publication', async () => {
  const h = await harness({ recording: true });
  const prepared = await h.prepareHumanTask();
  expect(prepared.kind).toBe('ready');
  if (prepared.kind !== 'ready') throw new Error('Expected Task pin');
  const publish = TaskWalkthroughStore.prototype.publish;
  vi.spyOn(TaskWalkthroughStore.prototype, 'publish').mockImplementation(
    function (this: TaskWalkthroughStore, ...args) {
      writeFileSync(join(h.workspace, 'late-untracked.txt'), 'dirty');
      return publish.apply(this, args);
    },
  );
  const request = new Request('http://station.test', {
    headers: { authorization: 'Bearer person' },
  });
  await expect(
    prepared.clip.publish({
      bytes: Buffer.from('webm'),
      durationMs: 500,
      width: 640,
      height: 480,
      request,
      signal: new AbortController().signal,
      browserCurrent: async () => true,
    }),
  ).rejects.toThrow();
  expect(
    await (await h.person('task-a/review/walkthroughs')).json(),
  ).toMatchObject({ success: true, data: { items: [] } });
});

test('person recording gives a refusal when the active Task is not authorized', async () => {
  const h = await harness({ recording: true });
  const service = new BrowserHumanTaskClip({
    runtime: {
      sessionTaskReviewAccess: async () => ({
        kind: 'granted',
        write: { taskId: 'task-a' },
      }),
      personTaskReviewAccess: async () => ({ kind: 'not-found' }),
    } as never,
    captures: { pin: vi.fn() } as never,
    store: {} as never,
    preview: {
      select: ({ enabled }: { enabled: () => boolean }) => enabled(),
    } as never,
    localProjectIdFor: () => h.browser.projectId,
    isCurrent: () => true,
  });
  expect(
    await service.prepare(
      new Request('http://station.test'),
      'agent-a',
      h.browser,
    ),
  ).toMatchObject({
    kind: 'unavailable',
    reason: "You don't have access to this Task.",
  });
});

test('recording requires a bound Task caller and rejects dirty or over-limit requests before starting the stream', async () => {
  const h = await harness({ recording: true });
  expect(await h.record(h.unbound)).toMatchObject({
    ok: false,
    code: 'caller-not-bound',
  });
  expect(
    (
      await h.request('/api/browser-agent/record-to-task', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [STATION_CONTROL_CALLER_TOKEN_HEADER]: h.bound,
        },
        body: JSON.stringify({ durationMs: 400 }),
      })
    ).status,
  ).toBe(404);
  expect(await h.record(h.noTask)).toMatchObject({
    ok: false,
    code: 'no_task_binding',
  });
  expect(
    await h.record(h.bound, { durationMs: 400, taskId: 'task-b' }),
  ).toMatchObject({ ok: false, code: 'invalid-request' });
  expect(
    await h.record(h.bound, { durationMs: BROWSER_RECORD_MAX_DURATION_MS + 1 }),
  ).toMatchObject({ ok: false, code: 'invalid-request' });
  expect(
    await h.record(h.bound, {
      durationMs: 400,
      maxBytes: BROWSER_RECORD_MAX_ENCODED_BYTES + 1,
    }),
  ).toMatchObject({ ok: false, code: 'invalid-request' });
  writeFileSync(join(h.workspace, 'untracked.txt'), 'untracked\n');
  expect(await h.record()).toMatchObject({
    ok: false,
    code: 'workspace-changed',
  });
  unlinkSync(join(h.workspace, 'untracked.txt'));
  writeFileSync(join(h.workspace, 'file.txt'), 'dirty\n');
  expect(await h.record()).toMatchObject({
    ok: false,
    code: 'workspace-changed',
  });
  expect(h.streams()).toBe(0);
  expect(
    existsSync(join(h.home, 'projects', PROJECT_SLUG, 'walkthroughs')),
  ).toBe(false);
});

test('recording and Task reads are refused while the Walkthrough preview is disabled', async () => {
  const h = await harness({ recording: true, recordingPreview: false });
  expect(await h.record()).toMatchObject({
    ok: false,
    code: 'feature_preview_disabled',
  });
  expect((await h.person('task-a/review/walkthroughs')).status).toBe(404);
  expect(h.streams()).toBe(0);
});

test.skipIf(process.platform === 'win32')(
  'agent Task recording follows Walkthroughs alone: dictation off records, Walkthroughs off mid-capture never encodes, off again refuses before streaming',
  async () => {
    const previewHome = temporary('station-capture-previews-');
    const previews = new FeaturePreviewRegistry(
      previewHome,
      createLogger({ name: 'task-recording-preview-test', level: 'error' }),
    );
    const { walkthroughsPreview } = bindLocalMediaPreviews(previews);
    const dir = temporary('station-fake-encoder-');
    const encoder = join(dir, 'ffmpeg');
    const marker = join(dir, 'encoded');
    writeFileSync(
      encoder,
      `#!/bin/sh\nprintf x >> '${marker}'\nprintf webm\n`,
      { mode: 0o700 },
    );
    const encodes = () =>
      existsSync(marker) ? readFileSync(marker, 'utf8').length : 0;
    let turnOffDuringCapture = false;
    let turnedOff: Promise<unknown> | undefined;
    const h = await harness({
      recording: true,
      encoderPath: encoder,
      walkthroughsPreview,
      duringFrame: () => {
        if (turnOffDuringCapture)
          turnedOff = previews.setEnabled('walkthroughs', false);
      },
    });
    const clips = join(
      h.home,
      'projects',
      PROJECT_SLUG,
      'walkthroughs',
      '.task-clips',
    );
    const staged = () =>
      existsSync(clips)
        ? readdirSync(clips, { recursive: true }).filter((name) =>
            String(name).includes('.pending-'),
          )
        : [];

    // Walkthroughs on, Local speech (dictation) off: the clip publishes.
    await previews.setEnabled('walkthroughs', true);
    expect(previews.list().find((p) => p.id === 'local-speech')?.enabled).toBe(
      false,
    );
    const recorded = await h.record(h.bound, { durationMs: 400 });
    expect(recorded, JSON.stringify(recorded)).toMatchObject({
      ok: true,
      commit: h.commit,
      walkthroughId: expect.any(String),
    });
    expect(encodes()).toBe(1);
    expect(h.streams()).toBe(1);

    // Local speech on cannot keep a recording alive once Walkthroughs is
    // turned off during capture: nothing is encoded or published.
    await previews.setEnabled('local-speech', true);
    turnOffDuringCapture = true;
    const interrupted = await h.record(h.bound, { durationMs: 400 });
    await turnedOff;
    expect(interrupted).toMatchObject({
      ok: false,
      code: 'feature_preview_disabled',
    });
    expect(encodes()).toBe(1);
    expect(h.streams()).toBe(2);
    expect(staged()).toEqual([]);

    // Off again with Local speech still on: refused before any stream.
    turnOffDuringCapture = false;
    expect(await h.record(h.bound, { durationMs: 400 })).toMatchObject({
      ok: false,
      code: 'feature_preview_disabled',
    });
    expect(h.streams()).toBe(2);
    expect(encodes()).toBe(1);
    const list = await (await h.person('task-a/review/walkthroughs')).json();
    expect(list).toMatchObject({ success: false });
    await previews.setEnabled('walkthroughs', true);
    const items = await (await h.person('task-a/review/walkthroughs')).json();
    expect(items).toMatchObject({
      success: true,
      data: {
        items: [{ id: (recorded as { walkthroughId: string }).walkthroughId }],
      },
    });
  },
);

test.skipIf(process.platform === 'win32')(
  'a Device Task recording stops at its next frame once Walkthroughs is turned off while Local speech stays on',
  async () => {
    const previews = new FeaturePreviewRegistry(
      temporary('station-capture-previews-'),
      createLogger({ name: 'device-recording-preview-test', level: 'error' }),
    );
    const { walkthroughsPreview } = bindLocalMediaPreviews(previews);
    await previews.setEnabled('walkthroughs', true);
    await previews.setEnabled('local-speech', true);
    const dir = temporary('station-fake-encoder-');
    const encoder = join(dir, 'ffmpeg');
    const marker = join(dir, 'encoded');
    writeFileSync(
      encoder,
      `#!/bin/sh\nprintf x >> '${marker}'\nprintf webm\n`,
      { mode: 0o700 },
    );
    let consumed = 0;
    const h = await harness({
      recording: true,
      encoderPath: encoder,
      walkthroughsPreview,
    });
    await expect(
      h.recordSyntheticDevice({
        durationMs: 2000,
        onFrameConsumed: () => {
          if (++consumed === 1) void previews.setEnabled('walkthroughs', false);
        },
      }),
    ).rejects.toMatchObject({ code: 'feature_preview_disabled' });
    expect(existsSync(marker)).toBe(false);
    const clips = join(
      h.home,
      'projects',
      PROJECT_SLUG,
      'walkthroughs',
      '.task-clips',
    );
    expect(
      readdirSync(clips, { recursive: true }).filter((name) =>
        String(name).includes('.pending-'),
      ),
    ).toEqual([]);
  },
);

test.skipIf(!mediaReady)(
  'real encoder stores a commit-pinned Walkthrough and isolates its list, document, and video by Task',
  async () => {
    const h = await harness({ recording: true });
    const pending = h.record(h.bound, {
      durationMs: 500,
      label: 'Browser clip',
    });
    await h.streamStarted;
    const watching = h.watch();
    const result = await pending;
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true,
      commit: h.commit,
      walkthroughId: expect.any(String),
      recording: { mediaType: 'video/webm', file: 'recording.webm' },
    });
    expect(h.streams()).toBe(1);
    expect(watching.viewer.closed).toBe(false);
    expect(watching.count()).toBe(1);
    watching.viewer.close();
    if (
      !result ||
      typeof result !== 'object' ||
      !('walkthroughId' in result) ||
      typeof result.walkthroughId !== 'string'
    )
      throw new Error('Recording did not return a Walkthrough id');
    const id = result.walkthroughId;
    const listA = await (await h.person('task-a/review/walkthroughs')).json();
    const listB = await (await h.person('task-b/review/walkthroughs')).json();
    expect(listA).toMatchObject({ success: true, data: { items: [{ id }] } });
    expect(listB).toEqual({ success: true, data: { items: [] } });
    const get = await h.person(`task-a/review/walkthroughs/${id}`);
    expect(get.status).toBe(200);
    const body = await get.json();
    if (
      !body ||
      typeof body !== 'object' ||
      !('data' in body) ||
      !body.data ||
      typeof body.data !== 'object' ||
      !('walkthrough' in body.data)
    )
      throw new Error('Task Walkthrough response has no document');
    const manifest = parseWalkthrough(body.data.walkthrough);
    expect(manifest).toMatchObject({
      schema: 'station.walkthrough/v1',
      id,
      title: 'Browser clip',
      source: { commit: h.commit },
      coverage: { frames: 'present', transcript: 'absent' },
    });
    expect(
      manifest.events.filter((event) => event.kind === 'frame').length,
    ).toBeGreaterThanOrEqual(2);
    const root = join(
      h.home,
      'projects',
      PROJECT_SLUG,
      'walkthroughs',
      '.task-clips',
    );
    const scopes = readdirSync(root).filter((name) =>
      /^[a-f0-9]{64}$/.test(name),
    );
    expect(scopes).toHaveLength(1);
    const stored = JSON.parse(
      readFileSync(join(root, scopes[0]!, id, 'manifest.json'), 'utf8'),
    );
    expect(parseWalkthrough(stored)).toEqual(manifest);
    expect(
      existsSync(join(h.home, 'projects', PROJECT_SLUG, 'walkthroughs', id)),
    ).toBe(false);
    expect((await h.projectWalkthroughs.list(PROJECT_SLUG)).items).toEqual([]);
    expect(await h.projectWalkthroughs.get(PROJECT_SLUG, id)).toBeNull();
    expect(
      await git(h.workspace, ['cat-file', '-t', manifest.source.commit!]),
    ).toBe('commit');
    const video = await h.person(`task-a/review/walkthroughs/${id}/video`);
    expect(video.status).toBe(200);
    expect(video.headers.get('content-type')).toBe('video/webm');
    const bytes = Buffer.from(await video.arrayBuffer());
    expect(bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    const probe = JSON.parse(
      await runBoundedToolCapture(
        ffprobe!,
        [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_name,width,height',
          '-of',
          'json',
          join(root, scopes[0]!, id, 'recording.webm'),
        ],
        { timeoutMs: 15_000 },
      ),
    );
    expect(probe.streams[0]).toMatchObject({
      codec_name: 'vp8',
      width: 64,
      height: 64,
    });
    const hashes = await runBoundedToolCapture(
      ffmpeg!,
      [
        '-nostdin',
        '-v',
        'error',
        '-i',
        join(root, scopes[0]!, id, 'recording.webm'),
        '-f',
        'framehash',
        '-hash',
        'sha256',
        '-',
      ],
      { timeoutMs: 15_000 },
    );
    const frameHashes = hashes
      .split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => line.split(',').at(-1)?.trim());
    expect(new Set(frameHashes).size).toBeGreaterThanOrEqual(2);
    expect(manifest.source.recording).toMatchObject({
      byteLength: bytes.length,
      digest: digest(bytes),
    });
    const frame = await h.person(
      `task-a/review/walkthroughs/${id}/frames/frame-0`,
    );
    expect(frame.status).toBe(200);
    expect(Buffer.from(await frame.arrayBuffer()).equals(FRAME_RED)).toBe(true);
    expect((await h.person(`task-b/review/walkthroughs/${id}`)).status).toBe(
      404,
    );
    expect(
      (await h.person(`task-b/review/walkthroughs/${id}/video`)).status,
    ).toBe(404);
    expect(
      (await h.person(`task-b/review/walkthroughs/${id}/frames/frame-0`))
        .status,
    ).toBe(404);
    expect((await h.person('task-a/review/walkthroughs?limit=51')).status).toBe(
      400,
    );
    expect(readdirSync(root).some((name) => name.startsWith('.pending-'))).toBe(
      false,
    );
  },
);

test.skipIf(!mediaReady)(
  'the shared recorder stores a synthetic Device source with host and unknown app identity',
  async () => {
    const h = await harness({ recording: true });
    const manifest = await h.recordSyntheticDevice();
    expect(manifest.source.device).toMatchObject({
      hostId: 'ssh-0123456789ab',
      deviceId: 'device-1',
      appId: null,
      appObservedAt: null,
    });
    const response = await h.person(
      `task-a/review/walkthroughs/${manifest.id}?deviceIdentity=1`,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    if (
      !body ||
      typeof body !== 'object' ||
      !('data' in body) ||
      !body.data ||
      typeof body.data !== 'object' ||
      !('walkthrough' in body.data)
    )
      throw new Error('Task Walkthrough response has no document');
    expect(parseWalkthrough(body.data.walkthrough).source.device).toEqual(
      manifest.source.device,
    );
    const legacy = await (
      await h.person(`task-a/review/walkthroughs/${manifest.id}`)
    ).json();
    if (
      !legacy ||
      typeof legacy !== 'object' ||
      !('data' in legacy) ||
      !legacy.data ||
      typeof legacy.data !== 'object' ||
      !('walkthrough' in legacy.data)
    )
      throw new Error('Task Walkthrough response has no document');
    expect(
      parseWalkthrough(legacy.data.walkthrough).source.device,
    ).toBeUndefined();
  },
);

test.skipIf(!mediaReady)(
  'Device recorder requests image frames and converts PNG fallback to JPEG',
  async () => {
    const h = await harness({ recording: true });
    let codec: string | undefined;
    let freshOnly: boolean | undefined;
    let count = 0;
    const clip = await h.recordSyntheticDevice({
      pngFallback: true,
      onAttach: (value, fresh) => {
        codec = value;
        freshOnly = fresh;
      },
      onFrameConsumed: () => {
        count++;
      },
    });
    expect(codec).toBe('image');
    expect(freshOnly).toBe(true);
    expect(count).toBeGreaterThanOrEqual(2);
    const frames = clip.events.filter((item) => item.kind === 'frame');
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(
      frames.every(
        (frame) => frame.kind === 'frame' && frame.file.endsWith('.jpg'),
      ),
    ).toBe(true);
    for (const frame of frames) {
      const response = await h.person(
        `task-a/review/walkthroughs/${clip.id}/frames/${frame.frameId}`,
      );
      expect(response.status).toBe(200);
      const converted = Buffer.from(await response.arrayBuffer());
      expect(converted.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      expect(jpegSize(converted)).toEqual({ width: 64, height: 64 });
    }
  },
);

test.skipIf(!mediaReady)(
  'PNG conversion refuses invalid declared dimensions',
  async () => {
    const h = await harness({ recording: true });
    await expect(
      h.recordSyntheticDevice({ pngFallback: true, pngWidth: 0 }),
    ).rejects.toMatchObject({
      code: 'recording-unavailable',
      message: 'Device image dimensions are invalid.',
    });
  },
);

test.skipIf(!mediaReady)(
  'records a still surface already watched without waiting for a new frame',
  async () => {
    const h = await harness({ recording: true, stillFrame: true });
    let liveFrames = 0;
    const clip = await h.recordSyntheticDevice({
      holdStill: true,
      onFrameConsumed: () => {
        liveFrames++;
      },
    });
    expect(liveFrames).toBe(0);
    expect(clip.source.recording?.mediaType).toBe('video/webm');
    expect(clip.events.filter((event) => event.kind === 'frame')).toHaveLength(
      1,
    );
  },
);

test.skipIf(!mediaReady)(
  'many PNG frames below the byte cap remain recordable after conversion',
  async () => {
    const h = await harness({ recording: true });
    const padded = Buffer.alloc(8 * 1024 * 1024 - 1);
    PNG_64.copy(padded);
    const stop = new AbortController();
    let count = 0;
    const clip = await h.recordSyntheticDevice({
      pngBurst: padded,
      durationMs: 5000,
      stopSignal: stop.signal,
      onFrameConsumed: () => {
        if (++count === 8) stop.abort();
      },
    });
    expect(clip.frameSelection?.candidates).toBe(8);
    expect(clip.source.recording?.mediaType).toBe('video/webm');
  },
);

test.skipIf(!mediaReady)(
  'Device recording refuses per-frame revocation and rotation',
  async () => {
    for (const mode of ['authorize', 'current', 'rotation'] as const) {
      let allowed = true;
      let consumed = 0;
      const h = await harness({
        recording: true,
        duringFrame: () => {
          allowed = false;
        },
      });
      const failure: unknown = await h
        .recordSyntheticDevice({
          current: () => mode !== 'current' || allowed,
          authorize: async () => mode !== 'authorize' || allowed,
          onFrameConsumed: () => {
            consumed += 1;
          },
          ...(mode === 'rotation' ? { rotation: 90 } : {}),
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect.soft(failure, mode).toMatchObject({
        code: 'recording-unavailable',
        message:
          mode === 'rotation'
            ? 'Rotated Device recording is unavailable.'
            : 'Recording authority changed during capture.',
      });
      expect.soft(consumed, `${mode} consumed frames`).toBe(1);
    }
  },
);

test.skipIf(!mediaReady)(
  'a stopped Device recording publishes its shortened duration',
  async () => {
    const h = await harness({ recording: true });
    const stop = new AbortController();
    const clip = await h.recordSyntheticDevice({
      stopSignal: stop.signal,
      onStarted: () => setTimeout(() => stop.abort(), 250),
    });
    expect(clip.source.durationMs).toBeGreaterThan(0);
    expect(clip.source.durationMs).toBeLessThan(500);
  },
);

test.skipIf(!mediaReady)(
  'Device recording cancels before start and when its surface closes',
  async () => {
    const before = await harness({ recording: true });
    const stopped = new AbortController();
    stopped.abort();
    await expect(
      before.recordSyntheticDevice({ stopSignal: stopped.signal }),
    ).rejects.toMatchObject({ code: 'cancelled' });
    const h = await harness({ recording: true });
    const pending = h.recordSyntheticDevice();
    const rejected = expect(pending).rejects.toMatchObject({
      code: 'cancelled',
    });
    await h.streamStarted;
    await h.stopBrowser();
    await rejected;
  },
);

test.skipIf(!mediaReady)(
  'real encoder aborts an over-byte recording and removes all temporary files',
  async () => {
    const h = await harness({ recording: true });
    const result = await h.record(h.bound, { durationMs: 500, maxBytes: 128 });
    expect(result).toMatchObject({
      ok: false,
      code: 'recording-too-large',
      message: 'Encoded recording exceeds the byte limit.',
    });
    const root = join(
      h.home,
      'projects',
      PROJECT_SLUG,
      'walkthroughs',
      '.task-clips',
    );
    expect(readdirSync(root)).toEqual([]);
    expect(await (await h.person('task-a/review/walkthroughs')).json()).toEqual(
      { success: true, data: { items: [] } },
    );
  },
);

test.skipIf(process.platform === 'win32')(
  'agent route preserves workspace-changed when the publication pin changes',
  async () => {
    const dir = temporary('station-fake-encoder-');
    const encoder = join(dir, 'ffmpeg');
    writeFileSync(encoder, '#!/bin/sh\nprintf webm\n', { mode: 0o700 });
    const h = await harness({ recording: true, encoderPath: encoder });
    const pin = TaskBrowserCapture.prototype.pin;
    let calls = 0;
    vi.spyOn(TaskBrowserCapture.prototype, 'pin').mockImplementation(
      async function (this: TaskBrowserCapture, access) {
        const result = await pin.call(this, access);
        calls++;
        return calls === 1
          ? result
          : { ...result, pin: { ...result.pin, commit: 'changed' } };
      },
    );
    expect(await h.record()).toMatchObject({
      ok: false,
      code: 'workspace-changed',
    });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(h.streams()).toBe(1);
  },
);

test.skipIf(process.platform === 'win32')(
  'agent route reports a coded refusal when the pinned commit cannot be verified',
  async () => {
    const dir = temporary('station-fake-encoder-');
    const encoder = join(dir, 'ffmpeg');
    writeFileSync(encoder, '#!/bin/sh\nprintf webm\n', { mode: 0o700 });
    const h = await harness({ recording: true, encoderPath: encoder });
    const pin = TaskBrowserCapture.prototype.pin;
    vi.spyOn(TaskBrowserCapture.prototype, 'pin').mockImplementation(
      async function (this: TaskBrowserCapture, access) {
        const result = await pin.call(this, access);
        return { ...result, pin: { ...result.pin, commit: '0'.repeat(40) } };
      },
    );
    expect(await h.record()).toMatchObject({
      ok: false,
      code: 'recording-unavailable',
      message: 'The Task commit could not be verified.',
    });
    expect(h.streams()).toBe(1);
  },
);

test.skipIf(!mediaReady)(
  'a workspace changed during recording is refused and the staged clip is removed',
  async () => {
    const h = await harness({
      recording: true,
      duringFrame: (workspace) =>
        writeFileSync(
          join(workspace, 'file.txt'),
          'changed during recording\n',
        ),
    });
    expect(await h.record()).toMatchObject({
      ok: false,
      code: 'workspace-changed',
    });
    const root = join(
      h.home,
      'projects',
      PROJECT_SLUG,
      'walkthroughs',
      '.task-clips',
    );
    expect(readdirSync(root)).toEqual([]);
  },
);

test('recording refuses storage inside a registered Project workspace before streaming', async () => {
  const h = await harness({
    recording: true,
    storageInRepository: true,
    // Storage admission must refuse before any stream or encoder is opened.
    encoderPath: join(temporary('station-unused-encoder-'), 'ffmpeg'),
  });
  const result = await h.record();
  expect(result).toMatchObject({
    ok: false,
    code: 'capture-unavailable',
    message: 'Task Walkthrough storage is inside a Project workspace.',
  });
  expect(h.streams()).toBe(0);
  expect(
    existsSync(join(h.home, 'projects', PROJECT_SLUG, 'walkthroughs')),
  ).toBe(false);
});

test('bound Claude caller captures a slug-scoped Task from its canonical Project browser with commit and digest', async () => {
  const h = await harness();
  const result = await h.tool(h.bound, { label: 'After fix' });
  const captureId = h.captures()[0]?.captureId;
  expect(captureId).toEqual(expect.any(String));
  expect(result, JSON.stringify(result)).toMatchObject({
    ok: true,
    captureId,
    commit: h.commit,
    digest: digest(PNG),
    screenshot: { mimeType: 'image/png', data: PNG.toString('base64') },
  });
  expect(h.captures()).toEqual([
    expect.objectContaining({
      captureId,
      projectId: PROJECT_SLUG,
      commit: h.commit,
      digest: digest(PNG),
      author: { kind: 'session', sessionId: 'agent-a' },
      pageUrl: 'https://example.test/page',
      label: 'After fix',
    }),
  ]);
  expect(await (await h.person('task-a/review')).json()).toMatchObject({
    data: {
      items: expect.arrayContaining([
        expect.objectContaining({
          kind: 'capture',
          capture: expect.objectContaining({ captureId }),
        }),
      ]),
    },
  });
});
test('person capture refuses an unregistered Task Project before browser authorization or storage', async () => {
  const h = await harness({ unregisteredTaskProject: true });
  for (const [path, body] of [
    ['task-a/review/capture-sessions', undefined],
    [
      'task-a/review/captures',
      {
        sourceKind: 'browser',
        sourceSessionId: h.browser.browserSessionId,
      },
    ],
  ] as const) {
    const response = await h.person(path, body);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      success: false,
      code: 'not-found',
      error: 'Task Project not found.',
    });
  }
  expect(h.authorizeProject).not.toHaveBeenCalled();
  expect(h.shots()).toBe(0);
  expect(h.captures()).toEqual([]);
  expect(existsSync(join(h.home, 'task-captures'))).toBe(false);
});

test('agent capture refuses an unregistered Task Project as no_task_binding', async () => {
  const h = await harness({ unregisteredTaskProject: true });
  expect(await h.tool()).toEqual({
    ok: false,
    code: 'no_task_binding',
    message: 'This Session has no current Task binding.',
  });
  expect(h.shots()).toBe(0);
  expect(h.captures()).toEqual([]);
  expect(existsSync(join(h.home, 'task-captures'))).toBe(false);
});

test('dirty workspace gets workspace-changed and writes no capture or blob', async () => {
  const h = await harness();
  writeFileSync(join(h.workspace, 'file.txt'), 'dirty\n');
  expect(await h.tool()).toMatchObject({
    ok: false,
    code: 'workspace-changed',
  });
  expect(h.captures()).toEqual([]);
  expect(h.shots()).toBe(0);
  expect(existsSync(join(h.home, 'task-captures'))).toBe(false);
});
test('a workspace containing an unobserved submodule is refused', async () => {
  const h = await harness();
  await git(h.workspace, [
    'update-index',
    '--add',
    '--cacheinfo',
    `160000,${h.commit},child`,
  ]);
  await git(h.workspace, ['commit', '-m', 'gitlink']);
  expect(await h.tool()).toMatchObject({
    ok: false,
    code: 'workspace-unobservable',
  });
  expect(h.captures()).toEqual([]);
  expect(h.shots()).toBe(0);
});
test.each([
  ['unbound', 'caller-not-bound'],
  ['noTask', 'no_task_binding'],
] as const)('%s caller is refused before capture', async (who, code) => {
  const h = await harness();
  expect(await h.tool(h[who])).toMatchObject({ ok: false, code });
  expect(h.captures()).toEqual([]);
  expect(h.shots()).toBe(0);
});
test('over the screenshot byte limit is refused without storage', async () => {
  const h = await harness({ oversized: true });
  expect(await h.tool()).toMatchObject({
    ok: false,
    code: 'screenshot-too-large',
  });
  expect(h.captures()).toEqual([]);
  expect(h.shots()).toBe(2);
  expect(existsSync(join(h.home, 'task-captures'))).toBe(false);
});
test('a workspace edited while CDP captures is refused before storage', async () => {
  const h = await harness({
    duringShot: (workspace) =>
      writeFileSync(join(workspace, 'file.txt'), 'changed during screenshot'),
  });
  expect(await h.tool()).toMatchObject({
    ok: false,
    code: 'workspace-changed',
  });
  expect(h.captures()).toEqual([]);
  expect(existsSync(join(h.home, 'task-captures'))).toBe(false);
});
test('person picker resolves the Task slug to its canonical Project browser sessions', async () => {
  const h = await harness();
  await h.registry.createSession({
    projectId: OTHER_PROJECT_ID,
    projectSlug: 'other-project',
    actor: { kind: 'operator' },
    url: 'https://example.test/other',
  });
  const response = await h.person('task-a/review/capture-sessions');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    success: true,
    data: {
      sessions: [
        {
          browserSessionId: h.browser.browserSessionId,
          url: 'https://example.test/page',
          viewport: h.browser.viewport,
        },
      ],
    },
  });
});

test('person captures a slug-scoped Task from its canonical Project browser and reads Task-scoped content after restart', async () => {
  const h = await harness();
  const request = {
    sourceKind: 'browser',
    sourceSessionId: h.browser.browserSessionId,
    operationId: 'person-capture',
  };
  const response = await h.person('task-a/review/captures', request);
  expect(response.status).toBe(201);
  const capture = h.captures()[0]!;
  expect(await response.json()).toMatchObject({ data: { capture } });
  expect(capture).toMatchObject({
    projectId: PROJECT_SLUG,
    author: { kind: 'person', principalId: OPERATOR },
    commit: h.commit,
    digest: digest(PNG),
  });
  expect(
    await (await h.person('task-a/review/captures', request)).json(),
  ).toMatchObject({ data: { capture: { captureId: capture.captureId } } });
  expect(h.shots()).toBe(1);
  const contentPath = `review/captures/${capture.captureId}/content`;
  expect((await h.person(`task-b/${contentPath}`)).status).toBe(404);
  await h.restart();
  const content = await h.person(`task-a/${contentPath}`);
  expect(content.status).toBe(200);
  expect(content.headers.get('content-type')).toBe('image/png');
  expect(content.headers.get('x-content-type-options')).toBe('nosniff');
  const bytes = Buffer.from(await content.arrayBuffer());
  expect(bytes).toEqual(PNG);
  expect(digest(bytes)).toBe(capture.digest);
  const ref = {
    kind: 'capture',
    id: capture.captureId,
    revision: capture.commit,
    digest: capture.digest,
  };
  const valid = await h.person('task-a/review/threads', {
    artifact: ref,
    anchor: { kind: 'region', x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    body: 'Fix this region',
    operationId: 'region',
  });
  expect(valid.status).toBe(200);
  const invalid = await h.person('task-a/review/threads', {
    artifact: ref,
    anchor: { kind: 'region', x: 0.9, y: 0, w: 0.3, h: 1 },
    body: 'Outside image',
    operationId: 'invalid-region',
  });
  expect(invalid.status).toBe(400);
});

test.each(['missing', 'tampered', 'directory'] as const)(
  '%s capture bytes return 503 and log a sanitized storage warning',
  async (failure) => {
    const h = await harness();
    expect(await h.tool()).toMatchObject({ ok: true });
    const capture = h.captures()[0]!;
    const path = join(
      h.home,
      'task-captures',
      'sha256',
      capture.digest.slice(7),
    );
    if (failure === 'tampered') {
      const tampered = Buffer.from(PNG);
      tampered[tampered.length - 1] ^= 1;
      writeFileSync(path, tampered);
    } else {
      unlinkSync(path);
      if (failure === 'directory') mkdirSync(path);
    }
    const response = await h.person(
      `task-a/review/captures/${capture.captureId}/content`,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      code: failure === 'tampered' ? 'capture-corrupt' : 'capture-unavailable',
      error: 'Capture storage is unavailable or its bytes failed verification.',
    });
    expect(h.warnings).toEqual([
      {
        message: 'task review capture request failed',
        meta: { taskId: 'task-a', errorName: 'TaskCaptureBlobStoreError' },
      },
    ]);
  },
);

test.each(['directory', 'repository', 'metadata'] as const)(
  '%s agent capture failure returns a sanitized refusal and logs its cause',
  async (failure) => {
    const h = await harness({ storageInRepository: failure === 'repository' });
    if (failure === 'directory') {
      writeFileSync(join(h.home, 'task-captures'), 'private storage details');
    } else if (failure === 'metadata') {
      vi.spyOn(h.registry, 'getSession').mockImplementationOnce(() => {
        throw new TypeError('private browser details');
      });
    }
    expect(await h.tool()).toEqual({
      ok: false,
      code: 'capture-unavailable',
      message:
        failure === 'metadata'
          ? 'The browser capture is unavailable.'
          : 'Capture storage is unavailable or its bytes failed verification.',
    });
    expect(h.warnings).toEqual([
      {
        message: 'task review agent capture failed',
        meta: {
          taskId: 'task-a',
          errorName:
            failure === 'metadata' ? 'TypeError' : 'TaskCaptureBlobStoreError',
        },
      },
    ]);
    expect(h.captures()).toEqual([]);
    expect(h.shots()).toBe(0);
  },
);

test('a committed capture returns success and logs a later lock release failure', async () => {
  const h = await harness();
  const acquire = lifecycle.acquireFileMutationLockAsync;
  vi.spyOn(lifecycle, 'acquireFileMutationLockAsync').mockImplementation(
    async (...args) => {
      const release = await acquire(...args);
      if (!args[0].endsWith('task-captures.mutation')) return release;
      return async () => {
        await release();
        throw new TypeError('private release failure details');
      };
    },
  );
  const response = await h.person('task-a/review/captures', {
    sourceKind: 'browser',
    sourceSessionId: h.browser.browserSessionId,
  });
  expect(response.status).toBe(201);
  const capture = h.captures()[0]!;
  expect(await response.json()).toMatchObject({ data: { capture } });
  expect(h.captures()).toHaveLength(1);
  expect(h.shots()).toBe(1);
  const content = await h.person(
    `task-a/review/captures/${capture.captureId}/content`,
  );
  expect(content.status).toBe(200);
  expect(Buffer.from(await content.arrayBuffer())).toEqual(PNG);
  expect(h.warnings).toEqual([
    {
      message: 'task capture blob lock release failed',
      meta: { errorName: 'TypeError' },
    },
  ]);
});

test('capture selectors cannot cross Project, agent profile or chat boundaries', async () => {
  const h = await harness();
  const otherProject = await h.registry.createSession({
    projectId: OTHER_PROJECT_ID,
    projectSlug: 'other-project',
    actor: { kind: 'operator' },
    url: 'https://example.test',
  });
  const otherProfile = await h.registry.createSession({
    projectId: PROJECT_ID,
    projectSlug: PROJECT_SLUG,
    actor: { kind: 'project-admin', principalId: 'other-person' },
    url: 'https://example.test',
  });
  const otherChat = await h.registry.createSession({
    projectId: PROJECT_ID,
    projectSlug: PROJECT_SLUG,
    actor: { kind: 'operator' },
    threadId: 'agent-b',
    url: 'https://example.test',
  });
  for (const session of [otherProject, otherProfile, otherChat])
    expect(
      await h.tool(h.bound, { browserSessionId: session.browserSessionId }),
    ).toMatchObject({ ok: false, code: 'not-found' });
  const response = await h.person('task-a/review/captures', {
    sourceKind: 'browser',
    sourceSessionId: otherProject.browserSessionId,
  });
  expect(response.status).toBe(404);
  expect(h.captures()).toEqual([]);
  expect(h.shots()).toBe(0);
});

test('capture expands a stored tilde workspace path before pinning', async () => {
  const h = await harness({ tildeWorkspace: true });
  expect(await h.tool()).toMatchObject({
    ok: true,
    commit: h.commit,
    digest: digest(PNG),
  });
  expect(h.captures()).toHaveLength(1);
});

test('a clean commit made during the screenshot is refused by the re-pin comparison', async () => {
  const h = await harness({
    duringShot: async (workspace) => {
      await git(workspace, [
        'commit',
        '--allow-empty',
        '-m',
        'commit during screenshot',
      ]);
    },
  });
  expect(await h.tool()).toMatchObject({
    ok: false,
    code: 'workspace-changed',
  });
  expect(h.shots()).toBe(1);
  expect(h.captures()).toEqual([]);
  expect(existsSync(join(h.home, 'task-captures'))).toBe(false);
});

test('a second Project admin cannot capture another admin profile but can capture their own', async () => {
  const h = await harness();
  const adminA = await h.registry.createSession({
    projectId: PROJECT_ID,
    projectSlug: PROJECT_SLUG,
    actor: people['admin-a']!.actor,
    url: 'https://example.test/admin-a',
  });
  const adminB = await h.registry.createSession({
    projectId: PROJECT_ID,
    projectSlug: PROJECT_SLUG,
    actor: people['admin-b']!.actor,
    url: 'https://example.test/admin-b',
  });
  const body = {
    sourceKind: 'browser',
    sourceSessionId: adminA.browserSessionId,
    operationId: 'admin-capture',
  };
  const refused = await h.person('task-a/review/captures', body, 'admin-b');
  expect(refused.status).toBe(404);
  expect(await refused.json()).toMatchObject({
    success: false,
    code: 'not-found',
  });
  expect(h.shots()).toBe(0);
  expect(h.captures()).toEqual([]);
  const allowed = await h.person(
    'task-a/review/captures',
    { ...body, sourceSessionId: adminB.browserSessionId },
    'admin-b',
  );
  expect(allowed.status).toBe(201);
  expect(await allowed.json()).toMatchObject({
    data: { capture: { author: { kind: 'person', principalId: 'admin-b' } } },
  });
  expect(h.shots()).toBe(1);
});

test('the agent recorded Project must match its granted Task binding Project', async () => {
  const h = await harness({ callerProjectId: OTHER_PROJECT_ID });
  expect(await h.tool()).toMatchObject({ ok: false, code: 'no_task_binding' });
  expect(h.shots()).toBe(0);
  expect(h.captures()).toEqual([]);
});

test('200 captures refuse the next capture before any screenshot or new file', async () => {
  const h = await harness();
  await h.seedCaptures(200);
  const root = join(h.home, 'task-captures', 'sha256');
  const before = readdirSync(root);
  expect(await h.tool()).toMatchObject({ ok: false, code: 'capture-limit' });
  expect(h.shots()).toBe(0);
  expect(h.captures()).toHaveLength(200);
  expect(readdirSync(root)).toEqual(before);
});

test('a full home refuses a screenshot before acquiring new image bytes', async () => {
  const h = await harness({ maxHomeBytes: 8192 });
  await h.seedCaptures(1);
  const root = join(h.home, 'task-captures', 'sha256');
  const before = readdirSync(root);
  expect(await h.tool()).toMatchObject({
    ok: false,
    code: 'capture-home-limit',
  });
  expect(h.shots()).toBe(0);
  expect(h.captures()).toHaveLength(1);
  expect(readdirSync(root)).toEqual(before);
});

test.each([false, true])(
  'a raced metadata refusal rolls back new bytes and preserves shared digests (shared=%s)',
  async (shared) => {
    const changed = Buffer.from(PNG);
    changed[changed.length - 1] ^= 1;
    const options: Parameters<typeof harness>[0] = {
      screenshotBytes: shared ? PNG : changed,
    };
    const h = await harness(options);
    await h.seedCaptures(199);
    options.duringShot = () => h.seedCaptures(1);
    const root = join(h.home, 'task-captures', 'sha256');
    const before = readdirSync(root);
    expect(await h.tool()).toMatchObject({ ok: false, code: 'capture-limit' });
    expect(h.shots()).toBe(1);
    expect(h.captures()).toHaveLength(200);
    expect(readdirSync(root)).toEqual(before);
    const capture = h.captures()[0]!;
    const content = await h.person(
      `task-a/review/captures/${capture.captureId}/content`,
    );
    expect(content.status).toBe(200);
    expect(Buffer.from(await content.arrayBuffer())).toEqual(PNG);
  },
);

test('non-http browser page URLs are omitted from persisted capture metadata', async () => {
  const h = await harness();
  h.registry.observeCommittedUrl(
    h.browser.browserSessionId,
    h.browser.generation,
    'about:blank',
  );
  expect(await h.tool()).toMatchObject({ ok: true });
  expect(h.captures()).toHaveLength(1);
  expect(h.captures()[0]!.pageUrl).toBeUndefined();
});

test('capture middleware refuses internal capture requests without intercepting review routes registered later', async () => {
  const h = await harness();
  const headers = { authorization: 'Bearer person', 'x-internal': '1' };
  expect(
    (await h.request('/api/tasks/task-a/review', { headers })).status,
  ).toBe(200);
  expect(
    (await h.request('/api/tasks/task-a/review/capture-sessions', { headers }))
      .status,
  ).toBe(404);
  expect(
    (
      await h.request('/api/tasks/task-a/review/captures', {
        method: 'POST',
        headers,
      })
    ).status,
  ).toBe(404);
});

test('a request that may be an agent’s neither lists live Browsers nor takes a picture of one here, and still reads the saved ones', async () => {
  const h = await harness();
  const headers = {
    authorization: 'Bearer person',
    'content-type': 'application/json',
    'x-test-agent': '1',
  };
  const ask = (path: string, init: RequestInit = {}) =>
    h.request(`/api/tasks/task-a/review/${path}`, { headers, ...init });
  const body = JSON.stringify({
    sourceKind: 'browser',
    sourceSessionId: h.browser.browserSessionId,
  });
  const list = await ask('capture-sessions');
  expect(list.status).toBe(404);
  expect(await list.text()).not.toContain(h.browser.browserSessionId);
  expect((await ask('captures', { method: 'POST', body })).status).toBe(404);
  expect(h.shots()).toBe(0);
  // The same two, from a person.
  expect((await h.person('task-a/review/capture-sessions')).status).toBe(200);
  const taken = await h.person('task-a/review/captures', JSON.parse(body));
  expect(taken.status).toBe(201);
  // What the Task already keeps stays readable.
  const { captureId } = (
    (await taken.json()) as { data: { capture: { captureId: string } } }
  ).data.capture;
  expect((await ask(`captures/${captureId}/content`)).status).toBe(200);
});

test.skipIf(process.platform === 'win32').each(['taken back', 'given away'])(
  'a recording of a Browser that is %s meanwhile is thrown away, not saved to the Task',
  async (how) => {
    const dir = temporary('station-fake-encoder-');
    const encoder = join(dir, 'ffmpeg');
    writeFileSync(encoder, '#!/bin/sh\nprintf webm\n', { mode: 0o700 });
    let change = false;
    const h = await harness({
      recording: true,
      encoderPath: encoder,
      duringFrame: () => {
        if (change)
          h.registry.setSessionChat(
            h.browser.browserSessionId,
            how === 'taken back' ? null : 'agent-b',
            { kind: 'operator' },
          );
      },
    });
    const saved = async () =>
      (
        (await (await h.person('task-a/review/walkthroughs')).json()) as {
          data: { items: unknown[] };
        }
      ).data.items.length;
    const before = await h.record(h.bound, { durationMs: 400 });
    expect(before, JSON.stringify(before)).toMatchObject({ ok: true });
    expect(await saved()).toBe(1);

    change = true;
    expect(await h.record(h.bound, { durationMs: 400 })).toMatchObject({
      ok: false,
    });
    expect(h.streams()).toBe(2);
    expect(h.registry.getSession(h.browser.browserSessionId)?.threadId).toBe(
      how === 'taken back' ? undefined : 'agent-b',
    );
    expect(await saved()).toBe(1);
  },
);

test('unexpected capture failures log only their error name and Task identity', async () => {
  const h = await harness();
  vi.spyOn(h.registry, 'getSession').mockImplementationOnce(() => {
    throw new TypeError('private details');
  });
  const response = await h.person('task-a/review/captures', {
    sourceKind: 'browser',
    sourceSessionId: h.browser.browserSessionId,
  });
  expect(response.status).toBe(503);
  expect(h.warnings).toEqual([
    {
      message: 'task review capture request failed',
      meta: { taskId: 'task-a', errorName: 'TypeError' },
    },
  ]);
});

function probeProcesses(home: string) {
  return execFileSync('/bin/ps', ['-axo', 'pid,ppid,command'], {
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
    .split('\n')
    .filter((line) => line.includes(home) && line.includes('ffmpeg'));
}

function probeRoot(home: string) {
  return join(home, 'projects', PROJECT_SLUG, 'walkthroughs', '.task-clips');
}

async function probeRequest(
  h: Awaited<ReturnType<typeof harness>>,
  signal: AbortSignal,
  durationMs: number,
) {
  return (
    await h.request('/api/browser-agent/record-to-task', {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-internal': '1',
        [STATION_CONTROL_CALLER_TOKEN_HEADER]: h.bound,
      },
      body: JSON.stringify({ durationMs }),
    })
  ).json();
}

async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('recording cleanup timed out')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function expectNoClip(h: Awaited<ReturnType<typeof harness>>) {
  expect(
    readdirSync(probeRoot(h.home)).filter((name) =>
      name.startsWith('.pending-'),
    ),
  ).toEqual([]);
  expect(await (await h.person('task-a/review/walkthroughs')).json()).toEqual({
    success: true,
    data: { items: [] },
  });
}

test.skipIf(!mediaReady)(
  'request abort during capture releases the recorder and publishes no clip',
  async () => {
    const h = await harness({ recording: true });
    const controller = new AbortController();
    const pending = probeRequest(h, controller.signal, 700);
    await h.streamStarted;
    const watcher = h.watch();
    await vi.waitFor(() => {
      const stage = readdirSync(probeRoot(h.home)).find((name) =>
        name.startsWith('.pending-'),
      );
      expect(stage).toBeDefined();
      expect(readdirSync(join(probeRoot(h.home), stage!))).toContain(
        'frame-0000.jpg',
      );
    });
    controller.abort();
    const result = await within(pending, 2500);
    const viewersAfterAbort = watcher.count() - 1;
    watcher.viewer.close();
    const list = await (await h.person('task-a/review/walkthroughs')).json();
    expect(result).toMatchObject({ ok: false, code: 'cancelled' });
    expect(viewersAfterAbort).toBe(0);
    expect(list).toEqual({ success: true, data: { items: [] } });
    await expectNoClip(h);
  },
);

test
  .skipIf(!mediaReady || process.platform === 'win32')
  .each(['request', 'browser', 'runtime'] as const)(
  '%s disposal during encoding joins real ffmpeg and removes staging',
  async (cause) => {
    const dir = temporary('station-recording-encoder-');
    const pidPath = join(dir, 'pid');
    const wrapper = join(dir, 'ffmpeg');
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    writeFileSync(
      wrapper,
      `#!/bin/sh\nprintf '%s' "$$" > ${quote(pidPath)}\nexec ${quote(ffmpeg!)} -readrate 0.5 "$@"\n`,
      { mode: 0o700 },
    );
    const h = await harness({
      recording: true,
      continuousFrames: true,
      encoderPath: wrapper,
    });
    const controller = new AbortController();
    const pending = probeRequest(h, controller.signal, 4000);
    await h.streamStarted;
    const watcher = h.watch();
    await vi.waitFor(
      () => {
        expect(existsSync(pidPath)).toBe(true);
        expect(probeProcesses(h.home)).toHaveLength(1);
      },
      { timeout: 8000, interval: 40 },
    );
    const pid = Number(readFileSync(pidPath, 'utf8'));
    let stopped: Promise<void> = Promise.resolve();
    if (cause === 'request') controller.abort();
    else if (cause === 'browser') stopped = h.stopBrowser();
    else stopped = h.stopRuntime();
    const [, result] = await within(
      Promise.all([stopped, pending]),
      1800,
    ).catch((error: unknown) => {
      if (
        !(error instanceof Error) ||
        error.message !== 'recording cleanup timed out'
      )
        throw error;
      const running = probeProcesses(h.home);
      const staging = readdirSync(probeRoot(h.home)).filter((name) =>
        name.startsWith('.pending-'),
      );
      throw new Error(
        `recording cleanup timed out: ffmpeg=${JSON.stringify(running)}, staging=${JSON.stringify(staging)}`,
        { cause: error },
      );
    });
    expect(result).toMatchObject({ ok: false, code: 'cancelled' });
    if (cause === 'request') expect(watcher.count()).toBe(1);
    else expect(watcher.viewer.closed).toBe(true);
    watcher.viewer.close();
    expect(() => process.kill(pid, 0)).toThrow();
    expect(probeProcesses(h.home)).toEqual([]);
    await expectNoClip(h);
  },
  15000,
);

test.skipIf(!mediaReady)(
  'runtime disposal owns recordings even before a Browser surface is selected',
  async () => {
    let entered!: () => void;
    let release!: () => void;
    const resolving = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = await harness({
      recording: true,
      beforeResolveFfmpeg: async () => {
        entered();
        await gate;
      },
    });
    const pending = h.record(h.bound, { durationMs: 700 });
    await resolving;
    let disposing!: () => void;
    const disposeStarted = new Promise<void>((resolve) => {
      disposing = resolve;
    });
    const dispose = TaskBrowserRecording.prototype.dispose;
    vi.spyOn(TaskBrowserRecording.prototype, 'dispose').mockImplementation(
      function (this: TaskBrowserRecording) {
        disposing();
        return dispose.call(this);
      },
    );
    const stopped = h.stopRuntime();
    await within(disposeStarted, 2500);
    release();
    const [, result] = await within(Promise.all([stopped, pending]), 2500);
    expect(result).toMatchObject({ ok: false, code: 'cancelled' });
    expect(existsSync(probeRoot(h.home))).toBe(false);
  },
);

test.skipIf(!mediaReady)(
  'runtime shutdown cancels capture before waiting for configuration work',
  async () => {
    let release!: () => void;
    const configurationDrain = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = await harness({ recording: true });
    const controller = new AbortController();
    const pending = probeRequest(h, controller.signal, 700);
    await h.streamStarted;
    const watcher = h.watch();
    const stopped = h.stopRuntime(configurationDrain);
    try {
      expect(await within(pending, 2500)).toMatchObject({
        ok: false,
        code: 'cancelled',
      });
      expect(watcher.count()).toBe(1);
      await expectNoClip(h);
    } finally {
      watcher.viewer.close();
      release();
      await stopped;
    }
  },
);

test.skipIf(!mediaReady)(
  'request abort during the final publication check leaves no clip',
  async () => {
    let entered!: () => void;
    let release!: () => void;
    const checking = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const publish = TaskWalkthroughStore.prototype.publish;
    vi.spyOn(TaskWalkthroughStore.prototype, 'publish').mockImplementation(
      async function (
        this: TaskWalkthroughStore,
        access,
        stage,
        manifest,
        authorize,
        signal,
      ) {
        return publish.call(
          this,
          access,
          stage,
          manifest,
          async () => {
            entered();
            await gate;
            return authorize();
          },
          signal,
        );
      },
    );
    const h = await harness({ recording: true });
    const controller = new AbortController();
    const pending = probeRequest(h, controller.signal, 500);
    await checking;
    controller.abort();
    release();
    expect(await within(pending, 2500)).toMatchObject({
      ok: false,
      code: 'cancelled',
    });
    await expectNoClip(h);
  },
);

test.skipIf(!mediaReady || process.platform === 'win32')(
  'byte overflow closes the recorder subscription, process, and staging',
  async () => {
    const h = await harness({ recording: true });
    const pending = h.record(h.bound, { durationMs: 500, maxBytes: 128 });
    await h.streamStarted;
    const watcher = h.watch();
    const result = await pending;
    expect(result).toMatchObject({ ok: false, code: 'recording-too-large' });
    expect(watcher.count() - 1).toBe(0);
    watcher.viewer.close();
    expect(probeProcesses(h.home)).toEqual([]);
    await expectNoClip(h);
  },
);
