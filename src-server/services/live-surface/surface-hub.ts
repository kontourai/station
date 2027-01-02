import {
  LIVE_SURFACE_AGENT_ACTION_LIMIT,
  LIVE_SURFACE_RECORD_MAX_BODY_BYTES,
  LIVE_SURFACE_SAVING_QUALITY,
  LIVE_SURFACE_STREAM_PARAM_BOUNDS,
  type LiveSurfaceAgentAction,
  type LiveSurfaceAgentActivity,
  type LiveSurfaceFrameHeader,
  type LiveSurfaceProducerStatus,
  type LiveSurfaceRecord,
  type LiveSurfaceStreamParams,
  type LiveSurfaceStreamState,
  type LiveSurfaceViewerIdentity,
  parseLiveSurfaceAgentActions,
  parseLiveSurfaceAgentActivity,
  parseLiveSurfaceFrameHeader,
} from '@kontourai/station-contracts/live-surface';
import type { LiveSurfaceLeaseReader } from './control-lease.js';
import type {
  LiveSurfaceCodecDemand,
  LiveSurfaceProducer,
} from './producer.js';

/**
 * Fan-out of one producer to N viewers (#90).
 *
 * IMAGE frames (jpeg, png, webp) are LATEST-FRAME-WINS, end to end. There
 * is no image queue anywhere:
 * - the hub holds at most one not-yet-published frame (the fps throttle's
 *   trailing slot), and a newer frame replaces it;
 * - every viewer holds at most one undelivered frame, and a newer frame
 *   replaces it.
 * A slow viewer therefore sees fewer frames, never older ones. That is the
 * only honest behaviour over the remote relay, which is stop-and-wait with
 * 16 KB chunks (~5 fps): a queued frame is by definition a stale one.
 *
 * H.264 access units cannot be skipped: a delta decodes only against the
 * units before it. An `h264` viewer (#4418) therefore takes units IN ORDER
 * from a small bounded queue, starts at a keyframe, and on overflow drops
 * the queue and waits for the next keyframe (asking the producer for one).
 * It never receives a delta before a keyframe. H.264 units bypass the fps
 * throttle and acks; image viewers never see them, and `h264` viewers never
 * see image frames.
 *
 * Backpressure: every frame is acked to the producer exactly once — when a
 * viewer first takes it, when a newer frame supersedes it undelivered, or
 * when the last viewer holding it goes away. A producer that honours acks
 * (CDP screencast) is thereby paced by the fastest viewer, and never left
 * waiting on a frame nobody will take.
 *
 * Epoch: a frame's header carries the lease epoch at DELIVERY, not at
 * capture. A frame published before a handoff and delivered after it (the
 * viewer was busy) must not tell the viewer an older epoch than the state
 * record it just received.
 *
 * A viewer that joins a running stream is seeded with the last published
 * frame: a screencast sends nothing while a page is still, so otherwise the
 * second viewer of a static page would never see it.
 *
 * Adaptive params: fps halves (floor 1) only when EVERY attached viewer has
 * had its slot overwritten `downgradeAfter` times in a row while still busy
 * — one slow viewer never lowers the rate a fast viewer gets. The producer
 * hears the new params if it can (`updateParams`); otherwise the throttle
 * enforces them. After `recoverAfterMs` with no downgrade fps doubles back
 * toward what the viewers asked for.
 *
 * Lifecycle: the frame stream starts when the first viewer attaches and
 * stops when the last one leaves (after `idleStopMs`, default 0). Start/stop
 * are serialized, and a frame from a stopped run is discarded. Frames the
 * producer mislabels (a header that does not validate, or an oversized
 * body) are dropped, acked and reported, never delivered: one producer bug
 * must not turn into every client's decoder failing and reconnecting.
 */

export interface LiveSurfaceHubOptions {
  now?: () => number;
  /** A state record is sent after this long without any record. */
  heartbeatMs?: number;
  downgradeAfter?: number;
  recoverAfterMs?: number;
  idleStopMs?: number;
  onError?: (message: string, error: unknown) => void;
}

