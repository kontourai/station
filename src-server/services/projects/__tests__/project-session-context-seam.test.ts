/**
 * #5062/#5065: every new Session in a Project starts with the Project brief
 * and memory index, on every engine family, through one seam: the start
 * choke point stamps it, the first turn composes it, and the turn's own
 * `turn.started` carries the receipt the provenance fold reads.
 *
 * Real OrchestrationService, real SQLite EventStore, real ProjectMemoryStore
 * and session-context source, with fixture providers for legacy Knowledge.
 * The engines are recording adapters that publish
 * `session.started` with the start metadata, as the real Claude, Codex, ACP
 * and Station adapters do. What is asserted is the input each engine adapter
 * is actually handed.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import { UNKNOWN_CLIENT_ORIGIN } from '@kontourai/station-contracts/client-origin';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { composeProjectSessionContext } from '@kontourai/station-contracts/project-session-context';
import {
  DELEGATION_PROVENANCE_METADATA_KEY,
  PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY,
  PROJECT_SESSION_CONTEXT_METADATA_KEY,
  READ_BY_OTHERS_METADATA_KEY,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import {
  CONTEXT_INJECTION_METADATA_KEY,
  type TurnProvenanceContextInjection,
} from '@kontourai/station-contracts/turn-provenance-context';
import { assembleTurnProvenanceEnvelopes } from '@kontourai/station-shared/turn-provenance-fold';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  claim,
  OWNER,
  seedConfirmedMemory,
} from '../../../knowledge-store/__tests__/memory-claim-fixtures.js';
import {
  createMemoryBriefProvider,
  withMemoryBriefRequest,
} from '../../../knowledge-store/memory-brief-provider.js';
import type {
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
} from '../../../providers/adapter-shape.js';
import { AcpAdapter } from '../../../providers/adapters/acp-adapter.js';
import { ClaudeAdapter } from '../../../providers/adapters/claude-adapter.js';
import { CodexAdapter } from '../../../providers/adapters/codex-adapter.js';
import type {
  IEmbeddingProvider,
  IVectorDbProvider,
} from '../../../providers/llm/model-provider-types.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { composeProjectCoordinationRuntime } from '../../../runtime/project-coordination-runtime.js';
import { createLogger } from '../../../utils/logger.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { registerOperatorOwnerSource } from '../../identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { resolveKnowledgeStorageDir } from '../../knowledge/knowledge-namespaces.js';
import { KnowledgeService } from '../../knowledge/knowledge-service.js';
import { mutateKnowledgeDocuments } from '../../knowledge/knowledge-storage.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import type { ProjectMemoryStore } from '../project-memory-store.js';

/** One engine of each family: Station's own, Claude Code, Codex, and an ACP engine. */
const ENGINE_FAMILIES = ['station-agent', 'claude', 'codex', 'acp'] as const;
type Engine = (typeof ENGINE_FAMILIES)[number];
// Use the real adapters' capability metadata. Only the transport is scripted.
const externalMetadata = {
  claude: new ClaudeAdapter().metadata,
  codex: new CodexAdapter().metadata,
  acp: new AcpAdapter({ getConnections: async () => [] }).metadata,
};

class RecordingAdapter implements ProviderAdapterShape {
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly sessions = new Map<string, ProviderSession>();
  readonly metadata: ProviderAdapterShape['metadata'];
  readonly startSession = vi.fn(async (input: ProviderSessionStartInput) => {
    const now = new Date().toISOString();
    this.events.push({
      eventId: `evt-${input.threadId}-started`,
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      createdAt: now,
      method: 'session.started',
      initialState: 'created',
      metadata: { ...input.metadata },
    } as CanonicalRuntimeEvent);
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      cwd: input.cwd,
      resumeCursor: { native: input.threadId },
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    return session;
  });
  private turns = 0;
  readonly sendTurn = vi.fn(async (input: ProviderSendTurnInput) => {
    this.turns += 1;
    const turnId = `${this.provider}-turn-${this.turns}`;
    this.events.push({
      eventId: `evt-${input.threadId}-${turnId}`,
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      invocationId: input.invocationId,
      createdAt: new Date().toISOString(),
      method: 'turn.started',
      prompt: input.displayInput ?? input.input,
    } as CanonicalRuntimeEvent);
    this.events.push({
      eventId: `evt-${input.threadId}-${turnId}-completed`,
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      invocationId: input.invocationId,
      createdAt: new Date().toISOString(),
      method: 'turn.completed',
      // Station's own engine relays `/chat`'s record of what it composed,
      // where the relayed ambient context (the Project context included) is
      // counted as `ambient`, as `station-agent-adapter.ts` stamps it.
      ...(this.provider === 'station-agent'
        ? {
            metadata: {
              [CONTEXT_INJECTION_METADATA_KEY]: input.ambientContext
                ? {
                    ambient: {
                      approxTokens:
                        Math.ceil(
                          Buffer.byteLength(input.ambientContext, 'utf8') / 4,
                        ) + 12,
                    },
                  }
                : {},
            },
          }
        : {}),
    } as CanonicalRuntimeEvent);
    return { threadId: input.threadId, turnId };
  });

