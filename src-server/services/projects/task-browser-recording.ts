import { execFile, spawn } from 'node:child_process';
import { open, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import {
  LIVE_SURFACE_COORDINATE_MAX,
  type LiveSurfaceRecord,
} from '@kontourai/station-contracts/live-surface';
import {
  WALKTHROUGH_LIMITS,
  type Walkthrough,
  type WalkthroughFrame,
} from '@kontourai/station-contracts/walkthrough';
import {
  BROWSER_RECORD_MAX_DURATION_MS,
  BROWSER_RECORD_MAX_ENCODED_BYTES,
} from '../../tools/station-browser-policy.js';
import {
  type BrowserAgentAuthority,
  browserAgentMayUse,
} from '../browser/browser-agent-authority.js';
import type { BrowserSessionRecord } from '../browser/browser-session-registry.js';
import type { FeaturePreviewSelector } from '../feature-previews/feature-preview-registry.js';
import type { LiveSurfaceRegistry } from '../live-surface/registry.js';
import type { MediaToolsResolver } from '../media-tools/media-tools-resolver.js';
import type { TaskReviewAccess } from '../orchestration/project-task-room-runtime.js';
import { TaskWalkthroughStore } from '../walkthroughs/task-walkthrough-store.js';
import { RecordingLimiter } from './recording-limiter.js';
import {
  TaskBrowserCapture,
  TaskBrowserCaptureError,
  type TaskCaptureBrowserRegistry,
} from './task-browser-capture.js';
import { TaskBrowserRecordingError } from './task-recording-errors.js';
import { publishTaskRecording } from './task-recording-publication.js';

const MAX_RAW_FRAME_BYTES = 64 * 1024 * 1024;
const MAX_FRAMES = 300;
const ENCODE_TIMEOUT_MS = 60_000;
const CLEANUP_TIMEOUT_MS = 10_000;

function cancelled(): TaskBrowserRecordingError {
  return new TaskBrowserRecordingError('cancelled', 'Recording was cancelled.');
}

function previewDisabled(): TaskBrowserRecordingError {
  return new TaskBrowserRecordingError(
    'feature_preview_disabled',
    'Enable Walkthroughs in feature previews.',
  );
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled();
}

export async function waitForRecordingCleanup(
  done: Promise<void>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      done,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Recording cleanup did not finish in time.')),
          CLEANUP_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const execFileAsync = promisify(execFile);

async function convertPngFrame(
  ffmpeg: string,
  input: string,
  output: string,
  width: number,
  height: number,
  signal: AbortSignal,
): Promise<number> {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > LIVE_SURFACE_COORDINATE_MAX ||
    height > LIVE_SURFACE_COORDINATE_MAX ||
    width * height > 16 * 1024 * 1024
  )
    throw new TaskBrowserRecordingError(
      'recording-unavailable',
      'Device image dimensions are invalid.',
    );
  try {
    await execFileAsync(
      ffmpeg,
      [
        '-nostdin',
        '-n',
        '-v',
        'error',
        '-i',
        input,
        '-vf',
        `scale=${width}:${height}`,
        '-frames:v',
        '1',
        '-threads',
        '1',
        '-f',
        'image2',
        '-vcodec',
        'mjpeg',
        output,
      ],
      {
        signal,
        timeout: ENCODE_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      },
    );
    const result = await stat(output);
    if (
      !result.isFile() ||
      result.size < 1 ||
      result.size > MAX_RAW_FRAME_BYTES
    )
      throw new Error('invalid frame');
    return result.size;
  } catch {
    throwIfCancelled(signal);
    throw new TaskBrowserRecordingError(
      'recording-unavailable',
      'Device image conversion failed.',
    );
  }
}

export function encodeBrowserRecording(
  ffmpeg: string,
  concat: string,
  durationMs: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  throwIfCancelled(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        concat,
        '-t',
        (durationMs / 1000).toFixed(3),
        '-an',
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v',
        'libvpx',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-threads',
        '1',
        '-pix_fmt',
        'yuv420p',
        '-f',
        'webm',
        'pipe:1',
      ],
      { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    let abortError: Error | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onCancel);
      if (error) reject(error);
      else resolve(Buffer.concat(chunks));
    };
    const abort = (error: Error) => {
      if (settled || abortError) return;
      abortError = error;
      try {
        child.kill('SIGKILL');
      } catch {
        // The process may already have exited; its close event still settles it.
      }
    };
    const onCancel = () => abort(cancelled());
    const timer = setTimeout(
      () =>
        abort(
          new TaskBrowserRecordingError(
            'recording-unavailable',
            'Recording encoder timed out.',
          ),
        ),
      ENCODE_TIMEOUT_MS,
    );
    signal.addEventListener('abort', onCancel, { once: true });
    if (signal.aborted) onCancel();
    child.stdout.on('data', (chunk: Buffer) => {
      if (abortError) return;
      size += chunk.length;
      if (size > maxBytes) {
        abort(
          new TaskBrowserRecordingError(
            'recording-too-large',
            'Encoded recording exceeds the byte limit.',
          ),
        );
        return;
      }
      chunks.push(chunk);
    });
    child.stdout.on('error', () => {});
    child.on('error', () => {
      if (!child.pid)
        finish(
          abortError ??
            new TaskBrowserRecordingError(
              'recording-unavailable',
              'Recording encoder could not start.',
            ),
        );
    });
    child.on('close', (code) => {
      if (abortError) return finish(abortError);
      if (code !== 0 || size === 0)
        finish(
          new TaskBrowserRecordingError(
            'recording-unavailable',
            'Recording encoder failed.',
          ),
        );
      else finish();
    });
  });
}