export interface LiveSurfaceViewerStats {
  delivered: number;
  /** Frames replaced in this viewer's slot before it took them. */
  overwritten: number;
}

export interface LiveSurfaceViewer {
  /**
   * The next record for this viewer: a pending state record first, else the
   * latest frame, else a heartbeat state record after `heartbeatMs`. Resolves
   * `null` once the viewer is closed (by `close`, the signal, or the hub).
   */
  next(signal?: AbortSignal): Promise<LiveSurfaceRecord | null>;
  close(): void;
  readonly stats: Readonly<LiveSurfaceViewerStats>;
  readonly closed: boolean;
}

interface HubFrame {
  header: LiveSurfaceFrameHeader;
  body: Uint8Array;
  acked: boolean;
  arrival: number;
}

const FPS_CEILING = LIVE_SURFACE_STREAM_PARAM_BOUNDS.maxFps.max;
const FPS_FLOOR = LIVE_SURFACE_STREAM_PARAM_BOUNDS.maxFps.min;
/**
 * An H.264 viewer's queue bound: about a second of 30 fps video. A viewer
 * further behind than this would show a picture over a second old, so the
 * queue is dropped and the viewer resynchronizes on the next keyframe.
 */
const H264_QUEUE_MAX_BYTES = 4 * 1024 * 1024;
export const H264_QUEUE_MAX_UNITS = 32;

/**
 * An H.264 viewer that overflows this many times within the window cannot
 * keep up (a slow link or a slow client): it is switched to images, which
 * skip frames instead of forcing keyframes on every viewer.
 */
export const H264_FALLBACK_OVERFLOWS = 3;
export const H264_FALLBACK_WINDOW_MS = 10_000;

export type LiveSurfaceViewerCodec = 'image' | 'h264';

/**
 * Keyframe requests reach the encoder at most this often. Each one makes the
 * encoder send a large IDR to EVERY viewer, so several viewers overflowing
 * together, or one that keeps falling behind, must not turn into a stream
 * of keyframes that raises everyone's bitrate. A request inside the window is
 * deferred to its end, never dropped: a viewer may be waiting on it.
 */
export const KEYFRAME_REQUEST_MIN_INTERVAL_MS = 500;

class HubViewer implements LiveSurfaceViewer {
  slot: HubFrame | null = null;
  skipFrame: HubFrame | null = null;
  private readonly videoQueue: HubFrame[] = [];
  private videoBytes = 0;
  private awaitingKeyframe = true;
  /** When this viewer's queue last overflowed, within the fallback window. */
  private overflows: number[] = [];
  statePending = true;
  closed = false;
  /** The viewer asked for fold state and display-tagged frames. */
  fold = false;
  /** The viewer shows sharp stills; a recording needs pictures of one size. */
  stills = false;
  /** True between handing out a record and the next `next()` call. */
  busy = false;
  consecutiveSlowOverwrites = 0;
  /** It is still sending the picture before, or lately skipped some. */
  get behind(): boolean {
    return this.busy || this.consecutiveSlowOverwrites > 0;
  }
  readonly stats: LiveSurfaceViewerStats = { delivered: 0, overwritten: 0 };
  private wake: (() => void) | null = null;

  constructor(
    readonly hub: LiveSurfaceHub,
    readonly requested: LiveSurfaceStreamParams,
    readonly identity: LiveSurfaceViewerIdentity | undefined,
    readonly agentActions: (() => boolean) | undefined,
    readonly agentActivity: boolean,
    /** `h264` until the viewer falls back to images; never the reverse. */
    public codec: LiveSurfaceViewerCodec,
    readonly freshOnly: boolean,
    readonly attachedAt: number,
    readonly attachedAfter: number,
  ) {}

