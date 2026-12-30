import type { IEmbeddingProvider } from '@kontourai/station-contracts/knowledge-index';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { CONVERSATION_ROOT_ID } from '../knowledge-store/adapters/conversation-store.js';
import type { KnowledgeStoreProvider } from '../knowledge-store/knowledge-store-provider.js';
import { localModelAnswering } from '../providers/llm/local-model-activity.js';
import { runAsStationKnowledgeIndexer } from '../runtime/request-read-authority-context.js';
import { chunkKnowledgeText } from '../services/knowledge/knowledge-storage.js';
import { isCurrentKnowledgeRecord } from '../services/knowledge/local-recall.js';
import { knowledgeEmbeddingIdentity } from './embedding-identity.js';
import { type IndexActivity, IndexBatch } from './index-batch.js';
import type { GraphCleanup } from './index-cleanup.js';
import { searchDestination } from './search-destination.js';
import type { SqliteVecIndexProvider } from './sqlite-vec-index-provider.js';

interface Options {
  store: KnowledgeStoreProvider;
  index: SqliteVecIndexProvider;
  graph: GraphCleanup;
  connection: () => ProviderConnectionConfig | undefined;
  embedder: (connection: ProviderConnectionConfig) => IEmbeddingProvider | null;
  agreement: () => Promise<unknown>;
  clearAgreement: (previous: string) => Promise<void>;
  chatIds: () => Promise<Map<string, string | undefined>>;
  activity: () => IndexActivity;
  onBattery: () => Promise<boolean>;
}

const hour = 3600_000;
const revisionKey = (root: KnowledgeStoreRoot, id: string) =>
  JSON.stringify([root.id, root.registrationId, id]);
type Job = { root: KnowledgeStoreRoot; id: string; updatedAt?: string };
type Pending = { job: Job; ordinals: number[]; texts: string[] };

// Keep only one record’s changed pieces in memory. Send and publish under the
// original root registration, current destination and current source text.
export class AutomaticIndex {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private stopped = false;
  private revision = 0;
  private accepted: unknown;
  private previous?: string;
  private initialized = false;
  private refreshId = 0;
  private refreshing?: Promise<void>;
  private allowed = false;
  private purge = false;
  private nextScan = 0;
  private beginAt = 0;
  private added = 0;
  private retryAt = 0;
  private failures = 0;
  private batch = new IndexBatch();
  private generation?: string;
  private readonly completed = new Map<string, string>();
  private jobs: Job[] = [];