export type RecordingSource = {
  entry: NonNullable<ReturnType<LiveSurfaceRegistry['get']>>;
  current(): boolean;
  authorize(): Promise<boolean>;
  platform: Walkthrough['capture']['platform'];
  adapter: string;
  device?: Walkthrough['source']['device'];
  checkEachFrame?: boolean;
};

type RecordingInput = {
  durationMs: number;
  maxBytes?: number;
  label?: string;
  signal?: AbortSignal;
  /** Stops capture and publishes its bounded clip; `signal` cancels it. */
  stopSignal?: AbortSignal;
  onStarted?: () => void;
  admissionKey?: string;
  releaseAdmission?: () => void;
};

/** Records through a shared live surface, leaving other viewers attached. */
export class TaskBrowserRecording {
  private readonly jobs = new Set<{
    controller: AbortController;
    done: Promise<void>;
  }>();
  private readonly cleanupFailures: unknown[] = [];
  private readonly disposeCallbacks = new Set<() => Promise<void>>();
  private disposed = false;
  private readonly limiter: RecordingLimiter;
  constructor(
    private readonly deps: {
      captures: TaskBrowserCapture;
      registry: TaskCaptureBrowserRegistry;
      surfaces: Pick<LiveSurfaceRegistry, 'get'>;
      surfaceIdFor(browserSessionId: string): string | undefined;
      resolver: MediaToolsResolver;
      preview: FeaturePreviewSelector;
      store: TaskWalkthroughStore;
      limiter?: RecordingLimiter;
    },
  ) {
    this.limiter = deps.limiter ?? new RecordingLimiter();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const callbacks = [...this.disposeCallbacks];
    this.disposeCallbacks.clear();
    const jobs = [...this.jobs];
    for (const job of jobs) job.controller.abort();
    const callbackResults = Promise.allSettled(
      callbacks.map((callback) => Promise.resolve().then(callback)),
    ).then((results) => {
      for (const result of results)
        if (result.status === 'rejected')
          this.cleanupFailures.push(result.reason);
    });
    await waitForRecordingCleanup(
      Promise.allSettled([
        ...jobs.map((job) => job.done),
        callbackResults,
      ]).then(() => {}),
    );
    if (this.cleanupFailures.length)
      throw new AggregateError(
        this.cleanupFailures,
        'Recording cleanup failed.',
      );
  }

  onDispose(callback: () => Promise<void>): void {
    if (this.disposed) throw new Error('Recorder is disposed');
    this.disposeCallbacks.add(callback);
  }

  private enabled() {
    return this.deps.preview.select({
      enabled: () => true,
      disabled: () => false,
    });
  }

