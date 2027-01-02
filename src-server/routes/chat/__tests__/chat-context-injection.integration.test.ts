/**
 * archive#2649 — the integration proof for the per-turn context receipt.
 *
 * Nothing here is mocked between the retrieval that composes the injected
 * string and the envelope a person reads: the REAL `prepareChatRequest`
 * composes the model input from the REAL `buildKnowledgeRagContextDetailed`,
 * the REAL `streamPrimaryAgentChat` dispatches it and emits the receipt frame,
 * the REAL `StationAgentAdapter` relays that frame onto the turn's terminal
 * event, and the REAL `assembleTurnProvenanceEnvelopes` folds it into the
 * `contextInjection` slot.
 *
 * The assertions are deliberately cross-checked against the input the model
 * actually receives (`agent.streamText`'s model-input composer applied to the
 * authored turn it was handed, as a framework applies it — #3112) rather than
 * against the record's own inputs — a receipt that agrees only with itself is exactly
 * the fabricated claim this slice exists to prevent. Decoupling the record
 * from the injection anywhere along that chain must turn this file red.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { assembleTurnProvenanceEnvelopes } from '@kontourai/station-shared/turn-provenance-fold';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { StationAgentAdapter } from '../../../providers/adapters/station-agent-adapter.js';
import {
  LanceDBProvider,
  vectorsFolder,
} from '../../../providers/lancedb-provider.js';
import { captureRuntimeConfigurationLease } from '../../../runtime/plugins/runtime-configuration-lease.js';
import { ApprovalRegistry } from '../../../services/approvals/approval-registry.js';
import { buildKnowledgeRagContextDetailed } from '../../../services/knowledge/knowledge-context.js';
import { KnowledgeService } from '../../../services/knowledge/knowledge-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { createKnowledgeRoutes } from '../../knowledge/knowledge.js';
import { streamPrimaryAgentChat } from '../chat-primary-stream.js';
import type { ChatMessage } from '../chat-request-preparation.js';
import { prepareChatRequest } from '../chat-request-preparation.js';

/**
 * A retrieval corpus with a chunk BELOW the relevance threshold. `ignored.md`
 * is never composed into the model input, so a truthful receipt can never
 * name it — the discriminating case for "records exactly what was injected".
 */
const SEARCH_RESULTS = [
  {
    score: 0.81,
    text: 'Deploys run from main.',
    metadata: { filename: 'guide.md' },
  },
  {
    score: 0.62,
    text: 'POST /v1/deploy starts one.',
    metadata: { filename: 'api.md' },
  },
  {
    score: 0.44,
    text: 'Second guide chunk.',
    metadata: { filename: 'guide.md' },
  },
  {
    score: 0.05,
    text: 'Unrelated cafeteria menu.',
    metadata: { filename: 'ignored.md' },
  },
];

const GUIDELINES_TEXT =
  '<feedback_profile>\nreinforce: be terse\n</feedback_profile>';

function knowledgeService(options: { hit: boolean; projectRules?: string }) {
  return {
    getInjectContext: vi.fn(async () => options.projectRules ?? null),
    getRAGContextDetailed: vi.fn(async () =>
      options.hit
        ? buildKnowledgeRagContextDetailed(SEARCH_RESULTS, 0.25)
        : null,
    ),
  };
}

