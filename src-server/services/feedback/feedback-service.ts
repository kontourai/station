import { randomUUID } from 'node:crypto';
import type { FeedbackRatingTarget } from '@kontourai/station-contracts/feedback';
/**
 * FeedbackService — message ratings, automated analysis, and behavior guidelines.
 */

import { join } from 'node:path';
import { feedbackOps } from '../../telemetry/metrics.js';
import { createLogger } from '../../utils/logger.js';
import {
  hasFeedbackAnalysis,
  needsFeedbackAnalysis,
  parseFeedbackSummary,
  runFullFeedbackAnalysis,
  runMiniFeedbackAnalysis,
} from './feedback-analysis.js';
import {
  assertFeedbackHistoryCapacity,
  FeedbackEvidenceStore,
} from './feedback-evidence-store.js';
import { feedbackRatingEvidenceDigest } from './feedback-target.js';

const logger = createLogger({ name: 'feedback-service' });

export type RatingValue = 'thumbs_up' | 'thumbs_down';

export interface MessageRating {
  target?: FeedbackRatingTarget;
  id: string;
  agentSlug: string;
  conversationId: string;
  messageIndex: number;
  messagePreview: string;
  rating: RatingValue;
  reason?: string;
  analysis?: string;
  createdAt: string;
  analyzedAt?: string;
}

export interface FeedbackSummary {
  reinforce: string[];
  avoid: string[];
  analyzedCount: number;
  updatedAt: string;
}

export interface FeedbackStore {
  ratings: MessageRating[];
  ratingEvidence?: {
    revision: string;
    record: Omit<MessageRating, 'analysis' | 'analyzedAt'>;
  }[];
  summary: FeedbackSummary | null;
  /** Hash of the full summary prompt; absent on legacy stores. */
  summaryBasis?: string;
  /**
   * Durable analysis epoch, shared by every process using this store (#203).
   * Clear analysis bumps it; an analysis publishes only while it still holds
   * the epoch it started from. Absent on legacy stores, read as 0.
   */
  analysisEpoch?: number;
}

function analysisEpochOf(data: FeedbackStore): number {
  return data.analysisEpoch ?? 0;
}

/**
 * What a summary is computed from: each analyzed rating's identity, verdict
 * and analysis. A summary publishes only while the store still holds this
 * exact input, so a rating re-rated, removed or cleared by another process
 * during the summary call is never misreported by a stale summary (#203).
 */