  /**
   * Queue one access unit in order. Deltas before the first keyframe are
   * discarded (they cannot be decoded), and on overflow the whole queue goes
   * and the viewer waits for the next keyframe, asking the producer for one.
   */
  offerVideo(frame: HubFrame): void {
    if (this.awaitingKeyframe && !frame.header.keyframe) return;
    // A keyframe the queue could never hold would overflow it on every
    // keyframe after: this viewer gets images instead.
    if (frame.body.byteLength > H264_QUEUE_MAX_BYTES) {
      this.fallBackToImages();
      return;
    }
    if (
      this.videoQueue.length >= H264_QUEUE_MAX_UNITS ||
      this.videoBytes + frame.body.byteLength > H264_QUEUE_MAX_BYTES
    ) {
      this.videoQueue.length = 0;
      this.videoBytes = 0;
      this.awaitingKeyframe = true;
      const now = this.hub.clock();
      this.overflows = this.overflows.filter(
        (at) => now - at < H264_FALLBACK_WINDOW_MS,
      );
      this.overflows.push(now);
      if (this.overflows.length >= H264_FALLBACK_OVERFLOWS) {
        this.fallBackToImages();
        return;
      }
      this.hub.requestKeyframe();
      if (!frame.header.keyframe) return;
    }
    this.awaitingKeyframe = false;
    this.videoQueue.push(frame);
    this.videoBytes += frame.body.byteLength;
    this.notify();
  }

  /**
   * From now on this viewer takes images, latest-frame-wins. Its next
   * records are a state record and the latest image; the client draws what
   * each frame's codec says, so no reconnect is needed.
   */
  private fallBackToImages(): void {
    this.codec = 'image';
    this.videoQueue.length = 0;
    this.videoBytes = 0;
    this.overflows = [];
    this.statePending = true;
    this.hub.viewerCodecChanged(this);
    this.notify();
  }