  async record(
    access: TaskReviewAccess,
    authority: BrowserAgentAuthority,
    input: {
      browserSessionId?: string;
      durationMs: number;
      maxBytes?: number;
      label?: string;
      signal?: AbortSignal;
      authorize(): Promise<boolean>;
    },
  ) {
    const allowed = (session: BrowserSessionRecord) =>
      browserAgentMayUse(authority, session);
    return this.recordSource(
      access,
      { ...input, admissionKey: authority.principalId },
      async () => {
        const session = this.deps.captures.selectSession(
          access,
          input.browserSessionId,
          this.deps.registry,
          allowed,
        );
        const surfaceId = this.deps.surfaceIdFor(session.browserSessionId);
        const entry = surfaceId ? this.deps.surfaces.get(surfaceId) : undefined;
        if (!entry)
          throw new TaskBrowserRecordingError(
            'recording-unavailable',
            'Recording surface is unavailable.',
          );
        return {
          entry,
          platform: 'web',
          adapter: 'browser-screencast',
          current: () => {
            const current = this.deps.captures.selectSession(
              access,
              session.browserSessionId,
              this.deps.registry,
              allowed,
            );
            return (
              current.generation === session.generation &&
              this.deps.surfaceIdFor(session.browserSessionId) === surfaceId &&
              this.deps.surfaces.get(surfaceId!) === entry
            );
          },
          authorize: async () =>
            (await input.authorize()) &&
            (await entry.authorize(authority.principalId, 'view', {
              agentGrant: authority.grant,
            })),
        };
      },
    );
  }

  admit(access: TaskReviewAccess, admissionKey?: string): () => void {
    const key =
      admissionKey ??
      (access.write.author.kind === 'person'
        ? access.write.author.principalId
        : access.write.author.sessionId);
    const release = this.disposed ? undefined : this.limiter.acquire(key);
    if (!release)
      throw new TaskBrowserRecordingError(
        'recording-unavailable',
        'Recording capacity is exhausted.',
      );
    return release;
  }

  async recordSource(
    access: TaskReviewAccess,
    input: RecordingInput,
    resolveSource: () => Promise<RecordingSource>,
  ) {
    let release = input.releaseAdmission;
    try {
      if (input.signal?.aborted || input.stopSignal?.aborted) throw cancelled();
      if (!this.enabled()) throw previewDisabled();
      assertRecordingBounds(input);
      release ??= this.admit(access, input.admissionKey);
      return await this.recordAdmitted(access, input, resolveSource);
    } finally {
      release?.();
    }
  }