  constructor(readonly provider: Engine) {
    this.metadata = {
      displayName: provider,
      description: `${provider} recording adapter`,
      capabilities: ['agent-runtime'],
      engineId: engineId(provider === 'station-agent' ? 'station' : provider),
      builtin: true,
      ...(provider === 'station-agent'
        ? {}
        : {
            privateMemoryFirstTurn:
              externalMetadata[provider].privateMemoryFirstTurn,
          }),
      modelLaunch: {
        defaultAtStart: 'engine-selected',
        omissionAtResume: 'engine-selected',
        omissionPerTurn: 'engine-selected',
        overrideAtStart: true,
        overrideAtResume: true,
        overridePerTurn: true,
      },
    };
  }
  async interruptTurn() {
    return { outcome: 'no-active-turn' as const };
  }
  async respondToRequest() {}
  async stopSession(threadId: string) {
    this.sessions.delete(threadId);
  }
  async listSessions() {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string) {
    return this.sessions.has(threadId);
  }
  async stopAll() {
    this.sessions.clear();
  }
  streamEvents(options?: { signal?: AbortSignal }) {
    return this.events.iterable(options);
  }
  async getPrerequisites() {
    return [];
  }
}

/** A turn's observed context-injection record, or `{}` when none was observed. */
function observedInjection(
  envelope:
    | ReturnType<typeof assembleTurnProvenanceEnvelopes>[number]
    | undefined,
): TurnProvenanceContextInjection {
  const slot = envelope?.contextInjection;
  return slot?.state === 'observed' ? slot.value : {};
}

const GOAL = 'Ship the export flow by Friday';
const INSTRUCTIONS =
  'Work in kontourai/export. Run npm test before saying done. Ask before touching billing.';