  notify(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  async next(signal?: AbortSignal): Promise<LiveSurfaceRecord | null> {
    this.busy = false;
    while (!this.closed) {
      if (signal?.aborted) {
        this.close();
        break;
      }
      const record = this.take();
      if (record) return record;
      const timedOut = await new Promise<boolean>((resolve) => {
        const onAbort = () => this.close();
        const timer = setTimeout(() => {
          this.wake = null;
          signal?.removeEventListener('abort', onAbort);
          resolve(true);
        }, this.hub.heartbeatMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        this.wake = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(false);
        };
      });
      if (timedOut) this.statePending = true;
    }
    return null;
  }

  private take(): LiveSurfaceRecord | null {
    if (this.statePending) {
      this.statePending = false;
      this.busy = true;
      return {
        kind: 'state',
        state: this.hub.state(
          this.identity,
          this.agentActions,
          this.fold,
          this.agentActivity,
        ),
      };
    }
    const frame = this.codec === 'h264' ? this.videoQueue.shift() : this.slot;
    if (!frame) return null;
    if (this.codec === 'h264') this.videoBytes -= frame.body.byteLength;
    else this.slot = null;
    this.busy = true;
    this.consecutiveSlowOverwrites = 0;
    this.stats.delivered += 1;
    if (this.codec !== 'h264') this.hub.ackOnce(frame);
    const { display, ...header } = frame.header;
    return {
      kind: 'frame',
      header: {
        ...header,
        ...(this.fold && display !== undefined ? { display } : {}),
        epoch: this.hub.lease.snapshot().epoch,
      },
      body: frame.body,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const frame = this.slot;
    this.slot = null;
    this.skipFrame = null;
    this.videoQueue.length = 0;
    this.videoBytes = 0;
    this.notify();
    this.hub.detach(this);
    // The frame this viewer never took must not keep the producer waiting —
    // but while another viewer still holds it undelivered, that viewer's
    // take is the ack (acking now would let the producer race ahead of it).
    if (frame) this.hub.releaseReference(frame);
  }
}

export class LiveSurfaceHub {
  readonly heartbeatMs: number;
  private readonly viewers = new Set<HubViewer>();
  private readonly agentActions: LiveSurfaceAgentAction[] = [];
  private agentActionSequence = 0;
  private readonly agentActivity: LiveSurfaceAgentActivity[] = [];
  private agentActivitySequence = 0;
  private readonly now: () => number;
  private readonly downgradeAfter: number;
  private readonly recoverAfterMs: number;
  private readonly idleStopMs: number;
  private readonly onError: (message: string, error: unknown) => void;
  private lifecycle: Promise<void> = Promise.resolve();
  private running = false;
  private runGeneration = 0;
  private frameArrival = 0;
  private startedParams: LiveSurfaceStreamParams | null = null;
  private adaptiveFps: number = FPS_CEILING;
  private lastSlowAt = 0;
  private pending: HubFrame | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPublished: HubFrame | null = null;
  /** The sharp still of `lastPublished`, while nothing has moved since. */
  private lastStill: HubFrame | null = null;
  private lastPublishedAt = Number.NEGATIVE_INFINITY;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private lastKeyframeRequestAt = Number.NEGATIVE_INFINITY;
  private keyframeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly unsubscribeLease: () => void;
  private readonly unsubscribeStatus: () => void;
  private inputHealth: () => { wedged: boolean; wedgedSince: number | null } =
    () => ({ wedged: false, wedgedSince: null });

  constructor(
    readonly producer: LiveSurfaceProducer,
    readonly lease: LiveSurfaceLeaseReader,
    options: LiveSurfaceHubOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.heartbeatMs = options.heartbeatMs ?? 5_000;
    this.downgradeAfter = options.downgradeAfter ?? 3;
    this.recoverAfterMs = options.recoverAfterMs ?? 5_000;
    this.idleStopMs = options.idleStopMs ?? 0;
    this.onError = options.onError ?? (() => {});
    this.unsubscribeLease = lease.onChange(() => this.markStatePending());
    this.unsubscribeStatus =
      producer.onStatusChange?.(() => this.markStatePending()) ?? (() => {});
  }

  get surfaceId(): string {
    return this.producer.surfaceId;
  }

  get viewerCount(): number {
    return this.viewers.size;
  }

  /** Whether this person's device has a picture of the surface open. */
  isWatchedBy(viewer: { principal: string; device?: string }): boolean {
    return [...this.viewers].some(
      ({ identity }) =>
        identity?.principal === viewer.principal &&
        identity.device === viewer.device,
    );
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Resolves once queued start/stop transitions have settled (tests, shutdown). */
  settled(): Promise<void> {
    return this.lifecycle;
  }

  attach(
    requested: LiveSurfaceStreamParams,
    identity?: LiveSurfaceViewerIdentity,
    options?: {
      agentActions?: () => boolean;
      agentActivity?: boolean;
      /** `h264`: take access units in order (#4418). Default: images. */
      codec?: LiveSurfaceViewerCodec;
      /** Ignore cached and queued images captured before this viewer attached. */
      freshOnly?: boolean;
      /**
       * Include a foldable's `fold` state and frames' `display` tag. Off,
       * the records are the ones an earlier client validates.
       */
      fold?: boolean;
      /** A picture may have more pixels than its header says: a sharp still. */
      stills?: boolean;
    },
  ): LiveSurfaceViewer {
    if (this.disposed) throw new Error('live surface hub is disposed');
    const codec = options?.codec ?? 'image';
    const viewer = new HubViewer(
      this,
      { ...requested },
      identity ? { ...identity } : undefined,
      options?.agentActions,
      options?.agentActivity === true,
      codec,
      options?.freshOnly === true,
      this.now(),
      this.frameArrival,
    );
    if (options?.freshOnly) viewer.skipFrame = this.pending;
    viewer.fold = options?.fold === true;
    viewer.stills = options?.stills === true;
    if (
      codec === 'image' &&
      !options?.freshOnly &&
      this.running &&
      this.lastPublished
    )
      viewer.slot =
        this.lastStill && this.takesStill(viewer)
          ? this.lastStill
          : this.lastPublished;
    this.viewers.add(viewer);
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    // Demand first: the producer opens its H.264 path before it is asked.
    this.onTargetChanged();
    if (codec === 'h264' && this.running) this.requestKeyframe();
    this.reconcile();
    return viewer;
  }

  /** @internal Called by a viewer's `close`. */
  detach(viewer: HubViewer): void {
    if (!this.viewers.delete(viewer)) return;
    if (this.viewers.size > 0) {
      this.onTargetChanged();
      return;
    }
    if (this.idleStopMs > 0) {
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        this.reconcile();
      }, this.idleStopMs);
    } else {
      this.reconcile();
    }
  }

  /** Element-wise max of what attached viewers asked for. */
  targetParams(): LiveSurfaceStreamParams {
    let target: LiveSurfaceStreamParams | null = null;
    for (const viewer of this.viewers) {
      const r = viewer.requested;
      target = target
        ? {
            maxFps: Math.max(target.maxFps, r.maxFps),
            quality: Math.max(target.quality, r.quality),
            maxWidth: Math.max(target.maxWidth, r.maxWidth),
            maxHeight: Math.max(target.maxHeight, r.maxHeight),
          }
        : { ...r };
    }
    return (
      target ?? {
        maxFps: FPS_FLOOR,
        quality: LIVE_SURFACE_STREAM_PARAM_BOUNDS.quality.min,
        maxWidth: LIVE_SURFACE_STREAM_PARAM_BOUNDS.maxWidth.min,
        maxHeight: LIVE_SURFACE_STREAM_PARAM_BOUNDS.maxHeight.min,
      }
    );
  }

  effectiveParams(): LiveSurfaceStreamParams {
    const target = this.targetParams();
    return {
      ...target,
      maxFps: Math.max(FPS_FLOOR, Math.min(target.maxFps, this.adaptiveFps)),
    };
  }

  state(
    viewer?: LiveSurfaceViewerIdentity,
    agentActions?: () => boolean,
    /** Include a foldable's `fold` (a viewer that asked for it). */
    fold = false,
    agentActivity = false,
  ): LiveSurfaceStreamState {
    const health = this.inputHealth();
    let includeActions = false;
    try {
      includeActions = agentActions?.() === true;
    } catch {}
    return {
      surfaceId: this.surfaceId,
      lease: this.lease.snapshot(),
      effectiveParams: this.effectiveParams(),
      ...(viewer ? { viewer: { ...viewer } } : {}),
      wedged: health.wedged,
      wedgedSince: health.wedgedSince,
      ...this.producerStatus(fold),
      ...(includeActions
        ? {
            agentActions: {
              now: Math.floor(this.now()),
              events: structuredClone(this.agentActions),
            },
          }
        : {}),
      ...(includeActions && agentActivity
        ? {
            agentActivity: {
              now: Math.floor(this.now()),
              events: structuredClone(this.agentActivity),
            },
          }
        : {}),
    };
  }

  /** Publish bounded geometry only; no page text or credentials enter the stream. */
  publishAgentAction(
    action: Omit<LiveSurfaceAgentAction, 'seq' | 'at'>,
  ): boolean {
    const at = Math.floor(this.now());
    const parsed = parseLiveSurfaceAgentActions({
      now: at,
      events: [{ ...action, seq: this.agentActionSequence + 1, at }],
    });
    if (!parsed?.events[0]) return false;
    this.agentActionSequence += 1;
    this.agentActions.push(parsed.events[0]);
    if (this.agentActions.length > LIVE_SURFACE_AGENT_ACTION_LIMIT)
      this.agentActions.shift();
    this.announceAgentActions();
    return true;
  }

  publishAgentActivity(
    activity: Omit<LiveSurfaceAgentActivity, 'seq' | 'at'>,
  ): boolean {
    const at = Math.floor(this.now());
    const parsed = parseLiveSurfaceAgentActivity({
      now: at,
      events: [
        {
          ...activity,
          seq: this.agentActivitySequence + 1,
          at,
        },
      ],
    });
    if (!parsed?.events[0]) return false;
    this.agentActivitySequence += 1;
    this.agentActivity.push(parsed.events[0]);
    if (this.agentActivity.length > LIVE_SURFACE_AGENT_ACTION_LIMIT)
      this.agentActivity.shift();
    this.announceAgentActions(true);
    return true;
  }

  private announceAgentActions(activityOnly = false): void {
    for (const viewer of this.viewers) {
      if (activityOnly && !viewer.agentActivity) continue;
      let interested = false;
      try {
        interested = viewer.agentActions?.() === true;
      } catch {}
      if (interested) {
        viewer.statePending = true;
        viewer.notify();
      }
    }
  }

  /**
   * The producer's own status fields, copied field by field so a producer
   * can never add (or overwrite) anything else in the state record. A throw
   * is reported and treated as "no status", never as a broken stream.
   */
  private producerStatus(fold = false): LiveSurfaceProducerStatus {
    let status: LiveSurfaceProducerStatus | undefined;
    try {
      status = this.producer.status?.();
    } catch (error) {
      this.onError('live surface producer status failed', error);
      return {};
    }
    if (!status) return {};
    const out: LiveSurfaceProducerStatus = {};
    if (status.inputChannel !== undefined)
      out.inputChannel = status.inputChannel;
    if (status.videoMode !== undefined) out.videoMode = status.videoMode;
    if (status.videoDegradedReason !== undefined)
      out.videoDegradedReason = status.videoDegradedReason;
    if (status.orientation !== undefined) out.orientation = status.orientation;
    if (fold && status.fold !== undefined)
      out.fold = { ...status.fold, postures: [...status.fold.postures] };
    if (status.hostId !== undefined) out.hostId = status.hostId;
    return out;
  }

  /** Where the input side reports whether it is wedged (the registry). */
  setInputHealth(
    probe: () => { wedged: boolean; wedgedSince: number | null },
  ): void {
    this.inputHealth = probe;
  }

  /** Re-send the stream state to every viewer (input health changed). */
  announce(): void {
    this.markStatePending();
  }

  /** A bounded snapshot for a recorder that receives no fresh image. */
  snapshotImage(): Extract<LiveSurfaceRecord, { kind: 'frame' }> | null {
    const frame = this.running ? this.lastPublished : null;
    if (!frame) return null;
    return {
      kind: 'frame',
      header: { ...frame.header, capturedAt: this.now() },
      body: Uint8Array.from(frame.body),
    };
  }

  /** @internal The hub's clock, for viewers. */
  clock(): number {
    return this.now();
  }

  /** @internal A viewer switched from H.264 to images. */
  viewerCodecChanged(viewer: HubViewer): void {
    if (viewer.freshOnly) {
      const candidate = this.pending ?? this.lastPublished;
      // Arrival order rejects old frames even if producer clocks are ahead;
      // a behind-skewed clock can conservatively suppress this one-time seed.
      if (
        this.running &&
        candidate &&
        candidate.arrival > viewer.attachedAfter &&
        candidate.header.capturedAt >= viewer.attachedAt
      ) {
        viewer.slot = candidate;
        viewer.skipFrame = candidate === this.pending ? candidate : null;
      } else viewer.skipFrame = this.pending;
    } else if (this.running && this.lastPublished)
      viewer.slot = this.lastPublished;
    this.onTargetChanged();
  }

  /** @internal An `h264` viewer needs a decoding point. */
  requestKeyframe(): void {
    const wait =
      this.lastKeyframeRequestAt +
      KEYFRAME_REQUEST_MIN_INTERVAL_MS -
      this.now();
    if (wait > 0) {
      this.keyframeTimer ??= setTimeout(() => {
        this.keyframeTimer = null;
        if (!this.disposed) this.requestKeyframe();
      }, wait);
      return;
    }
    this.lastKeyframeRequestAt = this.now();
    try {
      this.producer.requestKeyframe?.();
    } catch (error) {
      this.onError('live surface producer keyframe request failed', error);
    }
  }

  /** @internal A viewer dropped `frame` untaken: ack if nobody else holds it. */
  releaseReference(frame: HubFrame): void {
    for (const viewer of this.viewers) if (viewer.slot === frame) return;
    this.ackOnce(frame);
  }

  /** @internal Ack a frame to the producer, exactly once. */
  ackOnce(frame: HubFrame): void {
    if (frame.acked) return;
    frame.acked = true;
    this.ackSeq(frame.header.seq);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.unsubscribeLease();
    this.unsubscribeStatus();
    for (const viewer of [...this.viewers]) viewer.close();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.keyframeTimer) clearTimeout(this.keyframeTimer);
    this.keyframeTimer = null;
    this.reconcile();
    await this.lifecycle;
  }

