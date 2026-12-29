import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KnowledgeStoreAdapter } from '@kontourai/station-contracts/knowledge-store';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import { SqliteVecIndexProvider } from '../../knowledge-index/sqlite-vec-index-provider.js';
import { KnowledgeStoreProvider } from '../knowledge-store-provider.js';
import { MemoryDeletionCleanup } from '../memory-deletion-cleanup.js';
import { MEMORY_CLAIM_CATEGORY } from '../memory-envelope.js';
import { MemoryReviewService } from '../memory-review.js';
import { MemoryRootManager } from '../memory-root.js';
import { claim, envelope, OWNER } from './memory-claim-fixtures.js';

const makeTempDir = trackTempDirs();
const owner = sessionReadAuthorityFromRequest(OWNER, undefined, undefined);
const current = () => {};
const WORD = 'quokkalighthouse';

// Windows keeps a folder with an open file in it.
const opened: SqliteVecIndexProvider[] = [];
afterEach(() => {
  for (const index of opened.splice(0)) index.close();
  vi.unstubAllEnvs();
});

/** Every file of the home that holds `word`, in it or in its name. */
const holding = (home: string, word: string) =>
  readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => path.includes(word) || readFileSync(path).includes(word))
    .map((path) => path.slice(home.length + 1));

async function setup() {
  const home = makeTempDir('station-memory-deletion-');
  vi.stubEnv('STATION_HOME', home);
  /** As the runtime puts them together, for one run of Station. */
  const start = (previewOn = true) => {
    const persistence = new FileStorageAdapter(home);
    const store = new KnowledgeStoreProvider(persistence);
    const manager = new MemoryRootManager(
      store,
      persistence,
      home,
      () => previewOn,
    );
    const review = new MemoryReviewService({ manager, home });
    const index = new SqliteVecIndexProvider({
      dbPath: join(home, 'knowledge-index', 'index.db'),
    });
    opened.push(index);
    const report = vi.fn();
    const cleanup = new MemoryDeletionCleanup({
      manager,
      review,
      index,
      report,
    });
    return { store, manager, review, index, cleanup, report };
  };
  const station = start();
  const root = await station.manager.ensureRoot(owner, current);
  let requests = 0;
  /** Proposed, accepted by the owner and in the search index. */
  const remember = async (subject: string, word: string) => {
    const memory = claim({
      subject,
      property: 'opens',
      value: `${word} at six`,
      excerpt: `${word} opens at six`,
    });
    const id = await station.manager.propose(
      owner,
      root,
      current,
      {
        type: 'raw',
        title: `${word} opens`,
        body: envelope(memory),
        category: MEMORY_CLAIM_CATEGORY,
        provenance: { agent: 'dream' },
      },
      { agent: 'dream', proposal: `${word} was said` },
      'agent:dream',
      `request-${++requests}`,
    );
    const recordId = await station.manager.applyCreate(
      owner,
      root,
      current,
      id,
    );
    return { id, recordId };
  };
  const embedder = {
    id: 'test',
    dimensions: () => 4,
    embed: async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3, 0.4]),
  };
  const rebuild = (embed = embedder.embed) =>
    station.index.rebuildRoot(root.id, {
      store: station.store,
      embedder: { ...embedder, embed } as never,
      withRootRevision: <T>(
        use: (adapter: KnowledgeStoreAdapter) => Promise<T>,
      ) => station.store.withRootRevision!(root, use),
    });
  const indexed = async () =>
    (await station.index.search([0.1, 0.2, 0.3, 0.4], { topK: 10 })).map(
      ({ recordId }) => recordId,
    );
  return { home, start, station, root, remember, rebuild, indexed };
}

test('a deleted memory is in no file any more, and the others stay', async () => {
  const f = await setup();
  const { manager, cleanup } = f.station;
  const gone = await f.remember('Lighthouse', WORD);
  const kept = await f.remember('Harbour', 'wombatharbour');
  await f.rebuild();
  expect(await f.indexed()).toHaveLength(2);
  const preview = await manager.previewDeletion(
    owner,
    f.root,
    current,
    gone.id,
  );
  expect(preview).toMatchObject({
    title: `${WORD} opens`,
    alsoDeleted: [],
    kept: [],
  });
  const remove = () =>
    manager.deleteMemory(
      owner,
      f.root,
      current,
      gone.id,
      preview!.revision,
      cleanup.clean,
    );
  expect(await remove()).toBe('deleted');
  expect(holding(f.home, WORD)).toEqual([]);
  expect(await f.indexed()).toEqual([kept.recordId]);
  expect(holding(f.home, 'wombatharbour').length).toBeGreaterThan(1);
  // The answer got lost and the person tries again.
  expect(await remove()).toBe('deleted');
  expect(
    await manager.previewDeletion(owner, f.root, current, gone.id),
  ).toBeNull();
});