function buildCtx(options: {
  hit: boolean;
  guidelines: boolean;
  projectRules?: string;
  /** The real service instead of the fixed corpus above. */
  knowledge?: KnowledgeService;
  memoryAdapter: Record<string, unknown>;
}) {
  return {
    agentSpecs: new Map(),
    toolNameMapping: new Map(),
    approvalRegistry: {},
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    agentHooksMap: new Map(),
    memoryAdapters: new Map([['assistant', options.memoryAdapter]]),
    feedbackService: {
      getRatings: () => [],
      getBehaviorGuidelinesDetailed: () =>
        options.guidelines
          ? { text: GUIDELINES_TEXT, reinforce: 1, avoid: 0 }
          : null,
    },
    knowledgeService:
      options.knowledge ??
      knowledgeService({
        hit: options.hit,
        projectRules: options.projectRules,
      }),
    storageAdapter: { getProject: () => undefined },
    activeAgents: new Map(),
    providerService: {
      resolveProvider: vi.fn(),
      listProviderConnections: () => [],
      getLaunchabilityRevision: () => 0,
    },
    agentStatus: new Map(),
    agentStats: new Map(),
    agentTools: new Map(),
    monitoringEvents: undefined,
    monitoringEmitter: undefined,
    modelCatalog: undefined,
    metricsLog: [] as unknown[],
    getAgentConfigurationRevision: () => 0,
    configLoader: { getLaunchabilityRevision: () => 0 },
    commitAgentConfigurationRead: async (
      _expectedRevision: number,
      operation: () => Promise<unknown>,
    ) => operation(),
  } as any;
}

async function* emptyStream() {
  /* the turn produces no assistant output — the receipt is the subject here */
}

/**
 * Runs one real `/chat` dispatch and returns both the raw SSE body and the
 * exact string the model received, so every receipt claim can be checked
 * against the injection itself.
 */
async function dispatchChatTurn(options: {
  hit: boolean;
  guidelines: boolean;
  projectRules?: string;
  knowledge?: KnowledgeService;
  /** What the person writes. */
  message?: string;
  /**
   * The message shape sent. `attachment-only` is the array-shaped user
   * message with a file part and NO text part — what an uncaptioned
   * attachment produces. Context is model-facing and must not become an
   * authored caption.
   */
  shape?: 'text' | 'attachment-only';
  ambientContext?: string;
  skillExperienceContext?: string;
}): Promise<{ body: string; modelInput: unknown; authoredInput: unknown }> {
  const conversations = new Map<string, { id: string; title?: string }>();
  const memoryAdapter = {
    getConversation: vi.fn(async (id: string) => conversations.get(id) ?? null),
    createConversation: vi.fn(async (payload: { id: string }) => {
      conversations.set(payload.id, {
        id: payload.id,
        title: 'New Conversation',
      });
    }),
    addMessage: vi.fn(async () => {}),
    getMessages: vi.fn(async () => []),
    getConversations: vi.fn(async () => []),
  };
  const ctx = buildCtx({ ...options, memoryAdapter });

  let modelInput: unknown = '';
  let handedInput: unknown;
  const streamText = vi.fn(
    async (
      input: unknown,
      streamOptions?: { composeModelInput?: (input: any) => unknown },
    ) => {
      handedInput = input;
      modelInput = streamOptions?.composeModelInput
        ? streamOptions.composeModelInput(input)
        : input;
      return {
        fullStream: emptyStream(),
        text: Promise.resolve(''),
        usage: Promise.resolve(undefined),
        finishReason: Promise.resolve('stop'),
      };
    },
  );
  const agent = {
    getMemory: () => null,
    model: { modelId: 'test-model' },
    streamText,
  };

  const chatInput =
    options.shape === 'attachment-only'
      ? ([
          {
            role: 'user',
            parts: [{ type: 'file', url: 'data:image/png;base64,AAAA' }],
          },
        ] as any)
      : (options.message ?? 'how do deploys work?');

  const app = new Hono();
  app.post('/chat', async (c) => {
    const prepared = await prepareChatRequest({
      ctx,
      slug: 'assistant',
      input: chatInput,
      options: {},
      projectSlug: 'proj-1',
    });
    return streamPrimaryAgentChat({
      c,
      ctx,
      slug: 'assistant',
      plugin: '',
      input: chatInput,
      ...(options.ambientContext
        ? { ambientContext: options.ambientContext }
        : {}),
      ...(options.skillExperienceContext
        ? { skillExperienceContext: options.skillExperienceContext }
        : {}),
      restOptions: prepared.options,
      injectContext: prepared.injectContext,
      ragContext: prepared.ragContext,
      contextInjection: prepared.contextInjection,
      agent,
      configurationLease: captureRuntimeConfigurationLease(ctx)!,
    } as any);
  });

  const response = await app.request('/chat', { method: 'POST' });
  const body = await response.text();
  expect(streamText).toHaveBeenCalledTimes(1);
  // #3112: the framework is handed the authored turn — what it persists.
  expect(handedInput).toBe(chatInput);
  return { body, modelInput, authoredInput: chatInput };
}