  private ackSeq(seq: number): void {
    try {
      this.producer.ack(seq);
    } catch (error) {
      this.onError('live surface producer ack failed', error);
    }
  }

  private markStatePending(): void {
    for (const viewer of this.viewers) {
      viewer.statePending = true;
      viewer.notify();
    }
  }

  private onTargetChanged(): void {
    this.markStatePending();
    this.pushCodecDemand();
    this.pushParamsToProducer();
  }

  /** Which encodings the attached viewers take. */
  codecDemand(): LiveSurfaceCodecDemand {
    let image = false;
    let h264 = false;
    for (const viewer of this.viewers) {
      if (viewer.codec === 'h264') h264 = true;
      else image = true;
    }
    return { image, h264 };
  }

  private pushCodecDemand(): void {
    try {
      this.producer.setCodecDemand?.(this.codecDemand());
    } catch (error) {
      this.onError('live surface producer rejected codec demand', error);
    }
  }

  private pushParamsToProducer(): void {
    if (!this.running || !this.producer.updateParams) return;
    const params = this.effectiveParams();
    const started = this.startedParams;
    if (
      started &&
      started.maxFps === params.maxFps &&
      started.quality === params.quality &&
      started.maxWidth === params.maxWidth &&
      started.maxHeight === params.maxHeight
    )
      return;
    this.startedParams = params;
    const generation = this.runGeneration;
    this.lifecycle = this.lifecycle.then(async () => {
      if (!this.running || generation !== this.runGeneration) return;
      try {
        await this.producer.updateParams?.(params);
      } catch (error) {
        this.onError('live surface producer rejected new params', error);
      }
    });
  }