  private async recordAdmitted(
    access: TaskReviewAccess,
    input: RecordingInput,
    resolveSource: () => Promise<RecordingSource>,
  ) {
    if (input.signal?.aborted) throw cancelled();
    if (input.stopSignal?.aborted) throw cancelled();
    if (!this.enabled()) throw previewDisabled();
    const controller = new AbortController();
    const signal = controller.signal;
    const onCancel = () => controller.abort();
    input.signal?.addEventListener('abort', onCancel, { once: true });
    if (input.signal?.aborted) onCancel();
    let finish!: (error?: unknown) => void;
    const done = new Promise<void>((resolve, reject) => {
      finish = (error) => (error === undefined ? resolve() : reject(error));
    });
    void done.catch(() => {});
    const job = { controller, done };
    this.jobs.add(job);
    let offSurface: (() => void) | undefined;
    let cleanupFailure: unknown;
    try {
      throwIfCancelled(signal);
      const source = await resolveSource();
      const { entry } = source;
      const before = await this.deps.captures.pin(access);
      throwIfCancelled(signal);
      const resolution = await this.deps.resolver.resolveFfmpeg();
      throwIfCancelled(signal);
      if (resolution.status !== 'ready')
        throw new TaskBrowserRecordingError(
          'media-tools-unavailable',
          'FFmpeg is unavailable; set up media tools first.',
        );
      offSurface = entry.onDispose(async () => {
        controller.abort();
        await waitForRecordingCleanup(done);
      });
      if (entry.signal.aborted) controller.abort();
      throwIfCancelled(signal);
      if (!source.current() || !(await source.authorize()))
        throw new TaskBrowserRecordingError(
          'recording-unavailable',
          'Browser surface is unavailable.',
        );
      throwIfCancelled(signal);
      const stage = await this.deps.store.stage(access, before.workspace);
      let publicationStarted = false;
      try {
        throwIfCancelled(signal);
        if (!this.enabled()) throw previewDisabled();
        if (!source.current() || !(await source.authorize()))
          throw new TaskBrowserRecordingError(
            'recording-unavailable',
            'Recording authority changed.',
          );
        if (!this.enabled()) throw previewDisabled();
        const fallback = entry.hub.snapshotImage();
        const viewer = entry.hub.attach(
          {
            maxFps: 10,
            quality: 70,
            maxWidth: 1280,
            maxHeight: 1280,
          },
          undefined,
          { codec: 'image', freshOnly: true },
        );
        const duration = new AbortController();
        const captureSignal = AbortSignal.any([signal, duration.signal]);
        const started = performance.now();
        const timer = setTimeout(() => duration.abort(), input.durationMs);
        let stopped = false;
        const onStop = () => {
          stopped = true;
          duration.abort();
        };
        input.stopSignal?.addEventListener('abort', onStop, { once: true });
        if (input.stopSignal?.aborted) onStop();
        const frames: {
          file: string;
          tMs: number;
          width: number;
          height: number;
          bytes: number;
          png?: boolean;
        }[] = [];
        let rawBytes = 0;
        const appendFrame = async (
          record: Extract<LiveSurfaceRecord, { kind: 'frame' }>,
        ) => {
          this.deps.captures.current(access);
          // Turning Walkthroughs off stops every source at its next frame.
          if (!this.enabled()) throw previewDisabled();
          if (
            source.checkEachFrame &&
            (!source.current() || !(await source.authorize()))
          )
            throw new TaskBrowserRecordingError(
              'recording-unavailable',
              'Recording authority changed during capture.',
            );
          if (!this.enabled()) throw previewDisabled();
          if (source.device && record.header.rotation)
            throw new TaskBrowserRecordingError(
              'recording-unavailable',
              'Rotated Device recording is unavailable.',
            );
          if (record.header.codec !== 'jpeg' && record.header.codec !== 'png')
            throw new TaskBrowserRecordingError(
              'recording-unavailable',
              'The surface returned an unsupported frame.',
            );
          rawBytes += record.body.byteLength;
          if (rawBytes > MAX_RAW_FRAME_BYTES || frames.length >= MAX_FRAMES)
            throw new TaskBrowserRecordingError(
              'recording-too-large',
              'Frames exceed the recording limit.',
            );
          const file = `frame-${String(frames.length).padStart(4, '0')}.${record.header.codec === 'png' ? 'png' : 'jpg'}`;
          const tMs =
            frames.length === 0
              ? 0
              : Math.min(
                  input.durationMs - 1,
                  Math.max(0, Math.floor(performance.now() - started)),
                );
          await writeFile(join(stage.path, file), record.body, {
            flag: 'wx',
            mode: 0o600,
          });
          frames.push({
            file,
            tMs,
            width: record.header.width,
            height: record.header.height,
            bytes: record.body.byteLength,
            ...(record.header.codec === 'png' ? { png: true } : {}),
          });
        };
        try {
          input.onStarted?.();
          while (!captureSignal.aborted) {
            const record = await viewer.next(captureSignal);
            if (!record) {
              if (!captureSignal.aborted)
                throw new TaskBrowserRecordingError(
                  'recording-unavailable',
                  'The surface closed during recording.',
                );
              break;
            }
            if (record.kind !== 'frame') continue;
            await appendFrame(record);
          }
          throwIfCancelled(signal);
          if (!duration.signal.aborted)
            throw new TaskBrowserRecordingError(
              'recording-unavailable',
              'The surface closed during recording.',
            );
        } finally {
          clearTimeout(timer);
          input.stopSignal?.removeEventListener('abort', onStop);
          viewer.close();
        }
        throwIfCancelled(signal);
        // A still surface delivers no frame to check; nothing is encoded
        // or published once Walkthroughs is off.
        if (!this.enabled()) throw previewDisabled();
        if (!frames.length && fallback) await appendFrame(fallback);
        if (!frames.length)
          throw new TaskBrowserRecordingError(
            'recording-unavailable',
            'The surface produced no frames.',
          );
        const conversionSignal = AbortSignal.any([
          signal,
          AbortSignal.timeout(ENCODE_TIMEOUT_MS),
        ]);
        for (const frame of frames) {
          if (!frame.png) continue;
          const jpeg = frame.file.replace(/\.png$/, '.jpg');
          const converted = await convertPngFrame(
            resolution.paths.ffmpeg,
            join(stage.path, frame.file),
            join(stage.path, jpeg),
            frame.width,
            frame.height,
            conversionSignal,
          );
          rawBytes += converted - frame.bytes;
          frame.bytes = converted;
          if (rawBytes > MAX_RAW_FRAME_BYTES)
            throw new TaskBrowserRecordingError(
              'recording-too-large',
              'Frames exceed the recording limit.',
            );
          await rm(join(stage.path, frame.file));
          frame.file = jpeg;
        }
        const durationMs = stopped
          ? Math.min(
              input.durationMs,
              Math.max(1, Math.ceil(performance.now() - started)),
            )
          : input.durationMs;
        const lines = ['ffconcat version 1.0'];
        for (let i = 0; i < frames.length; i++) {
          const frame = frames[i]!;
          const end = frames[i + 1]?.tMs ?? durationMs;
          lines.push(
            `file '${frame.file}'`,
            `duration ${(Math.max(1, end - frame.tMs) / 1000).toFixed(3)}`,
          );
        }
        lines.push(`file '${frames.at(-1)!.file}'`);
        const concat = join(stage.path, 'frames.txt');
        await writeFile(concat, `${lines.join('\n')}\n`, {
          flag: 'wx',
          mode: 0o600,
        });
        throwIfCancelled(signal);
        const bytes = await encodeBrowserRecording(
          resolution.paths.ffmpeg,
          concat,
          durationMs,
          input.maxBytes ?? BROWSER_RECORD_MAX_ENCODED_BYTES,
          signal,
        );
        throwIfCancelled(signal);
        await rm(concat);
        const video = await open(
          join(stage.path, 'recording.webm'),
          'wx',
          0o600,
        );
        try {
          await video.writeFile(bytes);
          await video.sync();
        } finally {
          await video.close();
        }
        throwIfCancelled(signal);
        const retained: WalkthroughFrame[] = [];
        const retainedCount = Math.min(frames.length, 10);
        const retainedIndexes = new Set(
          Array.from({ length: retainedCount }, (_, i) =>
            retainedCount === 1
              ? 0
              : Math.round((i * (frames.length - 1)) / (retainedCount - 1)),
          ),
        );
        for (const [index, frame] of frames.entries()) {
          throwIfCancelled(signal);
          const keep = retainedIndexes.has(index);
          if (keep && frame.bytes <= WALKTHROUGH_LIMITS.frameBytes) {
            const handle = await open(join(stage.path, frame.file), 'r+');
            try {
              await handle.sync();
            } finally {
              await handle.close();
            }
            retained.push({
              kind: 'frame',
              tMs: frame.tMs,
              frameId: `frame-${retained.length}`,
              file: frame.file,
              width: frame.width,
              height: frame.height,
              reasons: ['interval'],
            });
          } else await rm(join(stage.path, frame.file));
        }
        publicationStarted = true;
        return await publishTaskRecording({
          access,
          before,
          stage,
          bytes,
          signal,
          captures: this.deps.captures,
          store: this.deps.store,
          durationMs,
          width: frames[0]!.width,
          height: frames[0]!.height,
          label: input.label,
          candidates: frames.length,
          retained,
          platform: source.platform,
          adapter: source.adapter,
          device: source.device,
          recheck: async () => {
            if (!source.current())
              throw new TaskBrowserCaptureError(
                'workspace-changed',
                'The workspace or recording source changed during recording.',
              );
            if (!this.enabled()) throw previewDisabled();
            if (!(await source.authorize())) return false;
            if (!this.enabled()) throw previewDisabled();
            if (!source.current())
              throw new TaskBrowserCaptureError(
                'workspace-changed',
                'The workspace or recording source changed during recording.',
              );
            return access.write.beforeCommit();
          },
          onCleanupFailure: (error) => {
            cleanupFailure = error;
            this.cleanupFailures.push(error);
          },
        });
      } finally {
        if (!publicationStarted)
          await this.deps.store.discard(stage).catch((error: unknown) => {
            cleanupFailure = error;
            this.cleanupFailures.push(error);
            throw error;
          });
      }
    } catch (error) {
      if (signal.aborted && cleanupFailure === undefined) throw cancelled();
      throw error;
    } finally {
      input.signal?.removeEventListener('abort', onCancel);
      try {
        offSurface?.();
      } finally {
        this.jobs.delete(job);
        finish(cleanupFailure);
      }
    }
  }
}

/** Input bounds, checked before a recording takes a capacity slot. */
function assertRecordingBounds(input: RecordingInput) {
  if (
    !Number.isSafeInteger(input.durationMs) ||
    input.durationMs < 1 ||
    input.durationMs > BROWSER_RECORD_MAX_DURATION_MS ||
    (input.maxBytes !== undefined &&
      (!Number.isSafeInteger(input.maxBytes) ||
        input.maxBytes < 1 ||
        input.maxBytes > BROWSER_RECORD_MAX_ENCODED_BYTES))
  )
    throw new TaskBrowserRecordingError(
      'invalid-request',
      'Recording duration or byte limit is out of bounds.',
    );
}