function summaryInputDigest(data: FeedbackStore): string {
  return JSON.stringify(
    data.ratings
      .filter(hasFeedbackAnalysis)
      .map((rating) => [rating.id, rating.rating, rating.analysis])
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function recordAnalysisComplete(
  summary: FeedbackSummary | null,
  startedAt: number,
): void {
  feedbackOps.add(1, {
    operation: 'analyze-complete',
    reinforceCount: String(summary?.reinforce.length || 0),
    avoidCount: String(summary?.avoid.length || 0),
    durationMs: String(Date.now() - startedAt),
  });
}

/** Publication attempts before an analysis gives way to concurrent writers. */
const ANALYSIS_PUBLISH_ATTEMPTS = 3;

export type AnalyzeCallback = (prompt: string) => Promise<string>;

interface FeedbackDiagnostic {
  isolated: true;
  agentAvailable: boolean;
  syntheticRatingCreated: boolean;
  analysisRan: boolean;
  guidelinesGenerated: boolean;
  guidelinesPreview: string;
}

const ANALYSIS_INTERVAL_MS = 10 * 60 * 1000;
const INITIAL_ANALYSIS_DELAY_MS = 5000;

export class FeedbackService {
  private store: FeedbackEvidenceStore;
  private timer: ReturnType<typeof setInterval> | null = null;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private analyzeFn: AnalyzeCallback | null = null;
  private ownersChat: (conversationId: string) => boolean = () => true;
  private maxReinforce = 25;
  private maxAvoid = 25;
  private lastAnalyzedAt: number | null = null;
  private nextAnalysisAt: number | null = null;
  private analysisGeneration = 0;
  private stopped = false;
  private pendingAnalysis: {
    generation: number;
    promise: Promise<FeedbackSummary | null>;
  } | null = null;
  private pendingDiagnostic: {
    generation: number;
    promise: Promise<FeedbackDiagnostic>;
  } | null = null;
  private analysisTail: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.store = new FeedbackEvidenceStore(
      join(dataDir, 'feedback', 'feedback.json'),
    );
  }

  setAnalyzeCallback(fn: AnalyzeCallback): void {
    if (this.analyzeFn !== fn) this.analysisGeneration += 1;
    this.analyzeFn = fn;
  }

  /**
   * What the owner prefers is learned from their own chats, by a model on
   * their account. A rating of somebody else's chat, from before only the owner
   * could rate, stays stored and is left out of it.
   */
  setOwnersChat(ownersChat: (conversationId: string) => boolean): void {
    this.ownersChat = ownersChat;
  }

  private readOwners(): FeedbackStore {
    return this.ownersOf(this.store.read());
  }

  private ownersOf(data: FeedbackStore): FeedbackStore {
    return {
      ...data,
      ratings: data.ratings.filter(({ conversationId }) => {
        try {
          return this.ownersChat(conversationId);
        } catch {
          // Whose it is can't be told now; the next run asks again.
          return false;
        }
      }),
    };
  }

  rateMessage(
    params: {
      agentSlug: string;
      conversationId: string;
      messageIndex: number;
      messagePreview: string;
      rating: RatingValue;
      reason?: string;
    },
    verifiedTarget?: FeedbackRatingTarget,
  ): MessageRating {
    const data = this.store.read();
    const existing = data.ratings.findIndex(
      (rating) =>
        rating.conversationId === params.conversationId &&
        rating.messageIndex === params.messageIndex,
    );

    const entry: MessageRating = {
      id: existing >= 0 ? data.ratings[existing].id : randomUUID(),
      ...(verifiedTarget ? { target: { ...verifiedTarget } } : {}),
      agentSlug: params.agentSlug,
      conversationId: params.conversationId,
      messageIndex: params.messageIndex,
      messagePreview: params.messagePreview.slice(0, 200),
      rating: params.rating,
      reason: params.reason?.slice(0, 100),
      createdAt:
        existing >= 0
          ? data.ratings[existing].createdAt
          : new Date().toISOString(),
      analysis: undefined,
      analyzedAt: undefined,
    };

    if (existing >= 0) {
      const prior = data.ratings[existing]!;
      if (
        feedbackRatingEvidenceDigest(prior) ===
          feedbackRatingEvidenceDigest(entry) &&
        prior.agentSlug === entry.agentSlug &&
        prior.messagePreview === entry.messagePreview
      )
        return structuredClone(prior);
      const revision = feedbackRatingEvidenceDigest(prior);
      if (revision !== feedbackRatingEvidenceDigest(entry)) {
        const currentRevision = feedbackRatingEvidenceDigest(entry);
        const history = (data.ratingEvidence ?? []).filter(
          (item) =>
            item.record.id !== prior.id || item.revision !== currentRevision,
        );
        if (
          !history.some(
            (item) => item.record.id === prior.id && item.revision === revision,
          )
        ) {
          const {
            analysis: _analysis,
            analyzedAt: _analyzedAt,
            ...raw
          } = prior;
          history.push({ revision, record: raw });
        }
        assertFeedbackHistoryCapacity(history);
        data.ratingEvidence = history;
      }
      data.ratings[existing] = entry;
      data.summary = null;
      data.summaryBasis = undefined;
      this.analysisGeneration += 1;
    } else {
      data.ratings.push(entry);
    }

    this.store.write(data);
    feedbackOps.add(1, {
      operation: 'rate',
      rating: params.rating,
      agent: params.agentSlug,
    });
    return entry;
  }

  removeRating(conversationId: string, messageIndex: number): boolean {
    const data = this.store.read();
    const before = data.ratings.length;
    const withdrawn = new Set(
      data.ratings
        .filter(
          (rating) =>
            rating.conversationId === conversationId &&
            rating.messageIndex === messageIndex,
        )
        .map((rating) => rating.id),
    );
    data.ratingEvidence = data.ratingEvidence?.filter(
      (entry) => !withdrawn.has(entry.record.id),
    );
    data.ratings = data.ratings.filter(
      (rating) =>
        !(
          rating.conversationId === conversationId &&
          rating.messageIndex === messageIndex
        ),
    );
    if (data.ratings.length < before) {
      data.summary = null;
      data.summaryBasis = undefined;
      this.analysisGeneration += 1;
      this.store.write(data);
      return true;
    }
    return false;
  }

  /**
   * Drops every rating given in these chats, with the words it quotes. What
   * was learned from ratings is learned again from the ones that are left.
   * Safe to repeat.
   */
  forget(ids: readonly string[]): void {
    const data = this.store.read();
    const going = ({ conversationId }: { conversationId: string }) =>
      ids.includes(conversationId);
    const history = data.ratingEvidence ?? [];
    if (
      !data.ratings.some(going) &&
      !history.some(({ record }) => going(record))
    )
      return;
    this.analysisGeneration += 1;
    this.store.write({
      ...data,
      ratings: data.ratings.filter((rating) => !going(rating)),
      ...(data.ratingEvidence
        ? { ratingEvidence: history.filter(({ record }) => !going(record)) }
        : {}),
      summary: null,
      summaryBasis: undefined,
      // An analysis that another process has begun still holds the words.
      analysisEpoch: analysisEpochOf(data) + 1,
    });
  }

  captureRatingEvidence(): {
    get(id: string, revision?: string): MessageRating | undefined;
    assertCurrent(): void;
  } {
    const captured = this.store.capture();
    const current = new Map(
      captured.data.ratings.map((record) => [
        record.id,
        structuredClone(record),
      ]),
    );
    const revisions = new Map<string, MessageRating>();
    for (const record of current.values())
      revisions.set(
        JSON.stringify([record.id, feedbackRatingEvidenceDigest(record)]),
        record,
      );
    for (const entry of captured.data.ratingEvidence ?? [])
      if (
        current.has(entry.record.id) &&
        !revisions.has(JSON.stringify([entry.record.id, entry.revision]))
      )
        revisions.set(
          JSON.stringify([entry.record.id, entry.revision]),
          structuredClone(entry.record),
        );
    return {
      get(id, revision) {
        const record = revision
          ? revisions.get(JSON.stringify([id, revision]))
          : current.get(id);
        return record ? structuredClone(record) : undefined;
      },
      assertCurrent: captured.assertCurrent,
    };
  }

  getRatingEvidence(id: string, revision?: string): MessageRating | undefined {
    const captured = this.captureRatingEvidence();
    const record = captured.get(id, revision);
    captured.assertCurrent();
    return record;
  }

  getRatings(): MessageRating[] {
    return this.store
      .read()
      .ratings.map((rating) =>
        !hasFeedbackAnalysis(rating) &&
        (rating.analysis !== undefined || rating.analyzedAt !== undefined)
          ? { ...rating, analysis: undefined, analyzedAt: undefined }
          : rating,
      );
  }

  getSummary(): FeedbackSummary | null {
    const summary = this.store.read().summary;
    return parseFeedbackSummary(summary);
  }

  hasAnalyzeCallback(): boolean {
    return this.analyzeFn !== null;
  }

  setMaxBehaviors(reinforce: number, avoid: number): void {
    const nextReinforce = Number.isFinite(reinforce)
      ? Math.max(1, Math.min(Math.floor(reinforce), 50))
      : 25;
    const nextAvoid = Number.isFinite(avoid)
      ? Math.max(1, Math.min(Math.floor(avoid), 50))
      : 25;
    if (nextReinforce !== this.maxReinforce || nextAvoid !== this.maxAvoid)
      this.analysisGeneration += 1;
    this.maxReinforce = nextReinforce;
    this.maxAvoid = nextAvoid;
  }

  getStatus() {
    const data = this.store.read();
    return {
      lastAnalyzedAt: this.lastAnalyzedAt,
      nextAnalysisAt: this.nextAnalysisAt,
      isAnalyzing:
        this.pendingAnalysis !== null || this.pendingDiagnostic !== null,
      analyzeCallbackAvailable: this.analyzeFn !== null,
      totalRatings: data.ratings.length,
      pendingAnalysis: this.ownersOf(data).ratings.filter(needsFeedbackAnalysis)
        .length,
    };
  }

  getBehaviorGuidelines(): string {
    return this.getBehaviorGuidelinesDetailed()?.text ?? '';
  }

  /**
   * archive#2649: the guidelines string plus the reinforce/avoid counts that
   * describe THAT string, from ONE read of the summary — so the per-turn
   * context-injection receipt cannot report counts from a different summary
   * revision than the text actually injected.
   */
  getBehaviorGuidelinesDetailed(): {
    text: string;
    reinforce: number;
    avoid: number;
  } | null {
    return this.formatBehaviorGuidelines(this.getSummary());
  }

  private formatBehaviorGuidelines(summary: FeedbackSummary | null) {
    if (
      !summary ||
      (summary.reinforce.length === 0 && summary.avoid.length === 0)
    ) {
      return null;
    }

    const reinforce = summary.reinforce
      .map((behavior) => `- ${behavior}`)
      .join('\n');
    const avoid = summary.avoid.map((behavior) => `- ${behavior}`).join('\n');

    return {
      text: `<feedback_profile>
Based on ${summary.analyzedCount} rated responses, the user prefers:

BEHAVIORS TO REINFORCE:
${reinforce || '(none identified yet)'}

BEHAVIORS TO AVOID:
${avoid || '(none identified yet)'}
</feedback_profile>`,
      reinforce: summary.reinforce.length,
      avoid: summary.avoid.length,
    };
  }

  start(): void {
    if (this.initialTimer || this.timer) return;
    this.stopped = false;
    const startedAt = Date.now();
    const intervalAt = startedAt + ANALYSIS_INTERVAL_MS;
    this.nextAnalysisAt = startedAt + INITIAL_ANALYSIS_DELAY_MS;
    const scheduledAnalysis = () => {
      void this.runAnalysisPipeline().catch((error) =>
        logger.debug('Failed to run scheduled feedback analysis', { error }),
      );
    };
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      this.nextAnalysisAt = intervalAt;
      scheduledAnalysis();
    }, INITIAL_ANALYSIS_DELAY_MS);
    this.timer = setInterval(() => {
      this.nextAnalysisAt = Date.now() + ANALYSIS_INTERVAL_MS;
      scheduledAnalysis();
    }, ANALYSIS_INTERVAL_MS);
  }

  stop(): void {
    this.stopped = true;
    this.nextAnalysisAt = null;
    this.analysisGeneration += 1;
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runAnalysisPipeline(): Promise<FeedbackSummary | null> {
    if (!this.analyzeFn || this.stopped) return null;
    const generation = this.analysisGeneration;
    if (this.pendingAnalysis?.generation === generation)
      return this.pendingAnalysis.promise;
    const promise = this.queueAnalysis(() =>
      this.executeAnalysisPipeline(generation),
    );
    this.pendingAnalysis = { generation, promise };
    try {
      return await promise;
    } finally {
      if (this.pendingAnalysis?.promise === promise)
        this.pendingAnalysis = null;
    }
  }

  private queueAnalysis<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.analysisTail.then(operation);
    // Queue admission waits for settlement; each caller still receives its
    // own result or rejection rather than inheriting a previous failure.
    this.analysisTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async diagnoseAnalysis(): Promise<FeedbackDiagnostic> {
    const generation = this.analysisGeneration;
    if (this.pendingDiagnostic?.generation === generation)
      return this.pendingDiagnostic.promise;
    const promise = this.queueAnalysis(
      async (): Promise<FeedbackDiagnostic> => {
        const current = () => {
          if (this.stopped || generation !== this.analysisGeneration)
            throw new Error('Feedback diagnostic was superseded.');
        };
        current();
        const analyze = this.analyzeFn;
        const result: FeedbackDiagnostic = {
          isolated: true,
          agentAvailable: analyze !== null,
          syntheticRatingCreated: false,
          analysisRan: false,
          guidelinesGenerated: false,
          guidelinesPreview: '',
        };
        if (!analyze) return result;
        const sample: FeedbackStore = {
          ratings: [
            {
              id: '_diagnostic:0',
              agentSlug: '_test',
              conversationId: '_diagnostic',
              messageIndex: 0,
              messagePreview:
                'The assistant gave a clear, concise answer with examples.',
              rating: 'thumbs_up',
              createdAt: new Date().toISOString(),
            },
          ],
          summary: null,
        };
        const analyzed = await runMiniFeedbackAnalysis(analyze, sample);
        current();
        const update = await runFullFeedbackAnalysis({
          analyze,
          data: analyzed,
          maxReinforce: this.maxReinforce,
          maxAvoid: this.maxAvoid,
        });
        current();
        const guidelines = this.formatBehaviorGuidelines(
          update?.summary ?? null,
        );
        return {
          ...result,
          syntheticRatingCreated: true,
          analysisRan: true,
          guidelinesGenerated: guidelines !== null,
          guidelinesPreview: guidelines?.text.slice(0, 300) ?? '',
        };
      },
    );
    this.pendingDiagnostic = { generation, promise };
    try {
      return await promise;
    } finally {
      if (this.pendingDiagnostic?.promise === promise)
        this.pendingDiagnostic = null;
    }
  }

  private async executeAnalysisPipeline(
    generation: number,
  ): Promise<FeedbackSummary | null> {
    if (this.stopped || generation !== this.analysisGeneration) return null;
    try {
      feedbackOps.add(1, { operation: 'analyze' });
      const analyzeStart = Date.now();
      // The durable epoch this run belongs to: a clear from any process
      // sharing the store supersedes it, like a same-process generation bump.
      const epoch = analysisEpochOf(this.store.read());
      for (const phase of [this.runMiniAnalysis, this.runFullAnalysis]) {
        const outcome = await phase.call(this, generation, epoch);
        if (outcome === 'superseded' || generation !== this.analysisGeneration)
          return null;
      }
      this.lastAnalyzedAt = Date.now();
      const summary = this.getSummary();
      recordAnalysisComplete(summary, analyzeStart);
      return summary;
    } catch (error) {
      if (generation !== this.analysisGeneration) return null;
      throw error;
    }
  }

  /**
   * Fold analysis results onto the CURRENT store rather than writing back the
   * snapshot the analysis was computed from (archive#2900). An analysis is an LLM
   * round-trip, which is long enough for a user to rate another message;
   * writing the snapshot back discarded that rating with no signal at all,
   * because `JsonFileStore` has no version check and its write is atomic —
   * the result is a well-formed file that is simply missing a rating.
   *
   * Only annotations are folded, and only onto an entry that is still the one
   * that was analyzed: `rateMessage` reuses the id for a re-rated
   * message and clears `analyzedAt`, so matching on id alone would attach a
   * summary of the OLD message content to the NEW rating.
   */
  private foldAnalyzedRatings(
    analyzed: MessageRating[],
    current: FeedbackStore,
  ): FeedbackStore {
    const analyzedById = new Map(analyzed.map((entry) => [entry.id, entry]));
    return {
      ...current,
      ratings: current.ratings.map((entry) => {
        const source = analyzedById.get(entry.id);
        if (
          !source?.analyzedAt ||
          !needsFeedbackAnalysis(entry) ||
          source.rating !== entry.rating ||
          source.messagePreview !== entry.messagePreview ||
          source.reason !== entry.reason
        ) {
          return entry;
        }
        return {
          ...entry,
          analysis: source.analysis,
          analyzedAt: source.analyzedAt,
        };
      }),
    };
  }

  /**
   * Publishes an analysis result onto the CURRENT store, never a snapshot.
   * `apply` sees a fresh capture and returns the next store, or `undefined`
   * to publish nothing. No await separates the capture from the write, so
   * this is atomic against in-process writers; against another process, the
   * capture's file identity is re-checked immediately before the atomic
   * write, and a store changed in between is captured again (#203). A store
   * that keeps changing wins: the analysis publishes nothing. There is no
   * cross-process lock, so a write another process makes after that check
   * and before this rename can still be replaced: the window is narrowed to
   * two synchronous filesystem calls, not closed.
   */
  private publishAnalysis(
    apply: (current: FeedbackStore) => FeedbackStore | undefined,
  ): boolean {
    for (let attempt = 0; attempt < ANALYSIS_PUBLISH_ATTEMPTS; attempt += 1) {
      const captured = this.store.capture();
      const next = apply(captured.data);
      if (!next) return false;
      try {
        captured.assertCurrent();
      } catch {
        continue;
      }
      this.store.write(next);
      return true;
    }
    return false;
  }

  private async runMiniAnalysis(
    generation: number,
    epoch: number,
  ): Promise<'superseded' | 'done'> {
    if (!this.analyzeFn) return 'done';

    const data = this.readOwners();
    if (analysisEpochOf(data) !== epoch) return 'superseded';
    if (!data.ratings.some(needsFeedbackAnalysis)) return 'done';

    const analyzed = await runMiniFeedbackAnalysis(this.analyzeFn, data);
    if (generation !== this.analysisGeneration) return 'superseded';
    let superseded = false;
    this.publishAnalysis((current) => {
      if (analysisEpochOf(current) !== epoch) {
        superseded = true;
        return undefined;
      }
      return this.foldAnalyzedRatings(analyzed.ratings, current);
    });
    return superseded ? 'superseded' : 'done';
  }

  private async runFullAnalysis(
    generation: number,
    epoch: number,
  ): Promise<'superseded' | 'done'> {
    if (!this.analyzeFn) return 'done';

    const data = this.readOwners();
    if (analysisEpochOf(data) !== epoch) return 'superseded';
    const input = summaryInputDigest(data);
    const update = await runFullFeedbackAnalysis({
      analyze: this.analyzeFn,
      data,
      maxReinforce: this.maxReinforce,
      maxAvoid: this.maxAvoid,
    });
    if (!update) return 'done';
    if (generation !== this.analysisGeneration) return 'superseded';
    let superseded = false;
    this.publishAnalysis((current) => {
      if (analysisEpochOf(current) !== epoch) {
        superseded = true;
        return undefined;
      }
      // A partial input change (an analyzed rating re-rated, removed or
      // analyzed differently meanwhile) publishes nothing: the summary would
      // describe ratings the store no longer holds. The next run recomputes.
      if (summaryInputDigest(this.ownersOf(current)) !== input)
        return undefined;
      // Spread the CURRENT store, not `data`: ratings submitted during the
      // analysis above must survive the summary write (archive#2900).
      return { ...current, ...update };
    });
    return superseded ? 'superseded' : 'done';
  }

  clearAnalysis(): void {
    this.analysisGeneration += 1;
    this.lastAnalyzedAt = null;
    const data = this.store.read();
    this.store.write({
      // Every process's in-flight analysis loses its claim to publish.
      analysisEpoch: analysisEpochOf(data) + 1,
      ratingEvidence: data.ratingEvidence,
      ratings: data.ratings.map((rating) => ({
        ...rating,
        analysis: undefined,
        analyzedAt: undefined,
      })),
      summary: null,
      summaryBasis: undefined,
    });
  }
}