  private pending?: Pending;
  private readonly pendingDeletes = new Set<string>();
  constructor(private readonly options: Options) {
    options.store.setConversationSearchPermission(() => this.visible());
  }
  private visible() {
    if (this.stopped || !this.allowed || this.purge) return false;
    const destination = searchDestination(this.options.connection());
    return (
      this.previous === destination &&
      (!destination || this.accepted === destination)
    );
  }
  // A later grant (even to the same model) cannot release an old query.
  captureSearchPermission() {
    const revision = this.refreshId;
    const allowed = this.visible();
    return () => allowed && revision === this.refreshId && this.visible();
  }
  status() {
    const notice = this.options.graph.waiting
      ? 'Reconnect the graph to finish removing past chats.'
      : this.purge || this.pendingDeletes.size
        ? 'Still removing past chats from the search index.'
        : this.failures
          ? 'Search updates paused. Station will try again automatically.'
          : this.batch.refused
            ? 'Some text was too long or was declined by the search model.'
            : undefined;
    return {
      notice,
      added:
        !notice &&
        (this.pending || this.added) &&
        (this.jobs.length || this.pending)
          ? this.added
          : undefined,
      enabled: this.visible(),
      paused: !!this.failures,
    };
  }
  start() {
    this.beginAt = Date.now() + 60_000;
    this.timer = setInterval(() => void this.tick(), 2000);
    this.timer.unref();
    void this.refresh();
  }
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.reset();
  }
  async idle() {
    await this.running;
    await this.refreshing;
    await this.options.graph.idle();
  }
  invalidate() {
    // Finish the current round first, even if other records keep changing.
    this.nextScan = 0;
  }
  private reset() {
    this.revision++;
    this.completed.clear();
    this.batch.reset();
    this.retryAt = 0;
    this.failures = 0;
    this.jobs = [];
    this.pending = undefined;
    this.nextScan = 0;
  }
  // Close the read and publication paths synchronously, even when the
  // settings file is being replaced or an embedding request is in flight.
  refresh() {
    this.allowed = false;
    const id = ++this.refreshId;
    const refresh = this.loadAgreement(id)
      .catch(() => {
        if (id === this.refreshId) {
          this.initialized = false;
          this.failures++;
          this.retryAt = Date.now() + 30_000;
        }
      })
      .finally(() => {
        if (id === this.refreshId) this.refreshing = undefined;
      });
    this.refreshing = refresh;
    return refresh;
  }
  private async loadAgreement(id: number) {
    const accepted = await this.options.agreement();
    if (id !== this.refreshId || this.stopped) return;
    const current = this.options.connection();
    const destination = searchDestination(current);
    const allow =
      accepted !== false && (!destination || accepted === destination);
    const changed = this.initialized && this.previous !== destination;
    if (
      !this.initialized ||
      changed ||
      this.accepted !== (allow ? accepted : false)
    )
      this.reset();
    if (
      (!allow && (!this.initialized || this.accepted !== false || changed)) ||
      (changed && this.previous)
    ) {
      this.purge = true;
      this.options.graph.remove();
      await this.clean();
    }
    if (id !== this.refreshId || this.stopped) return;
    if (typeof accepted === 'string' && accepted !== destination) {
      // Do not revive an old agreement after a round trip to another provider.
      await this.options.clearAgreement(accepted);
    }
    if (id !== this.refreshId || this.stopped) return;
    this.accepted = allow ? accepted : false;
    this.previous = destination;
    this.initialized = true;
    this.allowed = allow;
  }
  forget(id: string) {
    this.invalidate();
    for (const key of this.completed.keys()) {
      const [root, , recordId] = JSON.parse(key);
      if (root === CONVERSATION_ROOT_ID && recordId === id)
        this.completed.delete(key);
    }
    this.jobs = this.jobs.filter(
      (job) => job.root.id !== CONVERSATION_ROOT_ID || job.id !== id,
    );
    if (
      this.pending?.job.root.id === CONVERSATION_ROOT_ID &&
      this.pending.job.id === id
    )
      this.pending = undefined;
    this.pendingDeletes.add(id);
    void this.clean().catch(() => {
      this.failures++;
    });
    try {
      this.options.graph.remove(id);
    } catch {
      this.failures++;
    }
  }
  private async clean() {
    const { index } = this.options;
    const ids = [...this.pendingDeletes];
    if (this.purge) {
      await index.removeRoot(CONVERSATION_ROOT_ID);
      this.purge = false;
    } else if (
      ids.length &&
      !(await index.removeByRecord(CONVERSATION_ROOT_ID, ids))
    )
      return;
    for (const id of ids) this.pendingDeletes.delete(id);
  }
  tick() {
    if (this.stopped || this.running) return this.running;
    this.running = runAsStationKnowledgeIndexer(() => this.work())
      .catch(() => {
        this.failures++;
        this.retryAt =
          Date.now() +
          Math.min(hour, 15000 * 2 ** Math.min(8, this.failures - 1));
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
  private async scan(revision: number) {
    const { store, index } = this.options;
    const jobs: Job[] = [];
    const retained = new Set<string>();
    this.added = 0;
    if (!store.withRootRevision) return;
    this.nextScan = Date.now() + 300_000;
    const root = await store.getRoot(CONVERSATION_ROOT_ID);
    if (
      !root ||
      root.readPolicy ||
      root.adapterId !== 'conversation-store' ||
      revision !== this.revision
    )
      return;
    const ids = await store.withRootRevision(root, async (adapter) =>
      adapter.supportsIndexing === false ? undefined : this.options.chatIds(),
    );
    if (!ids || revision !== this.revision || !this.visible()) return;
    for (const id of index.indexedIds(root.id)) {
      if (ids.has(id)) continue;
      this.forget(id);
    }
    for (const [id, updatedAt] of ids) {
      const key = revisionKey(root, id);
      retained.add(key);
      if (updatedAt && this.completed.get(key) === updatedAt) continue;
      jobs.push({ root, id, updatedAt });
    }
    for (const key of this.completed.keys())
      if (!retained.has(key)) this.completed.delete(key);
    // conversationIndexIds lists the newest first. Consume from the end.
    this.jobs = jobs.reverse();
  }
  private async work() {
    const { store, index, graph, onBattery, activity, connection, embedder } =
      this.options;
    graph.retry();
    await this.clean();
    if (Date.now() < this.retryAt || Date.now() < this.beginAt) return;
    if (this.refreshing) await this.refreshing;
    const current = connection();
    const destination = searchDestination(current);
    if (!this.initialized || this.previous !== destination)
      await this.refresh();
    if (
      !this.initialized ||
      this.refreshing ||
      this.stopped ||
      !current ||
      !this.visible() ||
      !store.withRootRevision
    )
      return;
    const model = embedder(current);
    if (!model) return;
    const load = () =>
      !destination && localModelAnswering(current.config.baseUrl)
        ? 'same-model'
        : activity();
    if (!destination && localModelAnswering(current.config.baseUrl)) return;
    const generation = knowledgeEmbeddingIdentity(model);
    if (generation !== this.generation) {
      this.generation = generation;
      this.reset();
    }
    const revision = this.revision;
    const valid = () => {
      if (revision !== this.revision || !this.visible()) return false;
      const next = connection();
      if (!next || destination !== searchDestination(next)) return false;
      const active = embedder(next);
      return !!active && knowledgeEmbeddingIdentity(active) === generation;
    };
    if (!this.jobs.length && !this.pending && Date.now() >= this.nextScan)
      await this.scan(revision);
    if (!valid()) return;

    if (this.pending && !this.batch.ready(!!destination, load())) return;
    const send = async (
      texts: string[],
      permitted?: () => Promise<boolean>,
    ) => {
      if (
        !texts.length ||
        (await onBattery()) ||
        !valid() ||
        (permitted && !(await permitted()))
      )
        return [];
      const vectors = await this.batch.send(
        model,
        !!destination,
        load(),
        texts,
      );
      if (vectors.length) this.failures = 0;
      this.added += vectors.filter(Boolean).length;
      return vectors;
    };
    const until = performance.now() + 50;
    for (
      let i = 0;
      i < 16 && !this.pending && this.jobs.length && performance.now() < until;
      i++
    ) {
      const job = this.jobs.pop()!;
      if (!this.visible()) {
        this.invalidate();
        return;
      }
      await store.withRootRevision(job.root, async (adapter) => {
        const record = await adapter.get(job.id);
        if (!valid()) return;
        const texts =
          record && isCurrentKnowledgeRecord(record)
            ? chunkKnowledgeText(record.body)
            : [];
        const ordinals = index.changedChunks(
          job.root.id,
          job.id,
          texts,
          generation,
        );
        if (ordinals.length) this.pending = { job, ordinals, texts };
        else if (record && job.updatedAt)
          this.completed.set(revisionKey(job.root, job.id), job.updatedAt);
      });
      if (!valid()) return;
    }
    const pending = this.pending;
    if (!pending) return;
    const { job, texts, ordinals } = pending;
    const { root, id } = job;
    const usable = () => valid() && this.pending === pending && this.visible();
    const checkPermission = async () => {
      const agreement = await this.options.agreement();
      if (agreement === false || (destination && agreement !== destination)) {
        await this.refresh();
        return false;
      }
      return usable();
    };
    const selected = ordinals.slice(0, 32);
    const matches = (body: string) => {
      const current = chunkKnowledgeText(body);
      return selected.every((i) => texts[i] === current[i]);
    };
    const discard = () => {
      if (this.pending === pending) this.pending = undefined;
      this.invalidate();
    };
    const stillCurrent = await store
      .withRootRevision(root, async (adapter) => {
        const record = await adapter.get(id);
        return (
          record && isCurrentKnowledgeRecord(record) && matches(record.body)
        );
      })
      .catch(() => false);
    if (!stillCurrent) return discard();
    const vectors = await send(
      selected.map((i) => texts[i]),
      checkPermission,
    );
    if (!vectors.length || !(await checkPermission())) return;
    await store.withRootRevision(root, async (adapter) => {
      const record = await adapter.get(id);
      if (
        !record ||
        !isCurrentKnowledgeRecord(record) ||
        !matches(record.body) ||
        !usable()
      )
        return discard();
      const chunks = vectors.flatMap((vector, i) =>
        vector
          ? [
              {
                rootId: root.id,
                recordId: id,
                chunkOrdinal: selected[i],
                text: texts[selected[i]],
                vector,
                embeddingIdentity: generation,
                metadata: {
                  type: record.type,
                  title: record.title,
                  category: record.category,
                  status: record.status ?? 'active',
                },
              },
            ]
          : [],
      );
      if (chunks.length) await index.upsert(chunks);
      ordinals.splice(0, vectors.length);
      if (!ordinals.length && usable()) {
        if (job.updatedAt)
          this.completed.set(revisionKey(root, id), job.updatedAt);
        this.pending = undefined;
      }
    });
  }
}