/**
 * Replays a real `/chat` SSE body through the REAL station-agent adapter and
 * folds its canonical events — the same two hops production uses to get a
 * receipt from the route onto the provenance card.
 */
async function foldDispatchedTurn(body: string) {
  const eventBus = new EventBus();
  const adapter = new StationAgentAdapter({
    apiBase: 'http://127.0.0.1:3141',
    hasAgent: (agentId: string) => agentId === 'assistant',
    eventBus,
    approvalRegistry: new ApprovalRegistry(
      { info: vi.fn(), warn: vi.fn() },
      { eventBus },
    ),
    fetch: vi.fn(
      async () =>
        new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    ) as unknown as typeof fetch,
    now: () => new Date('2026-08-14T00:00:00.000Z'),
  });

  const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
  await adapter.startSession({
    threadId: 'thread-1',
    provider: 'station-agent',
    cwd: '/work/station',
    metadata: { agentId: 'assistant', projectSlug: 'proj-1', userId: 'user-1' },
  });
  await adapter.sendTurn({
    threadId: 'thread-1',
    input: 'how do deploys work?',
  });

  const events: CanonicalRuntimeEvent[] = [];
  while (!events.some((event) => event.method === 'turn.completed')) {
    const next = await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error('Timed out waiting for turn.completed')),
          2_000,
        ),
      ),
    ]);
    if (next.done) break;
    events.push(next.value);
  }
  const [envelope] = assembleTurnProvenanceEnvelopes(events);
  return { events, envelope };
}