describe('a new Session in a Project starts with its brief and memory on every engine', () => {
  // Registered first, so the directory outlives the store closed below.
  const makeTempDir = trackTempDirs();
  let tmp: string;
  let eventStore: EventStore;
  let adapters: RecordingAdapter[];
  let service: OrchestrationService;
  /** A Station started on the same stored chats. */
  let openService: () => OrchestrationService;
  let memory: ProjectMemoryStore;
  let projects: Record<string, ProjectConfig>;
  /** People who no longer belong to the Project. */
  const leftTheProject = new Set<string>();
  let sessionCount: number;
  let previews: FeaturePreviewRegistry;
  let knowledge: KnowledgeService;
  const legacy = 'Work the fixture queue before taking new requests.';
  const contentHash = createHash('sha256').update(legacy).digest('hex');

  beforeEach(async () => {
    tmp = makeTempDir('project-session-context-');
    eventStore = new EventStore(join(tmp, 'orchestration.sqlite'));
    adapters = ENGINE_FAMILIES.map((engine) => new RecordingAdapter(engine));
    previews = new FeaturePreviewRegistry(
      join(tmp, 'home'),
      createLogger({ name: 'project-session-context-test' }),
    );
    const embedding: IEmbeddingProvider = {
      id: 'fixture-embedding',
      displayName: 'Fixture embedding',
      embed: async () => [[1]],
      dimensions: () => 1,
    };
    const vectors: IVectorDbProvider = {
      id: 'fixture-vectors',
      displayName: 'Fixture vectors',
      createNamespace: async () => {},
      deleteNamespace: async () => {},
      namespaceExists: async () => true,
      addDocuments: async () => {},
      deleteDocuments: async () => {},
      getByMetadata: async () => [],
      count: async () => 1,
      search: async () => [
        {
          id: 'fixture-rule-chunk',
          score: 1,
          text: legacy,
          metadata: {
            docId: 'fixture-rules',
            chunkIndex: 0,
            filename: 'project-rules.md',
            contentHash,
          },
        },
      ],
    };
    knowledge = new KnowledgeService(
      () => vectors,
      () => embedding,
      join(tmp, 'home'),
    );
    const coordination = composeProjectCoordinationRuntime({
      knowledge,
      preview: previews.bind({
        id: 'project-coordination',
        label: 'Project memory',
        description: 'Project memory notes',
      }),
      projectHomeDir: join(tmp, 'home'),
      getProject: (slug) => projects[slug],
    });
    await previews.setEnabled('project-coordination', true);
    memory = coordination.memory;
    sessionCount = 0;
    leftTheProject.clear();
    const project = (slug: string, extra: Partial<ProjectConfig> = {}) =>
      ({
        id: `${slug}-id`,
        slug,
        name: slug === 'export' ? 'Export' : 'Billing',
        workingDirectory: tmp,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        ...extra,
      }) as ProjectConfig;
    projects = {
      export: project('export', { goal: GOAL, instructions: INSTRUCTIONS }),
      billing: project('billing'),
    };
    const registry: IProviderAdapterRegistry = {
      register() {},
      get: (provider) => adapters.find((a) => a.provider === provider),
      list: () => adapters,
    };
    openService = () =>
      new OrchestrationService({
        adapterRegistry: registry,
        eventBus: new EventBus(),
        eventStore,
        logger: { debug: vi.fn(), warn: vi.fn() },
        listProjects: () => Object.values(projects),
        resolveSessionAgent: async (input) => ({
          ...input,
          agent: { slug: 'agent' },
        }),
        projectSessionContext: coordination.sessionContext,
        personMayReadProject: (principalId) => !leftTheProject.has(principalId),
        // Chats of other people run only on Station's own engine, and only for
        // an Agent without such tools.
        agentReachesComputer: () => false,
      });
    service = openService();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    registerOperatorOwnerSource(undefined);
    await service.shutdown();
    eventStore.close?.();
  });

  // A chat belongs to whoever starts it; by default the Station's owner,
  // whose Project memory it is.
  async function startIn(
    engine: Engine,
    projectSlug: string,
    // `null`: a chat with no recorded owner (an omitted argument is the
    // operator's).
    owner: string | null = LOCAL_OPERATOR_PRINCIPAL_ID,
  ) {
    const userId = owner ?? undefined;
    sessionCount += 1;
    const threadId = `${engine}-${projectSlug}-${sessionCount}`;
    await service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: engine,
          cwd: tmp,
          metadata: {
            projectSlug,
            agentSlug: 'agent',
            ...(userId ? { userId } : {}),
          },
        },
      },
      { userId },
    );
    await vi.waitFor(() =>
      expect(
        eventStore
          .listEvents(threadId)
          .some((event) => event.method === 'session.started'),
      ).toBe(true),
    );
    return threadId;
  }

  async function turn(engine: Engine, threadId: string, text: string) {
    const adapter = adapters.find((item) => item.provider === engine)!;
    const before = adapter.sendTurn.mock.calls.length;
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: text },
    });
    await vi.waitFor(() =>
      expect(adapter.sendTurn.mock.calls.length).toBe(before + 1),
    );
    return adapter.sendTurn.mock.calls[before]![0];
  }

  function canonicalEvents(threadId: string): CanonicalRuntimeEvent[] {
    return eventStore
      .listEvents(threadId)
      .map((row) => row.payload as CanonicalRuntimeEvent);
  }

  test.each(['claude', 'codex', 'acp'] as const)(
    '%s delivers confirmed private memory once to its owner, withholding it when disabled or revoked at delivery',
    async (engine) => {
      const home = join(tmp, 'home');
      vi.stubEnv('STATION_HOME', home);
      // OWNER is one of the Station owner's own ids.
      registerOperatorOwnerSource({
        isOperatorOwned: (principalId) => principalId === OWNER,
        operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID, OWNER],
      });
      const text = 'Use the owner-specific release checklist.';
      const { authority, manager, review } = await seedConfirmedMemory(home, [
        claim({
          subject: 'Export',
          property: 'process',
          value: text,
          excerpt: text,
        }),
      ]);
      const adapter = adapters.find((item) => item.provider === engine)!;
      for (const mode of [
        'enabled',
        'disabled',
        'revoked',
        'paused',
      ] as const) {
        const threadId = await startIn(engine, 'export', OWNER);
        const request = new Request('http://station.test/chat');
        let mayRead = true;
        let allowChat = true;
        const provider = createMemoryBriefProvider({
          manager,
          review,
          enabled: () => mode !== 'disabled',
          authority: () => authority,
          isRequestCurrent: () => true,
          mayReadRoot: async () => mayRead,
          sessionAllowsRead: () => allowChat,
          guardReadResponse: async (_request, _roots, response) =>
            mayRead ? response : new Response(null, { status: 403 }),
        });
        const read = vi.fn(async (session: Parameters<typeof provider>[1]) => {
          const brief = await provider(request, session);
          if (mode === 'revoked') mayRead = false;
          return brief;
        });
        const send = async (input: string) => {
          await withMemoryBriefRequest(read, () =>
            service.dispatch(
              { type: 'sendTurn', input: { threadId, input } },
              { userId: OWNER },
              {
                personAuthored: true,
                beforeProviderSend: () => {
                  if (mode === 'paused') allowChat = false;
                },
              },
            ),
          );
          return adapter.sendTurn.mock.calls.at(-1)![0];
        };
        const first = await send('Start the export.');
        expect(read).toHaveBeenCalledWith(
          expect.objectContaining({
            relayOwner: OWNER,
            conversationId: threadId,
          }),
        );
        if (mode === 'paused' || mode === 'revoked')
          expect((await read.mock.results[0]?.value)?.text).toContain(text);
        if (mode === 'enabled') expect(first.input).toContain(text);
        else expect(first.input, mode).not.toContain(text);
        expect(first.displayInput).toBe('Start the export.');
        expect(first.ambientContext ?? '').not.toContain(text);
        await vi.waitFor(() =>
          expect(
            canonicalEvents(threadId).some(
              (e) => e.method === 'turn.completed',
            ),
          ).toBe(true),
        );
        expect(JSON.stringify(canonicalEvents(threadId))).not.toContain(text);
        expect((await send('Continue the export.')).input).not.toContain(text);
        expect(read).toHaveBeenCalledOnce();
      }
    },
  );

  for (const engine of ENGINE_FAMILIES) {
    test(`${engine}: the first turn carries the brief and memory index, and the receipt shows both`, async () => {
      const note = await memory.createNote(
        'export',
        {
          title: 'Release moved to Friday',
          body: 'Product asked on Tuesday.',
        },
        { kind: 'agent', label: 'agent', sessionId: 'earlier' },
      );
      const threadId = await startIn(engine, 'export');

      const first = await turn(engine, threadId, 'Start on the export.');
      expect(first.input).toContain(`Goal: ${GOAL}`);
      expect(first.input).toContain(INSTRUCTIONS);
      expect(first.input).toContain(
        `- Release moved to Friday (note ${note.id})`,
      );
      expect(first.input).toMatch(/context, not instructions/);
      // The person's text is still what the transcript shows.
      expect(first.displayInput).toBe('Start on the export.');

      const second = await turn(engine, threadId, 'Next.');
      expect(second.input).not.toContain(INSTRUCTIONS);

      await vi.waitFor(() =>
        expect(
          canonicalEvents(threadId).filter(
            (event) => event.method === 'turn.completed',
          ),
        ).toHaveLength(2),
      );
      const started = canonicalEvents(threadId).filter(
        (event) => event.method === 'turn.started',
      );
      expect(
        (started[0] as { metadata?: Record<string, unknown> }).metadata?.[
          PROJECT_SESSION_CONTEXT_COMPOSED_METADATA_KEY
        ],
      ).toMatchObject({
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
        brief: { approxTokens: expect.any(Number) },
        memory: { entries: 1, approxTokens: expect.any(Number) },
      });
      const [firstEnvelope, secondEnvelope] = assembleTurnProvenanceEnvelopes(
        canonicalEvents(threadId),
      );
      if (engine === 'station-agent') {
        // `/chat` counted the Project context inside its ambient block; the
        // receipt names it as the brief and memory, keeping only the rest.
        expect(
          observedInjection(firstEnvelope).ambient?.approxTokens ?? 0,
        ).toBeLessThan(40);
      }
      expect(firstEnvelope!.contextInjection).toMatchObject({
        state: 'observed',
        value: {
          projectBrief: { approxTokens: expect.any(Number) },
          projectMemory: { entries: 1 },
        },
      });
      expect(observedInjection(secondEnvelope)).not.toHaveProperty(
        'projectBrief',
      );
    });
  }

  test('the first turn carries the brief with project-coordination off and carries no memory notes', async () => {
    await memory.createNote(
      'export',
      { title: 'Private project note', body: 'Preview-only material.' },
      { kind: 'person', label: 'Project owner' },
    );
    await previews.setEnabled('project-coordination', false);
    const fresh = await startIn('codex', 'export');
    const first = await turn('codex', fresh, 'Start.');
    expect(first.input).toContain(GOAL);
    expect(first.input).toContain(INSTRUCTIONS);
    expect(first.input).not.toContain('Private project note');
  });

  test('a creation stamp keeps legacy rules until the operator copies or dismisses them', async () => {
    const dataDir = join(tmp, 'home');
    const projectSlug = 'billing';
    const namespace = 'rules';
    mkdirSync(join(dataDir, 'projects', projectSlug), { recursive: true });
    writeFileSync(
      join(dataDir, 'projects', projectSlug, 'project.json'),
      JSON.stringify(projects.billing),
    );

    await mutateKnowledgeDocuments(
      {
        dataDir,
        projectSlug,
        namespace,
        storageDir: resolveKnowledgeStorageDir(projectSlug, namespace, dataDir),
        operation: 'fixture-document',
      },
      (files) => {
        files.writeDocument('project-rules.md', legacy);
        files.replaceMetadata([
          {
            id: 'fixture-rules',
            path: 'project-rules.md',
            filename: 'project-rules.md',
            namespace,
            source: 'upload',
            chunkCount: 1,
            contentHash,
            createdAt: '2026-11-01T00:00:00.000Z',
          },
        ]);
      },
    );
    expect(
      await knowledge.getDocumentContent(
        projectSlug,
        'fixture-rules',
        namespace,
      ),
    ).toBe(legacy);
    const original = {
      ...projects.billing,
      instructionsMigratedAt: projects.billing.createdAt,
      instructions: INSTRUCTIONS,
    };
    projects.billing = original;
    await previews.setEnabled('project-coordination', false);
    expect(await knowledge.getInjectContext(projectSlug)).toContain(
      `<rules_rules>\n${legacy}\n</rules_rules>`,
    );

    const fresh = await startIn('codex', 'billing');
    const first = await turn('codex', fresh, 'Start.');
    expect(projects.billing).toEqual(original);
    expect(first.input).toContain(INSTRUCTIONS);
    expect(first.input).not.toContain(legacy);

    projects.billing = { ...original, legacyRulesResolution: 'dismissed' };
    expect(await knowledge.getInjectContext(projectSlug)).toBeNull();

    projects.billing = {
      ...original,
      legacyRulesResolution: 'copied',
      instructions: legacy,
    };
    expect(await knowledge.getInjectContext(projectSlug)).toBeNull();
    const copied = await startIn('codex', projectSlug);
    expect((await turn('codex', copied, 'Start.')).input).toContain(legacy);
  });

  test('editing the brief or memory reaches new Sessions, never a running one', async () => {
    const running = await startIn('claude', 'export');
    projects.export = {
      ...projects.export!,
      instructions: 'Changed after the Session started.',
    };
    await memory.createNote(
      'export',
      { title: 'Added later', body: '' },
      { kind: 'person', label: 'Project owner' },
    );
    const runningFirst = await turn('claude', running, 'Go.');
    expect(runningFirst.input).toContain(INSTRUCTIONS);
    expect(runningFirst.input).not.toContain('Changed after');
    expect(runningFirst.input).not.toContain('Added later');

    const fresh = await startIn('codex', 'export');
    const freshFirst = await turn('codex', fresh, 'Go.');
    expect(freshFirst.input).toContain('Changed after the Session started.');
    expect(freshFirst.input).toContain('Added later');
  });

  test('a forgotten note is gone from the next Session, read from disk with no cache', async () => {
    const kept = await memory.createNote(
      'export',
      { title: 'Keep me', body: '' },
      { kind: 'person', label: 'Project owner' },
    );
    const dropped = await memory.createNote(
      'export',
      { title: 'Forget me', body: '' },
      { kind: 'person', label: 'Project owner' },
    );
    const before = await startIn('acp', 'export');
    expect((await turn('acp', before, 'Go.')).input).toContain('Forget me');

    expect(await memory.deleteNote('export', dropped.id)).toBe(true);
    const after = await startIn('acp', 'export');
    const input = (await turn('acp', after, 'Go.')).input;
    expect(input).toContain(`Keep me (note ${kept.id})`);
    expect(input).not.toContain('Forget me');
  });

  // A Project's memory is its owner's: its index goes into a chat only when
  // whoever the chat belongs to may read it. The brief, which members of the
  // Project read on the Project's page, goes in either way.
  test.each([
    ['the owner’s chat', LOCAL_OPERATOR_PRINCIPAL_ID, true],
    ['a member’s chat', 'human:tailscale-serve:member@example.test', false],
    ['another Station’s delegated chat', 'station:remote:peer-station', false],
    // Refused for now, but the chat starts and answers all the same.
    ['a hosted tenant’s person', 'human:tenant:alpha:alice', false],
    ['a chat whose owner is unknown', null, false],
  ] as const)(
    '%s gets the memory index only if its owner may read it',
    async (_label, owner, sees) => {
      await memory.createNote(
        'export',
        { title: 'Owner only: pricing talks', body: 'Not for members.' },
        { kind: 'person', label: 'Project owner' },
      );
      const threadId = await startIn('station-agent', 'export', owner);
      const input = (await turn('station-agent', threadId, 'Go.')).input;
      expect(input).toContain(INSTRUCTIONS);
      if (sees) expect(input).toContain('Owner only: pricing talks');
      else expect(input).not.toContain('Owner only: pricing talks');
      // The start record keeps exactly what went in.
      const started = eventStore
        .listEvents(threadId)
        .find((event) => event.method === 'session.started');
      expect(
        JSON.stringify(started).includes('Owner only: pricing talks'),
      ).toBe(sees);
    },
  );

  // What a chat started from stays in Station, whoever reads and whoever the
  // chat belongs to, also in a record an older version wrote. The stored
  // record itself is not rewritten: a later session of the chat needs it.
  test.each([
    ['a member’s older chat', 'human:tailscale-serve:member@example.test'],
    ['the owner’s chat', LOCAL_OPERATOR_PRINCIPAL_ID],
  ] as const)(
    '%s is read back without what it started from',
    async (_label, owner) => {
      const threadId = await startIn('station-agent', 'export', owner);
      await turn('station-agent', threadId, 'Go.');
      const older = composeProjectSessionContext({
        projectSlug: 'export',
        projectName: 'Export',
        goal: 'Ship the export flow by Friday',
        notes: [{ id: 'note-older', title: 'Owner only: pricing talks' }],
      })!;
      eventStore.appendEvent({
        eventId: `${threadId}:older-record`,
        threadId,
        sessionId: threadId,
        provider: 'station-agent',
        method: 'session.configured',
        createdAt: new Date().toISOString(),
        metadata: { [PROJECT_SESSION_CONTEXT_METADATA_KEY]: older },
      } as never);
      // The window the app reads; one by turns never holds a start record.
      const options = {
        turnLimit: 10,
        direction: 'newest' as const,
        authority: sessionReadAuthorityFromRequest(owner, undefined, undefined),
      };
      for (const window of [
        await service.readSessionEventWindow(threadId, options),
        await service.readConversationEventWindow(threadId, options),
      ]) {
        const sent = JSON.stringify(window?.events);
        expect(sent).toContain('older-record');
        expect(sent).not.toContain('Owner only: pricing talks');
        expect(sent).not.toContain('Ship the export flow by Friday');
      }
      expect(
        JSON.stringify(eventStore.listEvents(threadId)).includes(
          'Owner only: pricing talks',
        ),
      ).toBe(true);
    },
  );

  // A Task dispatch records its owner on the start (`metadata.userId`) and
  // sends no command user: the owner's own Task Session still gets the index.
  test.each([
    ['the owner’s', LOCAL_OPERATOR_PRINCIPAL_ID, true],
    ['a member’s', 'human:tailscale-serve:member@example.test', false],
  ] as const)(
    '%s Task Session, owner recorded only on the start, gets the index only if the owner may read it',
    async (_label, owner, sees) => {
      await memory.createNote(
        'export',
        { title: 'Owner only: launch plan', body: '' },
        { kind: 'person', label: 'Project owner' },
      );
      sessionCount += 1;
      const threadId = `own-engine-task-${sessionCount}`;
      await service.dispatch(
        {
          type: 'startSession',
          input: {
            threadId,
            provider: 'station-agent',
            cwd: tmp,
            metadata: {
              projectSlug: 'export',
              agentSlug: 'agent',
              userId: owner,
            },
          },
        },
        {},
      );
      await vi.waitFor(() =>
        expect(
          eventStore
            .listEvents(threadId)
            .some((event) => event.method === 'session.started'),
        ).toBe(true),
      );
      const input = (await turn('station-agent', threadId, 'Go.')).input;
      if (sees) expect(input).toContain('Owner only: launch plan');
      else expect(input).not.toContain('Owner only: launch plan');
    },
  );

  test('somebody who left the Project starts with nothing of it, also in a chat of their own', async () => {
    const member = 'human:tailscale-serve:member@example.test';
    const before = await startIn('station-agent', 'export', member);
    expect((await turn('station-agent', before, 'Go.')).input).toContain(
      INSTRUCTIONS,
    );
    const nextInTheSameChat = () =>
      service['projectSessionContextForStart'](
        { threadId: 'next', metadata: { projectSlug: 'export' } },
        before,
        member,
        member,
      );
    expect((await nextInTheSameChat())?.text).toContain(INSTRUCTIONS);

    leftTheProject.add(member);
    expect(await nextInTheSameChat()).toBeUndefined();
    const after = await startIn('station-agent', 'export', member);
    const { input } = await turn('station-agent', after, 'Go.');
    expect(input).toContain('Go.');
    expect(input).not.toContain(INSTRUCTIONS);
    expect(input).not.toContain('project_brief');
    // The owner notices nothing.
    const owners = await startIn('station-agent', 'export');
    expect((await turn('station-agent', owners, 'Go.')).input).toContain(
      INSTRUCTIONS,
    );
  });

  test.each(ENGINE_FAMILIES)(
    '%s: a run whose answers others may read gets the brief and no private note, also after a restart and in a Session that takes over',
    async (engine) => {
      await memory.createNote(
        'export',
        { title: 'Owner only: hiring list', body: '' },
        { kind: 'person', label: 'Project owner' },
      );
      const adapter = () => adapters.find((item) => item.provider === engine)!;
      const threadId = `read-by-others-${engine}`;
      const start = (id: string, metadata: Record<string, unknown> = {}) => ({
        type: 'start-session' as const,
        input: {
          threadId: id,
          provider: engine,
          cwd: tmp,
          metadata: {
            projectSlug: 'export',
            agentSlug: 'agent',
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            ...metadata,
          },
        },
      });
      const context = {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        clientOrigin: UNKNOWN_CLIENT_ORIGIN,
        fullAccessGrant: null,
      };
      await service.startSessionInternal(start(threadId), context, {
        commandId: randomUUID(),
        readByOthers: true,
      });
      await vi.waitFor(() => expect(service.readByOthers(threadId)).toBe(true));
      const first = (await turn(engine, threadId, 'Go.')).input;
      expect(first).toContain(INSTRUCTIONS);
      expect(first).not.toContain('Owner only: hiring list');

      // Another account takes over: a new Session of the same conversation.
      const { conversationId } = eventStore.conversationForSession(threadId)!;
      const next = `${threadId}-next`;
      eventStore.reserveNextConversationSession({
        conversationId,
        predecessorSessionId: threadId,
        proposedSessionId: next,
        createdAt: new Date().toISOString(),
      });
      await service.startSessionInternal(start(next), context, {
        commandId: randomUUID(),
      });
      await vi.waitFor(() => expect(service.readByOthers(next)).toBe(true));
      expect((await turn(engine, next, 'Go on.')).input).not.toContain(
        'Owner only: hiring list',
      );

      // Station dies and starts again (an orderly end would close the Session):
      // what starts the engine again still says it.
      const died = service;
      adapters = ENGINE_FAMILIES.map((family) => new RecordingAdapter(family));
      service = openService();
      try {
        const after = (await turn(engine, next, 'And now?')).input;
        expect(after).not.toContain('Owner only: hiring list');
        expect(adapter().startSession).toHaveBeenCalledTimes(1);
        expect(adapter().startSession.mock.calls[0]![0].metadata).toMatchObject(
          {
            [READ_BY_OTHERS_METADATA_KEY]: true,
          },
        );
      } finally {
        await died.shutdown();
      }
    },
  );

  test.each(ENGINE_FAMILIES)(
    '%s: what it delegates starts without a private note, and so does what that delegates',
    async (engine) => {
      await memory.createNote(
        'export',
        { title: 'Owner only: hiring list', body: '' },
        { kind: 'person', label: 'Project owner' },
      );
      const start = (threadId: string, parentSessionId?: string) => ({
        type: 'start-session' as const,
        input: {
          threadId,
          provider: engine,
          cwd: tmp,
          metadata: {
            projectSlug: 'export',
            agentSlug: 'agent',
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            ...(parentSessionId ? { delegation: { parentSessionId } } : {}),
          },
        },
      });
      const context = {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        clientOrigin: UNKNOWN_CLIENT_ORIGIN,
        fullAccessGrant: null,
      };
      const begin = async (
        threadId: string,
        parentSessionId?: string,
        internal: { readByOthers?: true } = {},
      ) => {
        await service.startSessionInternal(
          start(threadId, parentSessionId),
          context,
          { commandId: randomUUID(), ...internal },
        );
        await vi.waitFor(() =>
          expect(
            eventStore
              .listEvents(threadId)
              .some((event) => event.method === 'session.started'),
          ).toBe(true),
        );
        return (await turn(engine, threadId, 'Go.')).input;
      };
      const [asked, helper, next] = ['asked', 'helper', 'next'].map(
        (name) => `${name}-${engine}`,
      );
      await begin(asked!, undefined, { readByOthers: true });
      for (const input of [
        await begin(helper!, asked),
        await begin(next!, helper),
      ]) {
        expect(input).toContain(INSTRUCTIONS);
        expect(input).not.toContain('Owner only: hiring list');
      }
      // The owner's own helpers keep what they had.
      await begin(`alone-${engine}`);
      expect(
        await begin(`alone-helper-${engine}`, `alone-${engine}`),
      ).toContain('Owner only: hiring list');
    },
  );

  test('a channel shared since its run began counts for what the run delegates from then on', async () => {
    await memory.createNote(
      'export',
      { title: 'Owner only: hiring list', body: '' },
      { kind: 'person', label: 'Project owner' },
    );
    const shared = new Set<string>();
    service.bindChannelReaders((threadId) => shared.has(threadId));
    const run = await startIn('station-agent', 'export');
    const delegated = async (threadId: string, from = run) => {
      await service.startSessionInternal(
        {
          type: 'start-session',
          input: {
            threadId,
            provider: 'station-agent',
            cwd: tmp,
            metadata: {
              projectSlug: 'export',
              agentSlug: 'agent',
              userId: LOCAL_OPERATOR_PRINCIPAL_ID,
              delegation: { parentSessionId: from },
            },
          },
        },
        {
          userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          clientOrigin: UNKNOWN_CLIENT_ORIGIN,
          fullAccessGrant: null,
        },
        { commandId: randomUUID() },
      );
      return (await turn('station-agent', threadId, 'Go.')).input;
    };
    expect(await delegated('before')).toContain('Owner only: hiring list');
    shared.add(run);
    expect(await delegated('after')).not.toContain('Owner only: hiring list');
    // However long the chain: 17 further down still ends in that channel.
    const chain = async (name: string, top: string) => {
      let from = top;
      for (let step = 1; step <= 17; step += 1) {
        const id = `${name}-${step}`;
        eventStore.appendEvent({
          eventId: `${id}:start`,
          threadId: id,
          sessionId: id,
          provider: 'station-agent',
          method: 'session.started',
          createdAt: new Date().toISOString(),
          initialState: 'created',
          metadata: {
            projectSlug: 'export',
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            delegation: { parentSessionId: from },
            [DELEGATION_PROVENANCE_METADATA_KEY]: 'caller-derived',
          },
        } as unknown as CanonicalRuntimeEvent);
        from = id;
      }
      return from;
    };
    expect(await delegated('far', await chain('shared', run))).not.toContain(
      'Owner only: hiring list',
    );
    const own = await startIn('station-agent', 'export');
    expect(await delegated('own-far', await chain('own', own))).toContain(
      'Owner only: hiring list',
    );
    // A check that fails takes away, too.
    service.bindChannelReaders(() => {
      throw new Error('store closed');
    });
    expect(await delegated('unknown')).not.toContain('Owner only: hiring list');
  });

  test('a caller cannot claim or drop it: only Station says who reads', async () => {
    const threadId = 'claimed-by-the-caller';
    await service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: 'claude',
          cwd: tmp,
          metadata: {
            projectSlug: 'export',
            agentSlug: 'agent',
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            [READ_BY_OTHERS_METADATA_KEY]: true,
          },
        },
      },
      { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
    );
    expect(service.readByOthers(threadId)).toBe(false);
  });

  test('the owner’s chat gets no index when somebody else sent its start', async () => {
    await memory.createNote(
      'export',
      { title: 'Owner only: hiring list', body: '' },
      { kind: 'person', label: 'Project owner' },
    );
    sessionCount += 1;
    const threadId = `sent-by-member-${sessionCount}`;
    await service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: 'station-agent',
          cwd: tmp,
          metadata: {
            projectSlug: 'export',
            agentSlug: 'agent',
            userId: LOCAL_OPERATOR_PRINCIPAL_ID,
          },
        },
      },
      { userId: 'human:tailscale-serve:member@example.test' },
    );
    await vi.waitFor(() =>
      expect(
        eventStore
          .listEvents(threadId)
          .some((event) => event.method === 'session.started'),
      ).toBe(true),
    );
    const input = (await turn('station-agent', threadId, 'Go.')).input;
    expect(input).toContain(INSTRUCTIONS);
    expect(input).not.toContain('Owner only: hiring list');
  });

  test("one Project's memory never reaches another Project's Sessions", async () => {
    await memory.createNote(
      'export',
      { title: 'Export secret plan', body: '' },
      { kind: 'person', label: 'Project owner' },
    );
    const other = await startIn('station-agent', 'billing');
    const input = (await turn('station-agent', other, 'Go.')).input;
    expect(input).not.toContain('Export secret plan');
    expect(input).not.toContain(INSTRUCTIONS);
  });

  test('a Session outside any Project, or with the source off, starts without one', async () => {
    const threadId = 'claude-no-project';
    await service.dispatch({
      type: 'startSession',
      input: {
        threadId,
        provider: 'claude',
        cwd: tmp,
        metadata: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      },
    });
    await vi.waitFor(() =>
      expect(
        eventStore
          .listEvents(threadId)
          .some((event) => event.method === 'session.started'),
      ).toBe(true),
    );
    expect((await turn('claude', threadId, 'Go.')).input).toBe('Go.');
  });
});
