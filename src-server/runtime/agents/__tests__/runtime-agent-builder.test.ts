import { MockLanguageModelV3 } from 'ai/test';
/**
 * archive#1426 fix round (independent verifier's fault injection): removing
 * `dispatchEvidenceSource: context.dispatchEvidenceSource` from the config
 * threaded at `runtime-agent-builder.ts` was caught by NOTHING — every
 * existing suite stayed green. This pins the forwarding directly: given a
 * `RuntimeAgentBuilderContext` carrying a `dispatchEvidenceSource` (and a
 * `logger`), the `AgentCreationConfig` passed to `framework.createAgent`
 * must carry that same source/logger through unchanged.
 */
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { SkillService } from '../../../services/agents/skill-service.js';
import { VoltAgentFramework } from '../../frameworks/voltagent-adapter.js';
import {
  buildRuntimeAgentInstance,
  prepareRuntimeAgentInstance,
} from '../runtime-agent-builder.js';
import { replaceRuntimeTemplateVariables } from '../runtime-template-variables.js';

const makeTempDir = trackTempDirs();

function fakeContext(overrides: Record<string, unknown> = {}) {
  const createAgent = vi.fn(
    async (
      _slug: string,
      _spec: unknown,
      _config: any,
      _options: { processedPrompt: () => string },
    ) => ({
      agent: { id: 'fake-agent' },
      tools: [],
      memoryAdapter: {},
      fixedTokens: { systemPromptTokens: 0, mcpServerTokens: 0 },
    }),
  );

  return {
    context: {
      agentSlug: 'writer',
      appConfig: { systemPrompt: '' },
      configLoader: {
        loadAgent: vi.fn(async () => ({
          name: 'writer',
          prompt: 'Be helpful.',
        })),
        getProjectHomeDir: () => '/tmp/station-test-home',
      },
      framework: { createAgent },
      skillService: {
        getSkillCatalogPrompt: () => '',
        getSkillTool: () => undefined,
      },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      approvalRegistry: {},
      mcpConfigs: new Map(),
      mcpConnectionStatus: new Map(),
      integrationMetadata: new Map(),
      toolNameMapping: new Map(),
      toolNameReverseMapping: new Map(),
      memoryAdapters: new Map(),
      agentFixedTokens: new Map(),
      agentTools: new Map(),
      globalToolRegistry: new Map(),
      agentHooksMap: new Map(),
      agentSpecs: new Map(),
      replaceTemplateVariables: (text: string) => text,
      ...overrides,
    } as any,
    createAgent,
  };
}

describe('prepareRuntimeAgentInstance forwards dispatch evidence wiring (station#1426 fix round)', () => {
  test('forwards the context dispatchEvidenceSource and logger into the AgentCreationConfig passed to framework.createAgent', async () => {
    const dispatchEvidenceSource = {
      getConnectionReadinessEvidence: vi.fn(async () => new Map()),
    };
    const { context, createAgent } = fakeContext({ dispatchEvidenceSource });

    await prepareRuntimeAgentInstance(context);

    expect(createAgent).toHaveBeenCalledTimes(1);
    const [, , agentCreationConfig] = createAgent.mock.calls[0]!;
    expect(agentCreationConfig.dispatchEvidenceSource).toBe(
      dispatchEvidenceSource,
    );
    expect(agentCreationConfig.logger).toBe(context.logger);
  });

  test('an absent dispatchEvidenceSource is forwarded as-is (undefined), never fabricated', async () => {
    const { context, createAgent } = fakeContext();

    await prepareRuntimeAgentInstance(context);

    const [, , agentCreationConfig] = createAgent.mock.calls[0]!;
    expect(agentCreationConfig.dispatchEvidenceSource).toBeUndefined();
  });
});

test('Station-built prompts expand defaults before the authored Agent instructions', async () => {
  const appConfig = {
    defaultModel: 'fixture',
    invokeModel: 'fixture',
    structureModel: 'fixture',
    systemPrompt: 'S1 {{project}}',
    templateVariables: [
      { key: 'project', type: 'static' as const, value: 'Demo' },
    ],
  };
  const { context, createAgent } = fakeContext({
    appConfig,
    replaceTemplateVariables: (text: string) =>
      replaceRuntimeTemplateVariables(text, appConfig),
  });
  await prepareRuntimeAgentInstance(context);
  expect(createAgent.mock.calls[0]?.[3].processedPrompt()).toBe(
    'S1 Demo\n\nBe helpful.',
  );
});