describe('per-turn context injection, route → adapter → provenance envelope (station#2649)', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a knowledge hit is recorded as exactly the sources composed into the model input — and nothing else', async () => {
    const { body, modelInput: rawInput } = await dispatchChatTurn({
      hit: true,
      guidelines: true,
    });
    const modelInput = rawInput as string;

    // The injection actually happened, and the sub-threshold chunk did not.
    expect(modelInput).toContain('<project_knowledge>');
    expect(modelInput).toContain('Deploys run from main.');
    expect(modelInput).not.toContain('Unrelated cafeteria menu.');
    expect(modelInput).toContain(GUIDELINES_TEXT);

    // The route emitted the receipt on the wire for the dispatched turn.
    expect(body).toContain('"type":"context-injection"');

    const { envelope } = await foldDispatchedTurn(body);
    expect(envelope.contextInjection?.state).toBe('observed');
    const record =
      envelope.contextInjection?.state === 'observed'
        ? envelope.contextInjection.value
        : undefined;

    expect(record?.knowledge).toEqual({
      // Three chunks cleared the threshold; `guide.md` supplied two of them
      // and is therefore ONE distinct source.
      chunkCount: 3,
      sources: ['guide.md', 'api.md'],
      omittedSources: 0,
      approxTokens: expect.any(Number),
    });
    expect(record?.guidelines).toEqual({
      reinforce: 1,
      avoid: 0,
      approxTokens: expect.any(Number),
    });
    // Nothing Station did not inject: no project-rules block was composed.
    expect(record).not.toHaveProperty('projectRules');
    expect(record).not.toHaveProperty('conversationFeedback');
    expect(record).not.toHaveProperty('workflowSteering');

    // Every named source is genuinely present in what the model received,
    // and the omitted one is named nowhere in the receipt.
    for (const source of record?.knowledge?.sources ?? []) {
      expect(modelInput).toContain(source);
    }
    expect(JSON.stringify(record)).not.toContain('ignored.md');

    // The cost figure is derived from the string the MODEL received, not
    // from the record's own bookkeeping: re-measure the injected block out
    // of `modelInput` and compare.
    const injectedKnowledgeBlock = modelInput.slice(
      modelInput.indexOf('<project_knowledge>'),
      modelInput.indexOf('</project_knowledge>') +
        '</project_knowledge>'.length,
    );
    expect(record?.knowledge?.approxTokens).toBe(
      Math.ceil(Buffer.byteLength(injectedKnowledgeBlock, 'utf8') / 4),
    );
    expect(record?.guidelines?.approxTokens).toBe(
      Math.ceil(Buffer.byteLength(GUIDELINES_TEXT, 'utf8') / 4),
    );
  });

  test('a turn with no retrieval and no guidelines records an EMPTY receipt — an earned "Station injected nothing", never a fabricated block', async () => {
    const { body, modelInput: rawInput } = await dispatchChatTurn({
      hit: false,
      guidelines: false,
    });
    const modelInput = rawInput as string;

    expect(modelInput).not.toContain('<project_knowledge>');
    expect(modelInput).not.toContain('<feedback_profile>');

    const { envelope } = await foldDispatchedTurn(body);
    expect(envelope.contextInjection).toMatchObject({
      state: 'observed',
      value: {},
    });
    // Observed-empty is a claim about THIS turn, so it must carry the
    // observation that earned it.
    const slot = envelope.contextInjection;
    expect(
      slot?.state === 'observed' && slot.observedFrom.length,
    ).toBeGreaterThan(0);
  });

  test('an uncaptioned attachment receives configured context and records only the applied blocks', async () => {
    const { body, modelInput, authoredInput } = await dispatchChatTurn({
      hit: true,
      guidelines: true,
      shape: 'attachment-only',
      projectRules: 'Project rule: preserve audit logs.',
    });
    expect(Array.isArray(modelInput)).toBe(true);
    const modelText = (modelInput as ChatMessage[])
      .flatMap((message) => message.parts ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n');
    expect(modelText).toContain('Project rule: preserve audit logs.');
    expect(modelText).toContain(GUIDELINES_TEXT);
    expect(modelText).not.toContain('Deploys run from main.');
    expect(JSON.stringify(authoredInput)).not.toContain('Project rule:');
    expect(
      (authoredInput as ChatMessage[])[0].parts?.map((part) => part.type),
    ).toEqual(['file']);
    const { envelope } = await foldDispatchedTurn(body);
    expect(envelope.contextInjection).toMatchObject({
      state: 'observed',
      value: {
        projectRules: { approxTokens: expect.any(Number) },
        guidelines: { reinforce: 1, avoid: 0 },
      },
    });
    const record =
      envelope.contextInjection?.state === 'observed'
        ? envelope.contextInjection.value
        : undefined;
    // No text query was available for RAG; do not invent a retrieval receipt.
    expect(record).not.toHaveProperty('knowledge');
  });

  // archive#2649 review fix (MEDIUM-1): ambient context is Station-composed
  // at the same choke point, so an empty record would otherwise assert
  // "nothing" over a turn that carried a timezone.
  test('records ambient context as its own block when it reached the model', async () => {
    const { body, modelInput } = await dispatchChatTurn({
      hit: false,
      guidelines: false,
      ambientContext: '[Timezone: Atlantic/Reykjavik]',
    });

    expect(String(modelInput)).toContain('[Timezone: Atlantic/Reykjavik]');

    const { envelope } = await foldDispatchedTurn(body);
    const record =
      envelope.contextInjection?.state === 'observed'
        ? envelope.contextInjection.value
        : undefined;
    // Measured as the byte delta the composition actually added.
    expect(record?.ambient?.approxTokens).toBe(
      Math.ceil(
        Buffer.byteLength('[Timezone: Atlantic/Reykjavik]\n', 'utf8') / 4,
      ),
    );
  });
});

