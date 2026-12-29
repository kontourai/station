import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

const temp = trackTempDirs();

vi.mock('../../../telemetry/metrics.js', () => ({
  feedbackOps: { add: vi.fn() },
}));

const { FeedbackService } = await import('../feedback-service.js');

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const ratingInput = {
  agentSlug: 'a',
  conversationId: 'race',
  messageIndex: 0,
  messagePreview: 'unchanged response',
  rating: 'thumbs_up' as const,
  reason: 'clear explanation',
};
const modelReply = (prompt: string, value = 'useful') =>
  prompt.includes('JSON array')
    ? JSON.stringify([{ index: 1, analysis: value }])
    : JSON.stringify({ reinforce: [value], avoid: [] });

describe('FeedbackService', () => {
  let dir: string;
  let svc: InstanceType<typeof FeedbackService>;

  beforeEach(() => {
    dir = temp('feedback-test-');
    svc = new FeedbackService(dir);
  });

  afterEach(() => {
    svc.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  test('rateMessage creates a rating', () => {
    const r = svc.rateMessage({
      agentSlug: 'test',
      conversationId: 'c1',
      messageIndex: 0,
      messagePreview: 'Hello world',
      rating: 'thumbs_up',
    });
    expect(r.rating).toBe('thumbs_up');
    expect(svc.getRatings()).toHaveLength(1);
  });

  test('what the owner prefers is learned from the owner’s chats alone', async () => {
    const read: string[] = [];
    svc.setAnalyzeCallback(async (prompt) => {
      read.push(prompt);
      return modelReply(prompt);
    });
    svc.setOwnersChat((conversationId) => {
      if (conversationId === 'cannot-tell') throw new Error('store is busy');
      return conversationId === 'owners';
    });
    for (const conversationId of ['guests', 'owners', 'cannot-tell'])
      svc.rateMessage({
        ...ratingInput,
        conversationId,
        messagePreview: `from ${conversationId}`,
      });
    await svc.runAnalysisPipeline();
    expect(read.join('\n')).toContain('from owners');
    expect(read.join('\n')).not.toMatch(/from (?:guests|cannot-tell)/);
    // Nobody's rating is lost, and none is said to be still waiting.
    expect(svc.getRatings()).toHaveLength(3);
    expect(svc.getStatus().pendingAnalysis).toBe(0);
    expect(svc.getSummary()?.analyzedCount).toBe(1);
  });

  test('rateMessage upserts on same message', () => {
    svc.rateMessage({
      agentSlug: 'a',
      conversationId: 'c1',
      messageIndex: 0,
      messagePreview: 'x',
      rating: 'thumbs_up',
    });
    svc.rateMessage({
      agentSlug: 'a',
      conversationId: 'c1',
      messageIndex: 0,
      messagePreview: 'x',
      rating: 'thumbs_down',
    });
    const ratings = svc.getRatings();
    expect(ratings).toHaveLength(1);
    expect(ratings[0].rating).toBe('thumbs_down');
  });

  test('removeRating deletes a rating', () => {
    svc.rateMessage({
      agentSlug: 'a',
      conversationId: 'c1',
      messageIndex: 0,
      messagePreview: 'x',
      rating: 'thumbs_up',
    });
    expect(svc.removeRating('c1', 0)).toBe(true);
    expect(svc.getRatings()).toHaveLength(0);
  });

  test('removeRating returns false for missing', () => {
    expect(svc.removeRating('nope', 0)).toBe(false);
  });

  test('getSummary returns null initially', () => {
    expect(svc.getSummary()).toBeNull();
  });

  test('getBehaviorGuidelines returns empty with no summary', () => {
    expect(svc.getBehaviorGuidelines()).toBe('');
  });

  test('status tracks ratings and the analyze callback as they are set', () => {
    expect(svc.hasAnalyzeCallback()).toBe(false);
    expect(svc.getStatus()).toMatchObject({
      totalRatings: 0,
      pendingAnalysis: 0,
      isAnalyzing: false,
      analyzeCallbackAvailable: false,
    });

    svc.rateMessage(ratingInput);
    svc.setAnalyzeCallback(async (prompt) => modelReply(prompt));

    expect(svc.hasAnalyzeCallback()).toBe(true);
    expect(svc.getStatus()).toMatchObject({
      totalRatings: 1,
      pendingAnalysis: 1,
      analyzeCallbackAvailable: true,
    });
  });

  test('clearAnalysis removes a completed analysis and its summary', async () => {
    svc.rateMessage(ratingInput);
    svc.setAnalyzeCallback(async (prompt) => modelReply(prompt));
    await svc.runAnalysisPipeline();
    expect(svc.getRatings()[0]?.analysis).toBe('useful');
    expect(svc.getSummary()?.reinforce).toEqual(['useful']);

    svc.clearAnalysis();

    expect(svc.getRatings()[0]?.analysis).toBeUndefined();
    expect(svc.getRatings()[0]?.analyzedAt).toBeUndefined();
    expect(svc.getSummary()).toBeNull();
    expect(svc.getStatus().pendingAnalysis).toBe(1);
  });

  test.each(['mini', 'full'])(
    'clearAnalysis fences a pending %s response',
    async (phase) => {
      svc.rateMessage(ratingInput);
      const entered = signal();
      const release = signal();
      svc.setAnalyzeCallback(async (prompt) => {
        if (prompt.includes('JSON array') === (phase === 'mini')) {
          entered.resolve();
          await release.promise;
        }
        return modelReply(prompt, 'obsolete');
      });
      const pending = svc.runAnalysisPipeline();
      await entered.promise;
      svc.clearAnalysis();
      release.resolve();
      await pending;
      expect(svc.getSummary()).toBeNull();
      expect(svc.getRatings()[0]?.analysis).toBeUndefined();
      expect(svc.getRatings()[0]?.analyzedAt).toBeUndefined();
    },
  );

  test('stop prevents late publication and a subsequent full model call', async () => {
    svc.rateMessage(ratingInput);
    const entered = signal();
    const release = signal();
    const analyze = vi.fn(async (prompt: string) => {
      entered.resolve();
      await release.promise;
      return modelReply(prompt);
    });
    svc.setAnalyzeCallback(analyze);
    const pending = svc.runAnalysisPipeline();
    await entered.promise;
    svc.stop();
    release.resolve();
    await pending;
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(svc.getRatings()[0]?.analysis).toBeUndefined();
    expect(svc.getSummary()).toBeNull();
  });

  test('a reason-only re-rating cannot inherit analysis of the previous reason', async () => {
    svc.rateMessage(ratingInput);
    const entered = signal();
    const release = signal();
    svc.setAnalyzeCallback(async (prompt) => {
      entered.resolve();
      await release.promise;
      return modelReply(prompt, 'about the previous reason');
    });
    const pending = svc.runAnalysisPipeline();
    await entered.promise;
    svc.rateMessage({ ...ratingInput, reason: 'too terse' });
    release.resolve();
    await pending;
    expect(svc.getRatings()[0]?.reason).toBe('too terse');
    expect(svc.getRatings()[0]?.analysis).toBeUndefined();
    expect(svc.getSummary()).toBeNull();
  });

  test('joins concurrent analysis requests instead of making duplicate model calls', async () => {
    svc.rateMessage(ratingInput);
    const entered = signal();
    const release = signal();
    const analyze = vi.fn(async (prompt: string) => {
      entered.resolve();
      await release.promise;
      return modelReply(prompt);
    });
    svc.setAnalyzeCallback(analyze);
    const first = svc.runAnalysisPipeline();
    await entered.promise;
    const second = svc.runAnalysisPipeline();
    const blockedCalls = analyze.mock.calls.length;
    release.resolve();
    const results = await Promise.all([first, second]);
    expect(blockedCalls).toBe(1);
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(results[0]).toEqual(results[1]);
  });

  test('recomputes changed summary inputs even when the analyzed count is unchanged', async () => {
    svc.rateMessage(ratingInput);
    svc.setAnalyzeCallback(async (prompt) =>
      modelReply(prompt, 'old preference'),
    );
    await svc.runAnalysisPipeline();
    const file = join(dir, 'feedback', 'feedback.json');
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    stored.ratings[0].analysis = 'different restored evidence';
    writeFileSync(file, JSON.stringify(stored));
    svc.stop();
    svc = new FeedbackService(dir);
    const analyze = vi.fn(
      async () => '{"reinforce":["new preference"],"avoid":[]}',
    );
    svc.setAnalyzeCallback(analyze);
    await svc.runAnalysisPipeline();
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(svc.getSummary()?.reinforce).toEqual(['new preference']);
  });

  test('rejects malformed model summaries without persisting a broken profile', async () => {
    svc.rateMessage(ratingInput);
    svc.setAnalyzeCallback(async (prompt) =>
      prompt.includes('JSON array')
        ? modelReply(prompt)
        : '{"reinforce":"not an array","avoid":[]}',
    );
    await expect(svc.runAnalysisPipeline()).rejects.toThrow();
    expect(svc.getSummary()).toBeNull();
    expect(svc.getBehaviorGuidelines()).toBe('');
  });

  test('rejects malformed rating analyses without marking the rating analyzed', async () => {
    svc.rateMessage(ratingInput);
    svc.setAnalyzeCallback(
      async () => '[{"index":1,"analysis":{"invalid":true}}]',
    );
    await expect(svc.runAnalysisPipeline()).rejects.toThrow();
    expect(svc.getRatings()[0]?.analysis).toBeUndefined();
    expect(svc.getStatus().pendingAnalysis).toBe(1);
  });

  test('rejects a reply with no JSON without marking the rating analyzed', async () => {
    svc.rateMessage(ratingInput);
    svc.setAnalyzeCallback(async () => 'I could not rate these responses.');
    await expect(svc.runAnalysisPipeline()).rejects.toThrow(
      /did not return JSON/,
    );
    expect(svc.getRatings()[0]?.analysis).toBeUndefined();
    expect(svc.getStatus().pendingAnalysis).toBe(1);
  });

  test('repeated start owns only one timer pair and stop clears both', () => {
    vi.useFakeTimers();
    svc.start();
    svc.start();
    svc.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('status reports the scheduled tick and clears it when stopped', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    svc.start();
    expect(svc.getStatus().nextAnalysisAt).toBe(startedAt + 5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(svc.getStatus().nextAnalysisAt).toBe(startedAt + 10 * 60 * 1000);
    svc.clearAnalysis();
    expect(svc.getStatus().nextAnalysisAt).toBe(startedAt + 10 * 60 * 1000);
    svc.stop();
    expect(svc.getStatus().nextAnalysisAt).toBeNull();
  });

  test('reuses an unchanged summary without a model call or store rewrite', async () => {
    svc.rateMessage(ratingInput);
    const analyze = vi.fn(async (prompt: string) => modelReply(prompt));
    svc.setAnalyzeCallback(analyze);
    await svc.runAnalysisPipeline();
    const file = join(dir, 'feedback', 'feedback.json');
    const before = statSync(file).ino;
    const bytes = readFileSync(file, 'utf8');
    analyze.mockClear();
    await svc.runAnalysisPipeline();
    expect(analyze).not.toHaveBeenCalled();
    expect(statSync(file).ino).toBe(before);
    expect(readFileSync(file, 'utf8')).toBe(bytes);
    expect(svc.getSummary()?.reinforce).toEqual(['useful']);
  });

  test('a current request runs after a superseded model failure settles', async () => {
    svc.rateMessage(ratingInput);
    const entered = signal();
    const release = signal();
    const oldAnalyze = vi.fn(async () => {
      entered.resolve();
      await release.promise;
      throw new Error('old model failed');
    });
    svc.setAnalyzeCallback(oldAnalyze);
    const old = svc.runAnalysisPipeline();
    await entered.promise;
    svc.clearAnalysis();
    const currentAnalyze = vi.fn(async (prompt: string) =>
      modelReply(prompt, 'current'),
    );
    svc.setAnalyzeCallback(currentAnalyze);
    const current = svc.runAnalysisPipeline();
    expect(currentAnalyze).not.toHaveBeenCalled();
    release.resolve();
    await expect(old).resolves.toBeNull();
    await expect(current).resolves.toMatchObject({ reinforce: ['current'] });
    expect(currentAnalyze).toHaveBeenCalledTimes(2);
    expect(svc.getStatus().isAnalyzing).toBe(false);
  });

  test('does not start queued model work after stop', async () => {
    svc.rateMessage(ratingInput);
    const analyze = vi.fn(async (prompt: string) => modelReply(prompt));
    svc.setAnalyzeCallback(analyze);
    const pending = svc.runAnalysisPipeline();
    svc.stop();
    await expect(pending).resolves.toBeNull();
    expect(analyze).not.toHaveBeenCalled();
  });

  test('hides malformed stored derivatives while keeping their rating pending', () => {
    svc.rateMessage(ratingInput);
    const file = join(dir, 'feedback', 'feedback.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.ratings[0].analysis = { invalid: true };
    data.ratings[0].analyzedAt = new Date().toISOString();
    data.summary = {
      reinforce: 'broken',
      avoid: [],
      analyzedCount: 1,
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(file, JSON.stringify(data));
    svc.stop();
    svc = new FeedbackService(dir);
    expect(svc.getSummary()).toBeNull();
    expect(svc.getBehaviorGuidelines()).toBe('');
    expect(svc.getRatings()[0]?.analysis).toBeUndefined();
    expect(svc.getStatus().pendingAnalysis).toBe(1);
  });

  // archive#2900: analysis reads the store, awaits an LLM round-trip, then writes.
  // Writing the pre-await snapshot back silently discarded any rating
  // submitted during that window.
  test('keeps a rating submitted while analysis is awaiting the model', async () => {
    svc.rateMessage({
      agentSlug: 'a',
      conversationId: 'before',
      messageIndex: 0,
      messagePreview: 'rated before analysis started',
      rating: 'thumbs_up',
    });

    let analyzeCalls = 0;
    let releaseModel: () => void = () => {};
    let modelEntered: () => void = () => {};
    const modelIsRunning = new Promise<void>((resolve) => {
      modelEntered = resolve;
    });

    svc.setAnalyzeCallback(async (prompt: string) => {
      analyzeCalls += 1;
      if (analyzeCalls === 1) {
        modelEntered();
        await new Promise<void>((resolve) => {
          releaseModel = resolve;
        });
      }
      // Mini analysis wants a JSON array; the full pass wants the object form.
      // Returning the wrong shape makes the analysis throw and skip its write,
      // which would make this test pass without exercising the bug at all.
      return prompt.includes('JSON array')
        ? '[{"index":1,"analysis":"clear and concise"}]'
        : '{"reinforce":["be concise"],"avoid":["be vague"]}';
    });

    const analysis = svc.runAnalysisPipeline();
    await modelIsRunning;

    svc.rateMessage({
      agentSlug: 'a',
      conversationId: 'during',
      messageIndex: 0,
      messagePreview: 'rated while the model was thinking',
      rating: 'thumbs_down',
    });

    releaseModel();
    await analysis;

    // The write must actually have happened, or this test proves nothing:
    // a thrown analysis also leaves the concurrent rating intact.
    expect(analyzeCalls).toBeGreaterThan(0);
    expect(svc.getSummary()).not.toBeNull();
    expect(
      svc.getRatings().find((r) => r.conversationId === 'before')?.analyzedAt,
    ).toBeTruthy();

    expect(
      svc
        .getRatings()
        .map((r) => r.conversationId)
        .sort(),
    ).toEqual(['before', 'during']);
  });

  // A re-rate during the window reuses the id and clears analyzedAt; the fold
  // must not attach the previous message's analysis to the new rating.
  test('does not attach a stale analysis to a message re-rated during analysis', async () => {
    svc.rateMessage({
      agentSlug: 'a',
      conversationId: 'c1',
      messageIndex: 0,
      messagePreview: 'original text',
      rating: 'thumbs_up',
    });

    let releaseModel: () => void = () => {};
    let modelEntered: () => void = () => {};
    const modelIsRunning = new Promise<void>((resolve) => {
      modelEntered = resolve;
    });
    let calls = 0;
    svc.setAnalyzeCallback(async (prompt: string) => {
      calls += 1;
      if (calls === 1) {
        modelEntered();
        await new Promise<void>((resolve) => {
          releaseModel = resolve;
        });
      }
      return prompt.includes('JSON array')
        ? '[{"index":1,"analysis":"about the ORIGINAL text"}]'
        : '{"reinforce":[],"avoid":[]}';
    });

    const analysis = svc.runAnalysisPipeline();
    await modelIsRunning;

    svc.rateMessage({
      agentSlug: 'a',
      conversationId: 'c1',
      messageIndex: 0,
      messagePreview: 'edited text, rated again',
      rating: 'thumbs_down',
    });

    releaseModel();
    await analysis;

    const entry = svc.getRatings().find((r) => r.conversationId === 'c1');
    expect(entry?.rating).toBe('thumbs_down');
    expect(entry?.messagePreview).toBe('edited text, rated again');
    expect(entry?.analysis).toBeUndefined();
    expect(entry?.analyzedAt).toBeUndefined();
  });
});

// #203: the in-memory generation belongs to one FeedbackService. Two services
// on one store stand in for two Station processes sharing a home: B's clear,
// re-rate or removal must hold against A's in-flight analysis.
describe('FeedbackService analysis shared across services on one store (#203)', () => {
  let dir: string;
  let a: InstanceType<typeof FeedbackService>;
  let b: InstanceType<typeof FeedbackService>;

  beforeEach(() => {
    dir = temp('feedback-shared-');
    a = new FeedbackService(dir);
    b = new FeedbackService(dir);
  });

  afterEach(() => {
    a.stop();
    b.stop();
  });

  /** Analyzes every pending rating in one reply, then the summary. */
  const replyAll = (prompt: string, value: string) => {
    const count = Number(/<ratings count="(\d+)">/.exec(prompt)?.[1] ?? 0);
    return prompt.includes('JSON array')
      ? JSON.stringify(
          Array.from({ length: count }, (_, index) => ({
            index: index + 1,
            analysis: value,
          })),
        )
      : JSON.stringify({ reinforce: [value], avoid: [] });
  };

  /** A's analyzer pauses on the given phase until released. */
  function pausedAnalyzer(phase: 'mini' | 'full', value = 'stale') {
    const entered = signal();
    const release = signal();
    a.setAnalyzeCallback(async (prompt) => {
      if (prompt.includes('JSON array') === (phase === 'mini')) {
        entered.resolve();
        await release.promise;
      }
      return replyAll(prompt, value);
    });
    return { entered, release };
  }

  test.each(['mini', 'full'] as const)(
    "another service's clear during the %s response is never undone",
    async (phase) => {
      a.rateMessage(ratingInput);
      if (phase === 'full') {
        // The rating is analyzed first, so the paused call is the summary.
        a.setAnalyzeCallback(async (prompt) => modelReply(prompt, 'first'));
        await a.runAnalysisPipeline();
        a.rateMessage({ ...ratingInput, conversationId: 'second' });
      }
      const model = pausedAnalyzer(phase);
      const pending = a.runAnalysisPipeline();
      await model.entered.promise;

      b.clearAnalysis();
      const cleared = readFileSync(join(dir, 'feedback', 'feedback.json'));
      model.release.resolve();

      await expect(pending).resolves.toBeNull();
      expect(readFileSync(join(dir, 'feedback', 'feedback.json'))).toEqual(
        cleared,
      );
      for (const service of [a, b]) {
        expect(service.getSummary()).toBeNull();
        expect(service.getRatings().map((rating) => rating.analysis)).toEqual(
          phase === 'full' ? [undefined, undefined] : [undefined],
        );
      }
      // A clear does not stop analysis for good: the next run starts from the
      // new epoch and publishes.
      a.setAnalyzeCallback(async (prompt) => modelReply(prompt, 'fresh'));
      await a.runAnalysisPipeline();
      expect(b.getSummary()?.reinforce).toEqual(['fresh']);
    },
  );

  test('a summary whose analyzed input changed in another service publishes nothing', async () => {
    a.rateMessage(ratingInput);
    a.rateMessage({ ...ratingInput, conversationId: 'kept' });
    a.setAnalyzeCallback(async (prompt) => replyAll(prompt, 'first'));
    await a.runAnalysisPipeline();
    const prior = b.getSummary();
    expect(prior?.analyzedCount).toBe(2);
    // A new rating forces a fresh summary; pause A on it.
    a.rateMessage({ ...ratingInput, conversationId: 'third' });
    const model = pausedAnalyzer('full', 'stale');
    const pending = a.runAnalysisPipeline();
    await model.entered.promise;

    // B withdraws one rating the paused summary was computed from.
    expect(b.removeRating('kept', 0)).toBe(true);
    model.release.resolve();
    await pending;

    expect(b.getSummary()).toBeNull();
    expect(
      b
        .getRatings()
        .map((rating) => rating.conversationId)
        .sort(),
    ).toEqual(['race', 'third']);
  });

  test('a rating another service adds during the summary keeps the summary and the rating', async () => {
    a.rateMessage(ratingInput);
    const model = pausedAnalyzer('full', 'current');
    const pending = a.runAnalysisPipeline();
    await model.entered.promise;

    b.rateMessage({ ...ratingInput, conversationId: 'during' });
    model.release.resolve();
    await pending;

    expect(b.getSummary()?.reinforce).toEqual(['current']);
    const during = b
      .getRatings()
      .find((rating) => rating.conversationId === 'during');
    expect(during).toBeDefined();
    expect(during?.analyzedAt).toBeUndefined();
  });

  test('a legacy store without an epoch reads as epoch 0 and gains one on clear', () => {
    a.rateMessage(ratingInput);
    const file = join(dir, 'feedback', 'feedback.json');
    expect(
      JSON.parse(readFileSync(file, 'utf8')).analysisEpoch,
    ).toBeUndefined();
    b.clearAnalysis();
    expect(JSON.parse(readFileSync(file, 'utf8')).analysisEpoch).toBe(1);
    a.clearAnalysis();
    expect(JSON.parse(readFileSync(file, 'utf8')).analysisEpoch).toBe(2);
  });

  test('a malformed epoch makes the store unavailable rather than resetting it', () => {
    a.rateMessage(ratingInput);
    const file = join(dir, 'feedback', 'feedback.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...data, analysisEpoch: -1 }), {
      mode: 0o600,
    });
    expect(() => b.getRatings()).toThrow('Feedback evidence is unavailable');
  });
});

test('raw rating revisions remain inspectable across edits, exclude analysis/position, and explicit deletion withdraws all versions without revival', async () => {
  const root = temp('feedback-history-');
  const service = new FeedbackService(root);
  const { feedbackRatingEvidenceDigest } = await import(
    '../feedback-target.js'
  );
  const input = {
    ...ratingInput,
    conversationId: 'history',
    reason: 'Original reason',
  };
  const first = service.rateMessage(input);
  const revision = feedbackRatingEvidenceDigest(first);
  service.rateMessage({ ...input, reason: 'Changed reason' });
  expect(service.getRatingEvidence(first.id, revision)?.reason).toBe(
    'Original reason',
  );
  expect(
    feedbackRatingEvidenceDigest({
      ...first,
      analysis: 'derived',
      analyzedAt: 'later',
      messageIndex: 999,
    }),
  ).toBe(revision);
  service.clearAnalysis();
  expect(service.getRatingEvidence(first.id, revision)?.reason).toBe(
    'Original reason',
  );
  service.removeRating(input.conversationId, input.messageIndex);
  expect(service.getRatingEvidence(first.id, revision)).toBeUndefined();
  const next = service.rateMessage(input);
  expect(next.id).not.toBe(first.id);
  expect(service.getRatingEvidence(first.id, revision)).toBeUndefined();
  service.stop();
  rmSync(root, { recursive: true, force: true });
});

test('history capacity refuses without eviction, corruption never resets, and missing primary never recovers deleted evidence', async () => {
  const root = temp('feedback-capacity-');
  const service = new FeedbackService(root);
  const { feedbackRatingEvidenceDigest } = await import(
    '../feedback-target.js'
  );
  const first = service.rateMessage(ratingInput);
  const file = join(root, 'feedback', 'feedback.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.ratingEvidence = Array.from({ length: 1024 }, (_, index) => {
    const record = { ...first, reason: `Revision ${index}` };
    return { revision: feedbackRatingEvidenceDigest(record), record };
  });
  writeFileSync(file, JSON.stringify(data));
  const before = readFileSync(file, 'utf8');
  expect(() =>
    service.rateMessage({ ...ratingInput, reason: 'Overflow' }),
  ).toThrow('Feedback history is full');
  expect(readFileSync(file, 'utf8')).toBe(before);
  service.removeRating(first.conversationId, first.messageIndex);
  expect(service.getRatingEvidence(first.id)).toBeUndefined();
  writeFileSync(`${file}.previous`, before);
  rmSync(file);
  expect(service.getRatingEvidence(first.id)).toBeUndefined();
  writeFileSync(file, '{broken');
  expect(() => service.rateMessage(ratingInput)).toThrow(
    'Feedback evidence is unavailable',
  );
  expect(readFileSync(file, 'utf8')).toBe('{broken');
  service.stop();
  rmSync(root, { recursive: true, force: true });
});

test('unchanged raw facts neither add history nor rewrite, and safe legacy0644 is read before private explicit write', async () => {
  const root = temp('feedback-legacy-');
  const service = new FeedbackService(root);
  const first = service.rateMessage(ratingInput);
  const file = join(root, 'feedback', 'feedback.json');
  const before = statSync(file).ino;
  service.rateMessage(ratingInput);
  expect(statSync(file).ino).toBe(before);
  const { chmodSync } = await import('node:fs');
  chmodSync(file, 0o644);
  expect(service.getRatings()[0]?.id).toBe(first.id);
  expect(statSync(file).mode & 0o777).toBe(0o644);
  service.rateMessage({ ...ratingInput, reason: 'Explicit edit' });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  service.stop();
  rmSync(root, { recursive: true, force: true });
});

test('the retained-history byte budget refuses a new revision before writing even below the record limit', async () => {
  const root = temp('feedback-byte-limit-');
  const service = new FeedbackService(root);
  const { feedbackRatingEvidenceDigest } = await import(
    '../feedback-target.js'
  );
  const wide = { ...ratingInput, conversationId: 'c'.repeat(32768) };
  const first = service.rateMessage(wide);
  const file = join(root, 'feedback', 'feedback.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.ratingEvidence = Array.from({ length: 63 }, (_, index) => {
    const record = { ...first, reason: `Old ${index}` };
    return { revision: feedbackRatingEvidenceDigest(record), record };
  });
  writeFileSync(file, JSON.stringify(data));
  const before = readFileSync(file, 'utf8');
  expect(() =>
    service.rateMessage({ ...wide, reason: 'One more revision' }),
  ).toThrow('Feedback history is full');
  expect(readFileSync(file, 'utf8')).toBe(before);
  service.stop();
  rmSync(root, { recursive: true, force: true });
});

test('request-local evidence capture parses once and refuses changed, deleted, or newly appearing primary evidence', async () => {
  const root = temp('feedback-capture-');
  const service = new FeedbackService(root);
  const absent = service.captureRatingEvidence();
  absent.assertCurrent();
  const first = service.rateMessage(ratingInput);
  expect(() => absent.assertCurrent()).toThrow();
  const captured = service.captureRatingEvidence();
  expect(captured.get(first.id)?.id).toBe(first.id);
  const read = captured.get(first.id)!;
  read.reason = 'Caller mutation';
  expect(captured.get(first.id)?.reason).toBe(ratingInput.reason);
  service.rateMessage({ ...ratingInput, reason: 'Changed' });
  expect(() => captured.assertCurrent()).toThrow();
  const beforeDelete = service.captureRatingEvidence();
  service.removeRating(first.conversationId, first.messageIndex);
  expect(() => beforeDelete.assertCurrent()).toThrow();
  expect(service.captureRatingEvidence().get(first.id)).toBeUndefined();
  service.stop();
  rmSync(root, { recursive: true, force: true });
});

test('a deleted chat takes its ratings and their words along, and no other chat’s', () => {
  const root = temp('feedback-forget-');
  const service = new FeedbackService(root);
  const file = () =>
    readFileSync(join(root, 'feedback', 'feedback.json'), 'utf8');
  for (const conversationId of ['going', 'staying'])
    service.rateMessage({
      ...ratingInput,
      conversationId,
      messagePreview: `preview of ${conversationId}`,
      reason: `reason in ${conversationId}`,
    });
  // Rated again: the earlier words are in the history.
  service.rateMessage({
    ...ratingInput,
    conversationId: 'going',
    messagePreview: 'preview of going',
    reason: 'going, second reason',
  });
  expect(file()).toContain('going');
  service.forget(['going']);
  expect(file()).not.toContain('going');
  expect(service.getRatings().map((rating) => rating.reason)).toEqual([
    'reason in staying',
  ]);
  const before = file();
  service.forget(['going', 'never rated']);
  expect(file()).toBe(before);
  service.stop();
});
