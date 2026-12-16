/** Compare local retrieval on the same notes. No model, account or existing home. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStorageAdapter } from '../src-server/domain/file-storage-adapter.js';
import {
  createMarkdownFolderDescriptor,
  markdownFolderIdentity,
} from '../src-server/knowledge-store/adapters/markdown-folder.js';
import { KnowledgeStoreProvider } from '../src-server/knowledge-store/knowledge-store-provider.js';
import { localRecall } from '../src-server/services/knowledge/local-recall.js';
import baseline from './fixtures/knowledge-retrieval.json' with {
  type: 'json',
};
import holdout from './fixtures/knowledge-retrieval-holdout.json' with {
  type: 'json',
};

const corpus =
  import.meta.main && process.argv[2] === '--holdout' ? holdout : baseline;

interface SearchRun {
  engine: string;
  rows: {
    query: string;
    ms: number;
    hits: { title: string; excerpt: string }[];
  }[];
}

export function scoreRetrieval(run: SearchRun) {
  if (
    typeof run?.engine !== 'string' ||
    !run.engine.trim() ||
    !Array.isArray(run.rows) ||
    run.rows.length !== corpus.cases.length
  )
    throw new Error('Incomplete retrieval run');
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

export async function benchmarkStation(directory: string) {
  const home = join(directory, 'home');
  const folder = join(directory, 'notes');
  await mkdir(home);
  await mkdir(folder);
  for (const [name, body] of Object.entries(corpus.documents))
    await writeFile(join(folder, name), body, { flag: 'wx' });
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
  for (const [, query] of corpus.cases) {
    if (!query) throw new Error('Missing query');
    const start = performance.now();
    const { data, index } = await localRecall(
      provider,
      [root],
      query,
      5,
      AbortSignal.timeout(10000),
    );
    const ms = performance.now() - start;
    if (
      index.skippedRoots.length ||
      index.incompleteRoots?.length ||
      index.scanLimitReached
    )
      throw new Error('Incomplete source read');
    for (const hit of data) {
      const record = await adapter.get(hit.recordId);
      if (
        hit.rootId !== root.id ||
        record?.title !== hit.title ||
        !record?.body.includes(hit.excerpt)
      )
        throw new Error('Broken Station citation');
    }
    rows.push({ query, ms, hits: data });
  }
  return { engine: 'Station local', rows };
}

if (import.meta.main) {
  const directory = await mkdtemp(join(tmpdir(), 'station-retrieval-'));
  try {
    const reports = [scoreRetrieval(await benchmarkStation(directory))];
    for (const path of process.argv.slice(corpus === holdout ? 3 : 2))
      reports.push(scoreRetrieval(JSON.parse(await readFile(path, 'utf8'))));
    process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