test.each(['text', 'attachment-only'] as const)(
  'private pinned Skill context reaches the real model composer for %s turns without changing authored input',
  async (shape) => {
    const result = await dispatchChatTurn({
      hit: false,
      guidelines: false,
      shape,
      skillExperienceContext: 'PINNED_DEPENDENCY_SENTINEL',
    });
    expect(JSON.stringify(result.modelInput)).toContain(
      'PINNED_DEPENDENCY_SENTINEL',
    );
    expect(JSON.stringify(result.authoredInput)).not.toContain(
      'PINNED_DEPENDENCY_SENTINEL',
    );
    expect(result.body).not.toContain('PINNED_DEPENDENCY_SENTINEL');
  },
);

const makeTempDir = trackTempDirs();
const WORD = 'quokkalighthouse';

/** A real Project with real files; only the embedding is computed here. */
async function realKnowledge(earlier?: string) {
  const home = earlier ?? makeTempDir('station-source-path-');
  vi.stubEnv('STATION_HOME', home);
  const storage = new FileStorageAdapter(home);
  if (!earlier)
    await storage.createProject({
      id: 'proj-1-id',
      slug: 'proj-1',
      name: 'Harbor',
      knowledgeNamespaces: [
        { id: 'notes', label: 'Notes', behavior: 'rag', writeFiles: false },
      ],
      createdAt: '2026-12-24T10:00:00.000Z',
      updatedAt: '2026-12-24T10:00:00.000Z',
    });
  const vectors = new LanceDBProvider({ dataDir: join(home, 'vectordb') });
  // One number per word asked about, so a question finds what speaks of it.
  const topics = ['lighthouse', 'printer', 'ferry'];
  const knowledge = new KnowledgeService(
    () => vectors,
    () => ({
      id: 'test',
      displayName: 'Test',
      dimensions: () => topics.length,
      embed: async (texts: string[]) =>
        texts.map((text) =>
          topics.map((topic) => (text.toLowerCase().includes(topic) ? 1 : 0)),
        ),
    }),
    home,
    storage,
  );
  const app = new Hono().route(
    '/api/projects/:slug/knowledge',
    createKnowledgeRoutes(knowledge),
  );
  const call = async (path: string, method: string, body?: unknown) => {
    const response = await app.request(
      `/api/projects/proj-1/knowledge${path}`,
      {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    expect(response.ok, await response.clone().text()).toBe(true);
    return ((await response.json()) as { data: unknown }).data;
  };
  const add = (filename: string, content: string) =>
    call('/upload', 'POST', { filename, content }) as Promise<{ id: string }>;
  const search = async (query: string) =>
    JSON.stringify(await call('/search', 'POST', { query, topK: 5 }));
  /** One turn of a new chat: what the model got, and the origins it shows. */
  const ask = async (message: string) => {
    const turn = await dispatchChatTurn({
      hit: false,
      guidelines: false,
      knowledge,
      message,
    });
    const { envelope } = await foldDispatchedTurn(turn.body);
    const receipt = envelope.contextInjection;
    return {
      input: String(turn.modelInput),
      sources:
        receipt?.state === 'observed'
          ? (receipt.value.knowledge?.sources ?? [])
          : [],
    };
  };
  const holding = (word: string) =>
    readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter(
        (path) => path.includes(word) || readFileSync(path).includes(word),
      )
      .map((path) => path.slice(home.length + 1));
  return { home, vectors, call, add, search, ask, holding };
}

describe('a source, from its import to its removal', () => {
  test('an answer names it, and once removed neither search nor a new chat returns it', async () => {
    const f = await realKnowledge();
    const { id } = await f.add(
      'lighthouse.md',
      `The lighthouse opens at six. Ask for ${WORD}.`,
    );
    await f.add('printer.md', 'The printer needs 65 mm of paper.');
    const question = 'When does the lighthouse open?';
    expect(await f.search(question)).toContain(WORD);
    const before = await f.ask(question);
    expect(before.input).toContain(WORD);
    expect(before.sources).toEqual(['lighthouse.md']);

    await f.call(`/${id}`, 'DELETE');

    expect(await f.search(question)).not.toContain(WORD);
    const after = await f.ask(question);
    expect(after.input).toContain(question);
    expect(after.input).not.toContain(WORD);
    expect(after.sources).toEqual([]);
    expect(f.holding(WORD)).toEqual([]);
    // The other source is still there.
    expect((await f.ask('Which paper for the printer?')).sources).toEqual([
      'printer.md',
    ]);
  });

  test('it does not come back when its text could not be removed at once', async () => {
    const f = await realKnowledge();
    const { id } = await f.add('lighthouse.md', `The lighthouse: ${WORD}.`);
    // The first search in a run of Station cleans up by itself; this is later.
    expect(await f.search('lighthouse')).toContain(WORD);
    vi.spyOn(f.vectors, 'deleteDocuments').mockRejectedValueOnce(
      new Error('disk full'),
    );
    await f.call(`/${id}`, 'DELETE');
    expect(await f.search('lighthouse')).not.toContain(WORD);
    const after = await f.ask('When does the lighthouse open?');
    expect(after.input).not.toContain(WORD);
    expect(after.sources).toEqual([]);
    // Its text leaves Station's files with the next document that is saved.
    expect(f.holding(WORD)).not.toEqual([]);
    await f.add('printer.md', 'The printer needs 65 mm of paper.');
    expect(f.holding(WORD)).toEqual([]);
    expect(await f.search('printer')).toContain('65 mm');
  });

  test('a search file that was cut off is made anew from the documents', async () => {
    const f = await realKnowledge();
    await f.add('lighthouse.md', `The lighthouse: ${WORD}.`);
    // Nothing in it to search for.
    await f.add('title.md', '---\ntitle: Pier\n---\n');
    const file = join(f.home, 'vectordb', 'project-proj-1', 'vectors.json');
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, 40));
    // The next start of Station.
    const next = await realKnowledge(f.home);
    const turn = await next.ask('When does the lighthouse open?');
    expect(turn.input).toContain(WORD);
    expect(turn.sources).toEqual(['lighthouse.md']);
    expect(readdirSync(dirname(file))).toEqual(['vectors.json']);
  });

  test('a document kept nowhere else says that its text is lost, until it is added again', async () => {
    const f = await realKnowledge();
    const note = (filename: string, content: string) =>
      f.call('/ns/notes/upload', 'POST', { filename, content });
    await note('lighthouse.md', `The lighthouse: ${WORD}.`);
    await note('ferry.md', 'The ferry leaves at noon.');
    const folder = vectorsFolder(
      join(f.home, 'vectordb'),
      'project-proj-1:notes',
    );
    const file = join(folder, 'vectors.json');
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, -20));

    const next = await realKnowledge(f.home);
    const lost = async () =>
      (
        (await next.call('/ns/notes', 'GET')) as {
          id: string;
          filename: string;
          textLost?: true;
        }[]
      ).filter(({ textLost }) => textLost);
    const [ferry, ...others] = await lost();
    expect(ferry?.filename).toBe('ferry.md');
    expect(others).toEqual([]);
    // What came before the cut is found again, by itself.
    expect((await next.ask('Where is the lighthouse?')).sources).toEqual([
      'lighthouse.md',
    ]);
    expect(readdirSync(folder).sort()).toEqual([
      'vectors.json',
      'vectors.json.damaged',
    ]);

    await next.call(`/ns/notes/${ferry!.id}`, 'DELETE');
    await next.call('/ns/notes/upload', 'POST', {
      filename: 'ferry.md',
      content: 'The ferry leaves at noon.',
    });
    expect(await lost()).toEqual([]);
    expect(await next.search('ferry')).toContain('noon');
    expect(readdirSync(folder)).toEqual(['vectors.json']);
  });

  test('a cut-off file nobody needs any more goes', async () => {
    const f = await realKnowledge();
    const { id } = await f.add('lighthouse.md', `The lighthouse: ${WORD}.`);
    await f.call(`/${id}`, 'DELETE');
    const file = join(f.home, 'vectordb', 'project-proj-1', 'vectors.json');
    writeFileSync(file, `[{"text":"${WORD}`);
    const next = await realKnowledge(f.home);
    expect(await next.search('lighthouse')).toBe('[]');
    expect(next.holding(WORD)).toEqual([]);
  });
});
