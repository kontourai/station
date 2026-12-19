/** Compare local retrieval on the same notes. No model, account or existing home. */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStorageAdapter } from '../src-server/domain/file-storage-adapter.js';
import {
  createMarkdownFolderDescriptor,
  markdownFolderIdentity,
} from '../src-server/knowledge-store/adapters/markdown-folder.js';
import { KnowledgeStoreProvider } from '../src-server/knowledge-store/knowledge-store-provider.js';
import {
  localRecall,
  rankLocalRecords,
} from '../src-server/services/knowledge/local-recall.js';
import baseline from './fixtures/knowledge-retrieval.json' with {
  type: 'json',
};

interface Corpus {
  documents: Record<string, string>;
  cases: (string | null)[][];
}

interface SearchRun {
  engine: string;
  corpusSha256: string;
  rows: {
    query: string;
    ms: number;
    hits: { title: string; excerpt: string }[];
  }[];
}

function corpusDigest(corpus: Corpus) {
  return createHash('sha256')
    .update(JSON.stringify(corpus.documents))
    .digest('hex');
}

export function scoreRetrieval(run: SearchRun, corpus: Corpus = baseline) {
  if (
    typeof run?.engine !== 'string' ||
    !run.engine.trim() ||
    !Array.isArray(run.rows) ||
    run.rows.length !== corpus.cases.length
  )
    throw new Error('Incomplete retrieval run');
  if (run.corpusSha256 !== corpusDigest(corpus))
    throw new Error('Wrong retrieval corpus');
  const documents: Record<string, string> = corpus.documents;
  let answered = 0;
  let first = 0;
  let found = 0;
  let supported = 0;
  let noisy = 0;
  const misses: string[] = [];
  const times = corpus.cases
    .map(([expected, query, evidence], i) => {
      const row = run.rows[i];
      if (
        !query ||
        !row ||
        row.query !== query ||
        !Number.isFinite(row.ms) ||
        row.ms < 0 ||
        !Array.isArray(row.hits) ||
        row.hits.length > 5 ||
        new Set(row.hits.map((hit) => hit?.title)).size !== row.hits.length
      )
        throw new Error(`Invalid retrieval row ${i}`);
      for (const hit of row.hits) {
        if (
          typeof hit?.title !== 'string' ||
          typeof hit.excerpt !== 'string' ||
          !hit.excerpt ||
          !Object.hasOwn(documents, hit.title) ||
          !documents[hit.title].includes(hit.excerpt)
        )
          throw new Error(`Unverifiable citation in row ${i}`);
      }
      if (expected) {
        if (!evidence || !documents[expected]?.includes(evidence))
          throw new Error(`Invalid answer key ${i}`);
        answered++;
        const rank = row.hits.findIndex((hit) => hit.title === expected);
        if (rank === 0) first++;
        if (rank >= 0) found++;
        if (row.hits[rank]?.excerpt.includes(evidence)) supported++;
        else misses.push(query);
      } else if (row.hits.length) {
        noisy++;
        misses.push(query);
      }
      return row.ms;
    })
    .sort((a, b) => a - b);
  return {
    engine: run.engine,
    documents: Object.keys(documents).length,
    answerable: answered,
    first,
    topFive: found,
    evidenceInTopFive: supported,
    negatives: times.length - answered,
    unwantedResults: noisy,
    p95Ms: +times[Math.ceil(times.length * 0.95) - 1].toFixed(2),
    misses,
  };
}

export async function benchmarkStation(
  directory: string,
  corpus: Corpus = baseline,
  preloaded = false,
) {
  const home = join(directory, 'home');
  const folder = join(directory, 'notes');
  await mkdir(home);
  await mkdir(folder);
  for (const [name, body] of Object.entries(corpus.documents)) {
    if (!/^[\w.-]+\.md$/.test(name)) throw new Error('Invalid document name');
    await writeFile(join(folder, name), body, { flag: 'wx' });
  }
  const provider = new KnowledgeStoreProvider(new FileStorageAdapter(home));
  provider.registerAdapter(createMarkdownFolderDescriptor(home, () => true));
  const root = await provider.createRoot({
    scope: { kind: 'personal' },
    adapterId: 'markdown-folder',
    storeRoot: folder,
    displayName: 'Synthetic notes',
    folderIdentity: await markdownFolderIdentity(folder),
  });
  const rows: SearchRun['rows'] = [];
  const adapter = await provider.adapterFor(root.id);
  // Freeze the citation key once. Looking up each hit separately rescans
  // the entire folder and can cost more than the retrieval itself.
  const records = new Map(
    (await adapter.listByType('raw')).map((record) => [record.id, record]),
  );
  if (
    records.size !== Object.keys(corpus.documents).length ||
    [...records.values()].some(
      (record) => corpus.documents[record.title] !== record.body,
    )
  )
    throw new Error('Incomplete document corpus');
  const batches = [
    { rootId: root.id, adapter, records: [...records.values()] },
  ];
  for (const [, query] of corpus.cases) {
    if (!query) throw new Error('Missing query');
    // Both modes include ranking and any first-query index construction.
    // Only the default mode pays for verifying and rereading the live folder.
    const start = performance.now();
    let data: ReturnType<typeof rankLocalRecords>;
    if (preloaded) {
      data = rankLocalRecords(batches, query, 5);
    } else {
      const result = await localRecall(
        provider,
        [root],
        query,
        5,
        AbortSignal.timeout(10000),
      );
      const { index } = result;
      if (
        index.skippedRoots.length ||
        index.incompleteRoots?.length ||
        index.scanLimitReached
      )
        throw new Error('Incomplete source read');
      data = result.data;
    }
    const ms = performance.now() - start;
    for (const hit of data) {
      const record = records.get(hit.recordId);
      if (
        hit.rootId !== root.id ||
        record?.title !== hit.title ||
        !record?.body.includes(hit.excerpt)
      )
        throw new Error('Broken Station citation');
    }
    rows.push({
      query,
      ms,
      hits: data.map(({ title, excerpt }) => ({ title, excerpt })),
    });
  }
  return {
    engine: preloaded ? 'Station preloaded' : 'Station local',
    corpusSha256: corpusDigest(corpus),
    rows,
  };
}

export async function withBenchmarkDirectory<T>(
  fn: (directory: string) => Promise<T>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'station-retrieval-'));
  try {
    return await fn(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const suite = args[0]?.startsWith('--') ? args.shift()?.slice(2) : undefined;
  if (
    suite !== undefined &&
    ![
      'holdout',
      'field',
      'independent',
      'final',
      'confirmation',
      'challenge',
      'replication',
      'missing',
    ].includes(suite)
  )
    throw new Error('Unknown retrieval suite');
  const corpus: Corpus = suite
    ? JSON.parse(
        await readFile(
          new URL(
            `./fixtures/knowledge-retrieval-${suite}.json`,
            import.meta.url,
          ),
          'utf8',
        ),
      )
    : baseline;
  const run = await withBenchmarkDirectory((directory) =>
    benchmarkStation(directory, corpus),
  );
  const reports = [scoreRetrieval(run, corpus)];
  for (const path of args)
    reports.push(
      scoreRetrieval(JSON.parse(await readFile(path, 'utf8')), corpus),
    );
  process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
}