test('instructions name the skills there are now, not those at set-up', async () => {
  let catalog = '';
  const { context, createAgent } = fakeContext({
    skillService: {
      getSkillCatalogPrompt: () => catalog,
      getSkillTool: () => undefined,
    },
  });
  await prepareRuntimeAgentInstance(context);
  const options = createAgent.mock.calls[0]![3] as unknown as {
    processedPrompt: () => string;
    templatePrompt: { instructions: string };
  };
  expect(options.templatePrompt.instructions).toBe('Be helpful.');
  catalog = 'Skills: hand-over';
  expect(options.processedPrompt()).toBe('Be helpful.\n\nSkills: hand-over');
  // The live chat reads this one.
  expect(options.templatePrompt.instructions).toBe(
    'Be helpful.\n\nSkills: hand-over',
  );
});

test.each<{ skills: string[] | undefined; expected: string[] }>([
  { skills: undefined, expected: [] },
  { skills: [], expected: [] },
  { skills: ['review'], expected: ['review'] },
  { skills: ['review', 'notes'], expected: ['review', 'notes'] },
])(
  'a Station turn discloses and activates only $expected',
  async ({ skills, expected }) => {
    const projectHomeDir = makeTempDir('station-skill-turn-');
    const configLoader = new ConfigLoader({ projectHomeDir });

    const framework = new VoltAgentFramework();
    const { context } = fakeContext({
      configLoader,
      framework,
      approvalRegistry: undefined,
    });
    const skillService = new SkillService(configLoader, context.logger);
    context.skillService = skillService;
    for (const name of ['review', 'notes']) {
      expect(
        await skillService.createLocalSkill(
          {
            name,
            description: `Catalog entry for ${name}`,
            body: `Body for ${name}`,
          },
          projectHomeDir,
        ),
      ).toMatchObject({ success: true });
    }
    await skillService.discoverSkills(projectHomeDir);
    const sources = Object.fromEntries(
      skillService
        .listSkills()
        .filter((s) => skills?.includes(s.name))
        .map((s) => [s.name, s.sourceId]),
    );
    await configLoader.createAgent({
      name: 'Writer',
      prompt: 'Answer briefly.',
      skills,
      ...(skills?.length && {
        skillBindings: {
          mode:
            skills.length === 2 ? ('inherit' as const) : ('selected' as const),
          sources,
        },
      }),
      tools: { mcpServers: [], autoApprove: ['activate_skill'] },
    });
    const model = new MockLanguageModelV3({
      doGenerate: async ({ prompt, tools }) => {
        const call =
          tools?.some((t) => t.name === 'activate_skill') &&
          !prompt.some((message) => message.role === 'tool');
        return {
          content: call
            ? [
                {
                  type: 'tool-call',
                  toolCallId: 'activate',
                  toolName: 'activate_skill',
                  input: JSON.stringify({ name: 'review' }),
                },
              ]
            : [{ type: 'text', text: 'Done' }],
          finishReason: call
            ? { unified: 'tool-calls', raw: 'tool-calls' }
            : { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });
    vi.spyOn(framework, 'createModel').mockResolvedValue(model);
    vi.spyOn(framework, 'loadTools').mockResolvedValue([]);
    const agent = await buildRuntimeAgentInstance(context);
    expect(context.globalToolRegistry.has('activate_skill')).toBe(false);
    await agent.generateText('Hi', { userId: 'owner', conversationId: 'c1' });
    const first = model.doGenerateCalls[0]!;
    const prompt = JSON.stringify(first.prompt);
    for (const name of ['review', 'notes']) {
      expect(prompt.includes(`Catalog entry for ${name}`)).toBe(
        expected.includes(name),
      );
    }
    expect(
      first.tools?.some((tool) => tool.name === 'activate_skill') ?? false,
    ).toBe(expected.length > 0);
    if (expected.length)
      expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain(
        'Body for review',
      );
  },
);