  private reconcile(): void {
    this.lifecycle = this.lifecycle.then(async () => {
      const wantRunning = this.viewers.size > 0 && !this.disposed;
      if (wantRunning && !this.running) {
        const generation = ++this.runGeneration;
        const params = this.effectiveParams();
        this.startedParams = params;
        this.running = true;
        this.pushCodecDemand();
        try {
          await this.producer.start(params, (header, body, still) =>
            this.onFrame(generation, header, body, still),
          );
        } catch (error) {
          this.running = false;
          this.runGeneration += 1;
          this.onError('live surface producer failed to start', error);
          // Close the viewers so their streams end and clients reconnect
          // with backoff, rather than holding a connection to nothing.
          for (const viewer of [...this.viewers]) viewer.close();
        }
      } else if (!wantRunning && this.running) {
        this.running = false;
        this.runGeneration += 1;
        this.clearPending();
        this.lastPublished = null;
        this.lastStill = null;
        this.adaptiveFps = FPS_CEILING;
        try {
          await this.producer.stop();
        } catch (error) {
          this.onError('live surface producer failed to stop', error);
        }
      }
    });
  }

  private clearPending(): void {
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    this.pending = null;
  }

  private onFrame(
    generation: number,
    header: LiveSurfaceFrameHeader,
    body: Uint8Array,
    still?: true,
  ): void {
    if (!this.running || generation !== this.runGeneration) return;
    const valid = parseLiveSurfaceFrameHeader(header);
    if (
      !valid ||
      valid.surfaceId !== this.surfaceId ||
      !(body instanceof Uint8Array) ||
      body.byteLength > LIVE_SURFACE_RECORD_MAX_BODY_BYTES
    ) {
      this.onError('live surface producer emitted an invalid frame; dropped', {
        surfaceId: this.surfaceId,
        seq: (header as { seq?: unknown } | null)?.seq,
      });
      // Ack what it sent, so a producer that waits for acks is not wedged
      // by its own bad frame.
      const seq = (header as { seq?: unknown } | null)?.seq;
      if (typeof seq === 'number' && Number.isSafeInteger(seq))
        this.ackSeq(seq);
      return;
    }
    const frame: HubFrame = {
      header: valid,
      body,
      acked: false,
      arrival: ++this.frameArrival,
    };
    if (valid.codec === 'h264') {
      for (const viewer of this.viewers) {
        if (viewer.codec === 'h264') viewer.offerVideo(frame);
      }
      return;
    }
    if (still) {
      this.publishStill(frame);
      return;
    }
    // Trailing-edge throttle with a single slot: a newer frame supersedes
    // the held one (acking it), and the held frame is published when the
    // interval opens — so the LAST frame of a burst is never lost, which
    // matters because a screencast sends nothing more once a page is still.
    if (this.pending) this.ackOnce(this.pending);
    this.pending = frame;
    const interval = 1000 / this.effectiveParams().maxFps;
    const wait = this.lastPublishedAt + interval - this.now();
    if (wait <= 0) {
      this.publishPending();
    } else if (!this.pendingTimer) {
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        this.publishPending();
      }, wait);
    }
  }

  /**
   * A sharp still of what the viewers already see. It goes only to a viewer
   * whose screen shows more pixels than the live picture has, whose connection
   * isn't saving data, and who has taken everything before it: whoever is
   * behind would wait longer for the next change.
   */
  private publishStill(frame: HubFrame): void {
    frame.acked = true;
    // Something newer is about to go out.
    if (this.pending) return;
    this.lastStill = frame;
    for (const viewer of this.viewers) {
      if (!this.takesStill(viewer) || viewer.slot || viewer.behind) continue;
      viewer.slot = frame;
      viewer.notify();
    }
  }

  private takesStill(viewer: HubViewer): boolean {
    return (
      viewer.stills &&
      viewer.codec === 'image' &&
      viewer.requested.quality > LIVE_SURFACE_SAVING_QUALITY &&
      viewer.requested.maxWidth > (this.lastPublished?.header.width ?? 0) &&
      this.adaptiveFps >= viewer.requested.maxFps
    );
  }

  private publishPending(): void {
    const frame = this.pending;
    this.pending = null;
    if (!frame || !this.running) return;
    this.lastPublishedAt = this.now();
    this.lastPublished = frame;
    this.lastStill = null;
    for (const viewer of this.viewers) {
      if (viewer.codec !== 'image') continue;
      if (viewer.skipFrame === frame) {
        viewer.skipFrame = null;
        continue;
      }
      viewer.skipFrame = null;
      const previous = viewer.slot;
      if (previous && previous !== frame) {
        // Superseded undelivered: this viewer skips it. Latest frame wins.
        this.ackOnce(previous);
        viewer.stats.overwritten += 1;
        if (viewer.busy) viewer.consecutiveSlowOverwrites += 1;
      }
      viewer.slot = frame;
      viewer.notify();
    }
    if (![...this.viewers].some((viewer) => viewer.slot === frame))
      this.ackOnce(frame);
    const imageViewers = [...this.viewers].filter(
      (viewer) => viewer.codec === 'image',
    );
    const allSlow =
      imageViewers.length > 0 &&
      imageViewers.every(
        (viewer) => viewer.consecutiveSlowOverwrites >= this.downgradeAfter,
      );
    if (allSlow) this.downgrade();
    else this.maybeRecover();
  }

  private downgrade(): void {
    const current = Math.min(this.adaptiveFps, this.targetParams().maxFps);
    this.adaptiveFps = Math.max(FPS_FLOOR, Math.floor(current / 2));
    this.lastSlowAt = this.now();
    for (const viewer of this.viewers) viewer.consecutiveSlowOverwrites = 0;
    this.onTargetChanged();
  }

  private maybeRecover(): void {
    if (this.adaptiveFps >= this.targetParams().maxFps) return;
    if (this.now() - this.lastSlowAt < this.recoverAfterMs) return;
    this.adaptiveFps = Math.min(FPS_CEILING, this.adaptiveFps * 2);
    this.lastSlowAt = this.now();
    this.onTargetChanged();
  }
}