test.each([
  ['with the preview on', true],
  ['although the preview was turned off meanwhile', false],
])(
  'a Station that stopped halfway finishes at its next start, %s',
  async (_when, previewOn) => {
    const f = await setup();
    const { id } = await f.remember('Lighthouse', WORD);
    await f.rebuild();
    const { manager } = f.station;
    const preview = await manager.previewDeletion(owner, f.root, current, id);
    await expect(
      manager.deleteMemory(
        owner,
        f.root,
        current,
        id,
        preview!.revision,
        async () => {
          throw new Error('stopped here');
        },
      ),
    ).rejects.toThrow('stopped here');
    expect(holding(f.home, WORD).length).toBeGreaterThan(0);
    await f.start(previewOn).cleanup.finish();
    expect(holding(f.home, WORD)).toEqual([]);
  },
);

test('a copy that is in use is tried again without waiting for a start', async () => {
  const f = await setup();
  const { id } = await f.remember('Lighthouse', WORD);
  await f.rebuild();
  const { manager, index, cleanup, report } = f.station;
  // Only the waiting: the files are real.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const remove = vi.spyOn(index, 'removeByRecord');
    remove.mockRejectedValueOnce(new Error('disk full'));
    remove.mockResolvedValueOnce(false);
    const preview = await manager.previewDeletion(owner, f.root, current, id);
    // Gone for everybody, but not yet out of every file.
    expect(
      await manager.deleteMemory(
        owner,
        f.root,
        current,
        id,
        preview!.revision,
        cleanup.clean,
      ),
    ).toBe('cleaning');
    expect(report).toHaveBeenCalledOnce();
    expect(holding(f.home, WORD).length).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => {
      expect(remove).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(1);
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await vi.waitFor(() => expect(holding(f.home, WORD)).toEqual([]));
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('deletes nothing when the memories changed since the question', async () => {
  const f = await setup();
  const { id } = await f.remember('Lighthouse', WORD);
  const { manager, cleanup } = f.station;
  const preview = await manager.previewDeletion(owner, f.root, current, id);
  await f.remember('Harbour', 'wombatharbour');
  expect(
    await manager.deleteMemory(
      owner,
      f.root,
      current,
      id,
      preview!.revision,
      cleanup.clean,
    ),
  ).toBe('changed');
  expect(holding(f.home, WORD).length).toBeGreaterThan(0);
});

test('an index that was being rebuilt does not bring it back', async () => {
  const f = await setup();
  const gone = await f.remember('Lighthouse', WORD);
  const kept = await f.remember('Harbour', 'wombatharbour');
  const { manager, cleanup } = f.station;
  await f.rebuild(async (texts) => {
    const preview = await manager.previewDeletion(
      owner,
      f.root,
      current,
      gone.id,
    );
    await manager.deleteMemory(
      owner,
      f.root,
      current,
      gone.id,
      preview!.revision,
      cleanup.clean,
    );
    return texts.map(() => [0.1, 0.2, 0.3, 0.4]);
  });
  expect(await f.indexed()).toEqual([kept.recordId]);
  expect(holding(f.home, WORD)).toEqual([]);
});

test('the person’s own words in a correction go too', async () => {
  const f = await setup();
  await f.remember('Lighthouse', 'pelicanpier');
  const { manager, review, cleanup } = f.station;
  const { entries } = await review.recall(owner, f.root, current, '');
  await review.decide(
    owner,
    f.root,
    current,
    entries[0]!.itemId,
    { outcome: 'correct', correctedValue: `${WORD} at nine` },
    'human',
  );
  expect(holding(f.home, WORD).length).toBeGreaterThan(0);
  for (const proposal of await manager.listProposals(owner, f.root, current)) {
    const preview = await manager.previewDeletion(
      owner,
      f.root,
      current,
      proposal.id,
    );
    await manager.deleteMemory(
      owner,
      f.root,
      current,
      proposal.id,
      preview!.revision,
      cleanup.clean,
    );
  }
  expect(holding(f.home, WORD)).toEqual([]);
});

test('a memory this version can’t read keeps its decisions; one without its text doesn’t', async () => {
  const f = await setup();
  await f.remember('Lighthouse', 'pelicanpier');
  const { manager, review } = f.station;
  const { entries } = await review.recall(owner, f.root, current, '');
  await review.decide(
    owner,
    f.root,
    current,
    entries[0]!.itemId,
    { outcome: 'correct', correctedValue: `${WORD} at nine` },
    'human',
  );
  const decisions = () =>
    holding(f.home, WORD).filter((file) => file.includes('memory-review'));
  const proposals = await manager.listProposals(owner, f.root, current);
  const withBody = (change: (body: string) => string) =>
    proposals.map((proposal) => ({
      ...proposal,
      candidate: {
        ...proposal.candidate,
        body: change(String(proposal.candidate.body)),
      },
    }));
  // As a newer Station would have written it.
  const newer = withBody((body) =>
    body.replace('"dream":"1.2"', '"dream":"9"'),
  );
  expect(newer).not.toEqual(proposals);
  await review.forgetDeleted(OWNER, newer);
  expect(decisions()).not.toEqual([]);
  await review.forgetDeleted(
    OWNER,
    withBody(() => ''),
  );
  expect(decisions()).toEqual([]);
});
