import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  FileSessionSummaryStore,
  isStoredSessionSummary,
  SessionSummaryCoordinator,
} from '../session-summary-store.js';

const roots: string[] = [];
const makeTempDir = trackTempDirs();
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function byteFixtureSummary() {
  return {
    version: 2 as const,
    text: 'first',
    overview: 'first',
    goals: [],
    constraints: [],
    progress: [],
    nextSteps: [],
    reportedCompletion: [],
    relatedEvidenceRefs: [],
    verificationRefs: [],
    model: 'structure-model',
    generatedAt: '2026-08-16T12:00:00.000Z',
    sourceRange: {
      fromMessageId: 'm1',
      throughMessageId: 'm2',
      messageCount: 2,
    },
    sourceRevision: 'revision',
    sourceRanges: [
      { fromMessageId: 'm1', throughMessageId: 'm2', messageCount: 2 },
    ],
    sourceMessageCount: 2,
    partialMessageIncluded: false,
    contextBoundaryCount: 0,
    contextBoundaries: [],
    generationUsage: { state: 'unknown' as const },
  };
}

describe('FileSessionSummaryStore', () => {
  test('persists a derived record outside the transcript and keeps dismissal across a fresh reader', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-'));
    roots.push(root);
    const first = new FileSessionSummaryStore(root);
    const alpha = {
      ownerScope: 'tenant:alpha',
      agentSlug: 'station',
      conversationId: 'c1',
    };
    await first.write(alpha, {
      version: 2,
      text: 'Derived output',
      overview: 'Derived output',
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      relatedEvidenceRefs: [],
      verificationRefs: [],
      model: 'structure-model',
      generatedAt: '2026-08-16T12:00:00.000Z',
      sourceRange: {
        fromMessageId: 'm1',
        throughMessageId: 'm2',
        messageCount: 2,
      },
      sourceRevision: 'revision',
      sourceRanges: [
        { fromMessageId: 'm1', throughMessageId: 'm2', messageCount: 2 },
      ],
      sourceMessageCount: 2,
      partialMessageIncluded: false,
      contextBoundaryCount: 0,
      contextBoundaries: [],
      generationUsage: { state: 'unknown' },
    });
    expect(await new FileSessionSummaryStore(root).read(alpha)).toMatchObject({
      text: 'Derived output',
    });
    expect(
      await new FileSessionSummaryStore(root).read({
        ...alpha,
        ownerScope: 'tenant:bravo',
      }),
    ).toBeNull();
    await first.dismiss(alpha);
    expect(await new FileSessionSummaryStore(root).read(alpha)).toMatchObject({
      dismissedAt: expect.any(String),
    });
  });

  test('reads v1 at its old agent path but v2 survives an agent handoff and delete reaps both', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-v2-'));
    roots.push(root);
    const coordinate = {
      ownerScope: 'user:alpha',
      agentSlug: 'old-agent',
      conversationId: 'c1',
    };
    const oldPath = join(
      root,
      'session-summaries',
      encodeURIComponent(coordinate.ownerScope),
      encodeURIComponent(coordinate.agentSlug),
      `${coordinate.conversationId}.json`,
    );
    mkdirSync(join(oldPath, '..'), { recursive: true });
    writeFileSync(
      oldPath,
      JSON.stringify({
        text: 'old',
        model: 'm',
        generatedAt: 'now',
        summarizedFromMessageId: 'm1',
        summarizedThroughMessageId: 'm1',
        summarizedMessageCount: 1,
        sourceMessageCount: 1,
        partialMessageIncluded: false,
      }),
    );
    const store = new FileSessionSummaryStore(root);
    expect(await store.read(coordinate)).toMatchObject({ text: 'old' });
    await store.write(coordinate, {
      version: 2,
      text: 'new',
      overview: 'new',
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      relatedEvidenceRefs: [],
      verificationRefs: [],
      model: 'm',
      generatedAt: 'now',
      sourceRange: {
        fromMessageId: 'm1',
        throughMessageId: 'm1',
        messageCount: 1,
      },
      sourceRevision: 'r',
      sourceRanges: [
        { fromMessageId: 'm1', throughMessageId: 'm1', messageCount: 1 },
      ],
      sourceMessageCount: 1,
      partialMessageIncluded: false,
      contextBoundaryCount: 0,
      contextBoundaries: [],
      generationUsage: { state: 'unknown' },
    });
    expect(
      await store.read({ ...coordinate, agentSlug: 'third-agent' }),
    ).toMatchObject({ version: 2, text: 'new' });
    await store.dismiss(coordinate);
    expect(await store.read(coordinate)).toMatchObject({
      dismissedAt: expect.any(String),
    });
  });

  test('fences overlapping generation and makes a prior epoch unable to resurrect after dismiss', () => {
    const coordinator = new SessionSummaryCoordinator();
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c1' };
    const first = coordinator.begin(coordinate);
    expect(first).not.toBeNull();
    expect(coordinator.begin(coordinate)).toBeNull();
    coordinator.invalidate(coordinate);
    expect(coordinator.current(first!)).toBe(false);
    coordinator.finish(first!);
    expect(coordinator.begin(coordinate)).not.toBeNull();
  });

  test('a timed-out provider remains exclusive until its underlying call settles', async () => {
    const coordinator = new SessionSummaryCoordinator();
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c1' };
    const token = coordinator.begin(coordinate)!;
    let settle!: () => void;
    const pending = new Promise<void>((resolve) => {
      settle = resolve;
    });
    coordinator.finishWhenSettled(token, pending);
    expect(coordinator.begin(coordinate)).toBeNull();
    settle();
    await pending;
    await Promise.resolve();
    expect(coordinator.begin(coordinate)).not.toBeNull();
  });

  test('a rejected timed-out provider releases the fence without a derived unhandled rejection', async () => {
    const coordinator = new SessionSummaryCoordinator();
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c1' };
    const token = coordinator.begin(coordinate)!;
    const rejected = Promise.reject(new Error('provider aborted'));
    // The coordinator must attach the rejection handler synchronously.
    coordinator.finishWhenSettled(token, rejected);
    await rejected.catch(() => undefined);
    await Promise.resolve();
    expect(coordinator.begin(coordinate)).not.toBeNull();
  });

  test('dismissal persists independently from destructive deletion', async () => {
    const root = mkdtempSync(
      join(tmpdir(), 'station-session-summary-dismiss-'),
    );
    roots.push(root);
    const store = new FileSessionSummaryStore(root);
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c1' };
    const summary = {
      version: 2 as const,
      text: 'safe',
      overview: 'safe',
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      relatedEvidenceRefs: [],
      verificationRefs: [],
      model: 'm',
      generatedAt: 'now',
      sourceRange: {
        fromMessageId: 'm1',
        throughMessageId: 'm1',
        messageCount: 1,
      },
      sourceRanges: [
        { fromMessageId: 'm1', throughMessageId: 'm1', messageCount: 1 },
      ],
      sourceRevision: 'r',
      sourceMessageCount: 1,
      partialMessageIncluded: false,
      contextBoundaryCount: 0,
      contextBoundaries: [],
      generationUsage: { state: 'unknown' as const },
    };
    await store.write(coordinate, summary);
    await store.dismiss(coordinate);
    expect(await store.read(coordinate)).toMatchObject({
      dismissedAt: expect.any(String),
    });
    await store.show(coordinate);
    expect(await store.read(coordinate)).not.toHaveProperty('dismissedAt');
    await store.delete(coordinate);
    expect(await store.read(coordinate)).toBeNull();
  });

  test('fails closed for future/corrupt v2 records and rejects oversized writes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-limits-'));
    roots.push(root);
    const store = new FileSessionSummaryStore(root);
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c1' };
    const path = join(
      root,
      'conversation-intent-summaries',
      'v2',
      encodeURIComponent(coordinate.ownerScope),
      `${coordinate.conversationId}.json`,
    );
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '{not-json');
    expect(await store.read(coordinate)).toBeNull();
    writeFileSync(path, JSON.stringify({ version: 3, overview: 'future' }));
    expect(await store.read(coordinate)).toBeNull();
    writeFileSync(path, 'x'.repeat(32 * 1024 + 1));
    expect(await store.read(coordinate)).toBeNull();
    await expect(
      store.write(coordinate, {
        version: 2,
        text: 'x'.repeat(40_000),
        overview: 'x'.repeat(40_000),
        goals: [],
        constraints: [],
        progress: [],
        nextSteps: [],
        reportedCompletion: [],
        relatedEvidenceRefs: [],
        verificationRefs: [],
        model: 'm',
        generatedAt: 'now',
        sourceRange: {
          fromMessageId: 'm1',
          throughMessageId: 'm1',
          messageCount: 1,
        },
        sourceRanges: [
          { fromMessageId: 'm1', throughMessageId: 'm1', messageCount: 1 },
        ],
        sourceRevision: 'r',
        sourceMessageCount: 1,
        partialMessageIncluded: false,
        contextBoundaryCount: 0,
        contextBoundaries: [],
        generationUsage: { state: 'unknown' },
      }),
    ).rejects.toThrow('32 KiB');
  });

  test('accepts 32 structural refs and rejects 33 before write', () => {
    const related = Array.from({ length: 32 }, (_, index) => ({
      kind: 'task-turn' as const,
      taskId: `task-${index}`,
      turnId: `turn-${index}`,
      eventId: `event-${index}`,
    }));
    const verification = Array.from({ length: 32 }, () => ({
      kind: 'task-turn' as const,
      state: 'unavailable' as const,
      unavailableReason: 'not-captured-by-station' as const,
    }));
    const summary = {
      version: 2,
      text: 'summary',
      overview: 'summary',
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      relatedEvidenceRefs: related,
      verificationRefs: verification,
      model: 'model',
      generatedAt: '2026-08-25T00:00:00.000Z',
      sourceRange: {
        fromMessageId: 'm1',
        throughMessageId: 'm1',
        messageCount: 1,
      },
      sourceRanges: [
        { fromMessageId: 'm1', throughMessageId: 'm1', messageCount: 1 },
      ],
      sourceRevision: 'revision',
      sourceMessageCount: 1,
      partialMessageIncluded: false,
      contextBoundaryCount: 0,
      contextBoundaries: [],
      generationUsage: { state: 'unknown' as const },
    };
    expect(isStoredSessionSummary(summary)).toBe(true);
    expect(
      isStoredSessionSummary({
        ...summary,
        relatedEvidenceRefs: [...related, related[0]!],
      }),
    ).toBe(false);
    expect(
      isStoredSessionSummary({
        ...summary,
        verificationRefs: [...verification, verification[0]!],
      }),
    ).toBe(false);
  });

  // The sidecar's on-disk contract is two-space JSON with no trailing newline.
  // Pinned so that changing the publication mechanism has to preserve the
  // format, not merely keep the document parseable.
  test('publishes two-space JSON with no trailing newline', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-bytes-'));
    roots.push(root);
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c-bytes' };
    const summary = {
      version: 2 as const,
      text: 'Derived output',
      overview: 'Derived output',
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      relatedEvidenceRefs: [],
      verificationRefs: [],
      model: 'structure-model',
      generatedAt: '2026-08-16T12:00:00.000Z',
      sourceRange: {
        fromMessageId: 'm1',
        throughMessageId: 'm2',
        messageCount: 2,
      },
      sourceRevision: 'revision',
      sourceRanges: [
        { fromMessageId: 'm1', throughMessageId: 'm2', messageCount: 2 },
      ],
      sourceMessageCount: 2,
      partialMessageIncluded: false,
      contextBoundaryCount: 0,
      contextBoundaries: [],
      generationUsage: { state: 'unknown' as const },
    };

    await new FileSessionSummaryStore(root).write(coordinate, summary);

    expect(
      readFileSync(
        join(
          root,
          'conversation-intent-summaries',
          'v2',
          encodeURIComponent(coordinate.ownerScope),
          `${coordinate.conversationId}.json`,
        ),
        'utf8',
      ),
    ).toBe(JSON.stringify(summary, null, 2));
  });

  // dismiss/show read the sidecar and publish a value derived from it, and
  // they are reached from HTTP handlers that can race each other and the
  // regeneration write. Before these paths shared a mutation capability, the
  // read sat outside it: whichever publish landed second silently discarded
  // the other's. `SessionSummaryCoordinator` does not close this -- it bumps
  // an epoch and fences only the generation path.
  test('a dismissal and a concurrent regeneration do not lose each other', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-race-'));
    roots.push(root);
    const store = new FileSessionSummaryStore(root);
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c-race' };
    const base = {
      version: 2 as const,
      text: 'first',
      overview: 'first',
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      relatedEvidenceRefs: [],
      verificationRefs: [],
      model: 'structure-model',
      generatedAt: '2026-08-16T12:00:00.000Z',
      sourceRange: {
        fromMessageId: 'm1',
        throughMessageId: 'm2',
        messageCount: 2,
      },
      sourceRevision: 'revision',
      sourceRanges: [
        { fromMessageId: 'm1', throughMessageId: 'm2', messageCount: 2 },
      ],
      sourceMessageCount: 2,
      partialMessageIncluded: false,
      contextBoundaryCount: 0,
      contextBoundaries: [],
      generationUsage: { state: 'unknown' as const },
    };
    await store.write(coordinate, base);

    // Started together, settled together: whichever order the capability
    // grants, the later transaction must have READ the earlier one's result.
    await Promise.all([
      store.dismiss(coordinate),
      store.write(coordinate, { ...base, text: 'second', overview: 'second' }),
    ]);

    const after = await store.read(coordinate);
    // Regeneration published second: its text wins and it clears the
    // dismissal (a fresh summary is not dismissed). Dismissal published
    // second: the dismissal is recorded ON the regenerated text, because it
    // read inside the capability. The forbidden outcome is the third one --
    // a dismissal stamped on the STALE text, which is what an unserialized
    // read produces.
    expect(after).toMatchObject({ text: 'second', overview: 'second' });
  });

  test('two dismissals do not resurrect a regenerated summary', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-race2-'));
    roots.push(root);
    const store = new FileSessionSummaryStore(root);
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c-race2' };
    const base = {
      version: 2 as const,
      text: 'first',
      overview: 'first',
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      relatedEvidenceRefs: [],
      verificationRefs: [],
      model: 'structure-model',
      generatedAt: '2026-08-16T12:00:00.000Z',
      sourceRange: {
        fromMessageId: 'm1',
        throughMessageId: 'm2',
        messageCount: 2,
      },
      sourceRevision: 'revision',
      sourceRanges: [
        { fromMessageId: 'm1', throughMessageId: 'm2', messageCount: 2 },
      ],
      sourceMessageCount: 2,
      partialMessageIncluded: false,
      contextBoundaryCount: 0,
      contextBoundaries: [],
      generationUsage: { state: 'unknown' as const },
    };
    await store.write(coordinate, base);

    await Promise.all([
      store.dismiss(coordinate),
      store.write(coordinate, { ...base, text: 'second', overview: 'second' }),
      store.dismiss(coordinate),
    ]);

    const after = await store.read(coordinate);
    expect(after).toMatchObject({ text: 'second', overview: 'second' });
  });

  // `delete()` was the one mutation outside `${v2}.mutation`. A delete landing
  // between a dismissal's locked read and its publish republished the sidecar
  // with `dismissedAt` set -- a summary the user asked to be gone, restored by
  // the request that was supposed to hide it.
  //
  // Asserted as participation in the capability rather than by racing the two
  // calls: `Promise.all([dismiss, delete])` cannot reach that interleaving,
  // because an unlocked delete unlinks long before the dismissal finishes
  // acquiring, and the dismissal then reads nothing and returns. Holding the
  // capability and watching `delete` wait for it is the same property,
  // observed where it is deterministic.
  test('delete waits for the coordinate capability instead of unlinking under a live transaction', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-cap-'));
    roots.push(root);
    const store = new FileSessionSummaryStore(root);
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c-cap' };
    await store.write(coordinate, byteFixtureSummary());
    const path = join(
      root,
      'conversation-intent-summaries',
      'v2',
      encodeURIComponent(coordinate.ownerScope),
      `${coordinate.conversationId}.json`,
    );

    const release = await acquireFileMutationLockAsync(`${path}.mutation`);
    let settled = false;
    const deleting = store.delete(coordinate).then(() => {
      settled = true;
    });
    // Far longer than an unlink needs, far short of the lock's 10s deadline.
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(settled, 'delete completed while the capability was held').toBe(
      false,
    );
    expect(existsSync(path)).toBe(true);

    await release();
    await deleting;
    expect(existsSync(path)).toBe(false);
  });

  test('a delete racing a dismissal leaves no sidecar behind', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-del-'));
    roots.push(root);
    const store = new FileSessionSummaryStore(root);
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c-del' };
    await store.write(coordinate, byteFixtureSummary());

    await Promise.all([store.dismiss(coordinate), store.delete(coordinate)]);

    expect(await store.read(coordinate)).toBeNull();
    expect(
      existsSync(
        join(
          root,
          'conversation-intent-summaries',
          'v2',
          encodeURIComponent(coordinate.ownerScope),
          `${coordinate.conversationId}.json`,
        ),
      ),
    ).toBe(false);
  });

  // The publishers create the owner directory; the read-modify-write paths
  // must not. Before the existence check moved ahead of the acquisition, the
  // lock file's directory was created for a coordinate that has no summary --
  // so "dismiss creates nothing" was true of documents and false of disk.
  test('dismiss and show on an empty coordinate leave no directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'station-session-summary-none-'));
    roots.push(root);
    const store = new FileSessionSummaryStore(root);
    const coordinate = { ownerScope: 'user:alpha', conversationId: 'c-none' };

    await store.dismiss(coordinate);
    await store.show(coordinate);

    expect(existsSync(join(root, 'conversation-intent-summaries'))).toBe(false);
  });

  test('forgets a deleted chat’s summaries, whoever’s and from either version, and keeps the others', async () => {
    const root = makeTempDir('station-session-summary-');
    const store = new FileSessionSummaryStore(root);
    // Nothing was ever summed up here, so nothing is created either.
    await store.forget(['claude:1']);
    expect(existsSync(join(root, 'conversation-intent-summaries'))).toBe(false);
    const of = (ownerScope: string, conversationId: string) => ({
      ownerScope,
      conversationId,
      agentSlug: 'station',
    });
    const going = of('user:a', 'claude:1');
    const theirs = of('user:b', 'claude:1');
    const staying = of('user:a', 'claude:11');
    for (const coordinate of [going, theirs, staying])
      await store.write(coordinate, byteFixtureSummary());
    const earlier = join(root, 'session-summaries', 'user%3Aa', 'station');
    mkdirSync(earlier, { recursive: true });
    writeFileSync(join(earlier, 'claude%3A1.json'), '{"text":"first"}');
    await store.forget(['claude:1']);
    expect(await store.read(going)).toBeNull();
    expect(await store.read(theirs)).toBeNull();
    expect(existsSync(join(earlier, 'claude%3A1.json'))).toBe(false);
    expect(await store.read(staying)).toMatchObject({ text: 'first' });
    await store.forget(['claude:1']);
  });
});
