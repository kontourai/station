import { EventEmitter } from 'node:events';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_GRANT_PAIRING_SCOPE } from '@kontourai/station-contracts';
import { MCPLocalConnectionCustody } from '@kontourai/station-shared/mcp';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { buildPlugin } from '../../../routes/plugins/plugin-bundles.js';
import type { SkillService } from '../../../services/agents/skill-service.js';
import { ApprovalRegistry } from '../../../services/approvals/approval-registry.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { AgentPluginLoader } from '../../../services/plugins/agent-plugin-loader.js';
import { derivePluginConsentBasis } from '../../../services/plugins/plugin-install-consent.js';
import {
  installPluginFromSource,
  type PluginInstallTransactionDeps,
  uninstallInstalledPlugin,
} from '../../../services/plugins/plugin-install-transaction.js';
import { readPluginManifestFile } from '../../../services/plugins/plugin-manifest-loader.js';
import { createLogger } from '../../../utils/logger.js';
import { createRuntimeServiceBundle } from '../runtime-service-bootstrap.js';

const temp = trackTempDirs();
const logger = createLogger({ name: 'skill-enrollment', level: 'error' });
const stores = new Map<EventStore, ConfigLoader>();
afterEach(async () => {
  for (const [store, loader] of stores) {
    store.close();
    await loader.dispose();
  }
  stores.clear();
  vi.unstubAllEnvs();
});

async function boot(home: string) {
  vi.stubEnv('STATION_HOME', home);
  const store = new EventStore(join(home, 'events.sqlite'));
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  stores.set(store, configLoader);
  const journal = store.createPackageMcpAdmissionJournal();
  const agentPluginLoader = new AgentPluginLoader({
    projectHomeDir: home,
    journal: () => journal,
  });
  const { skillService }: { skillService: SkillService } =
    createRuntimeServiceBundle(
      {
        projectHomeDir: home,
        configLoader,
        agentPluginLoader,
        logger,
        port: 45167,
        eventBus: new EventBus(),
        orchestrationEventStore: store,
        approvalRegistry: new ApprovalRegistry(logger),
        tasks: () => [],
        environmentSecurityService: {
          authorizeCredential: () => false,
          credentialLocality: () => undefined,
          verifyCredential: () => false,
          identifyDevice: () => null,
          resolveGrantedScope: () => DEFAULT_GRANT_PAIRING_SCOPE,
        },
        monitoringEvents: new EventEmitter(),
        memoryAdapters: new Map(),
        activeAgents: new Map(),
        agentMetadataMap: new Map(),
        agentSpecs: new Map(),
        agentTools: new Map(),
        agentHooks: new Map(),
        mcpCustody: new MCPLocalConnectionCustody(),
        mcpConfigs: new Map(),
        mcpConnectionStatus: new Map(),
        integrationMetadata: new Map(),
        toolNameMapping: new Map(),
        resetAllRuntimeProjections: async (reset) => reset(),
        usageAggregatorRef: { get: () => undefined },
        persistEvent: async () => {},
        bootstrapVoiceAgent: async () => {},
        resolveVectorDbProvider: () => undefined,
        resolveEmbeddingProvider: () => undefined,
      },
      { createConnectionService: () => ({}), createACPManager: () => ({}) },
    );
  await skillService.discoverSkills(home, 'notes');
  const deps: PluginInstallTransactionDeps = {
    projectHomeDir: home,
    pluginsDir: join(home, 'plugins'),
    agentsDir: join(home, 'agents'),
    logger,
    packageMcpJournal: journal,
    buildPlugin: (dir, name, manifest) =>
      buildPlugin(dir, name, logger, manifest),
  };
  return {
    skillService,
    journal,
    async close() {
      await configLoader.dispose();
      store.close();
      stores.delete(store);
    },
    async install(source: string) {
      const manifest = await readPluginManifestFile(
        join(source, 'plugin.json'),
      );
      const basis = derivePluginConsentBasis(source, manifest);
      if (!basis) throw new Error('Could not review package');
      expect(basis.required).toEqual([]);
      await installPluginFromSource(source, [], deps, {
        consent: {
          kind: 'operator-decision',
          contentDigest: basis.contentDigest,
          permissions: basis.required,
          dependencies: basis.dependencies,
        },
      });
      await skillService.discoverSkills(home, 'notes');
    },
    remove: (id: string) => uninstallInstalledPlugin(id, deps),
    async assign(skills: string[]) {
      await configLoader.saveAgent('reader', {
        name: 'Reader',
        prompt: 'Inspect the supplied material.',
        skills,
      });
    },
    async selection() {
      return (await configLoader.loadAgent('reader')).skills;
    },
  };
}

test('a clean runtime offers no dependency Skills, even for a saved Builder reference', async () => {
  vi.stubEnv('FLOW_AGENTS_SKILLS_ROOT', undefined);
  const runtime = await boot(temp('station-plain-skills-'));
  await runtime.assign(['review-work']);
  const skills = runtime.skillService;
  expect(skills.listSkills().map((s) => s.name)).toEqual([]);
  expect(skills.getSkillCatalogPrompt(await runtime.selection())).toBe('');
  expect(
    await skills
      .getSkillTool(['review-work'])
      ?.execute({ name: 'review-work' }),
  ).toHaveProperty('error');
});

test('an operator can supply one root and remove it without losing local or Project Skills', async () => {
  const home = temp('station-override-');
  const root = temp('station-operator-');
  for (const [dir, name, body] of [
    [root, 'selected', 'Operator'],
    [root, 'mine', 'Shadowed'],
    [join(home, 'skills'), 'mine', 'My own'],
    [join(home, 'projects', 'notes', 'skills'), 'notes-only', 'Notes'],
  ] as const) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(
      join(dir, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Test\n---\n${body}`,
    );
  }
  vi.stubEnv('FLOW_AGENTS_SKILLS_ROOT', root);
  let runtime = await boot(home);
  expect(await runtime.skillService.getSkill('selected')).toMatchObject({
    source: 'flow-agents',
    writable: false,
    body: 'Operator',
  });
  expect((await runtime.skillService.getSkill('mine')).body).toBe('My own');
  vi.stubEnv('FLOW_AGENTS_SKILLS_ROOT', join(home, 'missing'));
  await runtime.close();
  runtime = await boot(home);
  expect(
    runtime.skillService
      .listSkills()
      .map((s) => s.name)
      .sort(),
  ).toEqual(['mine', 'notes-only']);
});

const searchPackage = dirname(
  fileURLToPath(
    new URL(
      '../../../../examples/search-before-building/plugin.json',
      import.meta.url,
    ),
  ),
);

function writePackage(
  source: string,
  id: string,
  author: string,
  name: string,
  body: string,
) {
  mkdirSync(join(source, 'skills', name), { recursive: true });
  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: id,
      author: { name: author },
      version: '1.0.0',
    }),
  );
  writeFileSync(
    join(source, 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Review the available sources\n---\n${body}`,
  );
}

test('replacing a package with a same-named Skill requires a deliberate new choice after detaching', async () => {
  vi.stubEnv('FLOW_AGENTS_SKILLS_ROOT', undefined);
  const home = temp('station-rebind-');
  const name = 'search-before-building';
  const original = await boot(home);
  await original.assign(['search-first']);
  await original.install(searchPackage);
  expect(
    original.skillService.getSkillCatalogPrompt(await original.selection()),
  ).toBe('');
  await original.assign([name]);
  const tool = original.skillService.getSkillTool(await original.selection());
  expect(await tool?.execute({ name })).toMatchObject({
    content: expect.stringContaining('Inspect an actual caller'),
  });
  await original.remove(name);
  await original.assign([]);
  const replacement = await boot(home);
  const other = temp('other-search-');
  writePackage(
    other,
    'field-notes',
    'Field Notes',
    name,
    'Check the interview archive.',
  );
  await replacement.install(other);
  expect(await tool?.execute({ name })).toHaveProperty('error');
  expect(
    replacement.skillService.getSkillCatalogPrompt(
      await replacement.selection(),
    ),
  ).toBe('');
  expect(replacement.skillService.listSkills()).toMatchObject([
    { name, source: 'agent-plugin:field-notes' },
  ]);
  await replacement.assign([name]);
  expect(
    await replacement.skillService
      .getSkillTool(await replacement.selection())
      ?.execute({ name }),
  ).toMatchObject({ content: 'Check the interview archive.' });
});

test.each([
  {
    id: 'search-before-building',
    author: 'Kontour',
    name: 'search-before-building',
    marker: 'Inspect an actual caller',
  },
  {
    id: 'field-notes',
    author: 'Field Notes',
    name: 'check-sources',
    marker: 'Separate observations from assumptions',
  },
])(
  'reviewed $id survives restart, update, detachment, removal and offline reinstallation',
  async ({ id, author, name, marker }) => {
    vi.stubEnv('FLOW_AGENTS_SKILLS_ROOT', undefined);
    const home = temp('station-enrollment-');
    const source = join(temp('station-artifacts-'), id);
    const file = join(source, 'skills', name, 'SKILL.md');
    if (id === 'search-before-building') {
      cpSync(searchPackage, source, { recursive: true });
      const original = new URL(
        '../../../../examples/search-before-building/skills/search-before-building/SKILL.md',
        import.meta.url,
      );
      expect(readFileSync(file, 'utf8')).toBe(readFileSync(original, 'utf8'));
    } else {
      writePackage(
        source,
        id,
        author,
        name,
        'Separate observations from assumptions. Cite each source.',
      );
    }
    let runtime = await boot(home);
    const note = join(home, 'notes.md');
    writeFileSync(note, 'Preserve these observations.');
    await runtime.assign([]);
    await runtime.install(source);
    expect(runtime.skillService.listSkills()).toMatchObject([
      {
        name,
        source: `agent-plugin:${id}`,
        installedPluginName: id,
        version: '1.0.0',
        pluginAuthor: author,
        writable: false,
      },
    ]);
    expect(
      runtime.skillService.getSkillTool(await runtime.selection()),
    ).toBeNull();
    await runtime.assign([name]);
    await runtime.close();
    runtime = await boot(home);
    expect(await runtime.selection()).toEqual([name]);
    expect(
      runtime.skillService.getSkillCatalogPrompt(await runtime.selection()),
    ).toContain(name);
    const tool = runtime.skillService.getSkillTool(await runtime.selection());
    expect(await tool?.execute({ name })).toMatchObject({
      content: expect.stringContaining(marker),
    });
    const current = runtime.journal.currentInstallation(id);
    if (current.state !== 'observed') throw new Error('No active installation');
    const hold = runtime.journal.requestRetirement(current.installation);
    if (hold.state !== 'fenced') throw new Error('Could not suspend admission');
    expect(await tool?.execute({ name })).toHaveProperty('error');
    expect(runtime.skillService.listSkills()).toEqual([]);
    expect(hold.retirement.cancel().state).toBe('applied');
    expect(await tool?.execute({ name })).toMatchObject({
      content: expect.stringContaining(marker),
    });
    const manifestPath = join(source, 'plugin.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifest, version: '1.1.0' }),
    );
    writeFileSync(
      file,
      `${readFileSync(file, 'utf8')}\nList missing evidence.`,
    );
    await runtime.install(source);
    expect((await runtime.skillService.getSkill(name)).version).toBe('1.1.0');
    await runtime.assign([]);
    expect(
      runtime.skillService.getSkillCatalogPrompt(await runtime.selection()),
    ).toBe('');
    await runtime.assign([name]);
    const updated = runtime.skillService.getSkillTool(
      await runtime.selection(),
    );
    expect(await updated?.execute({ name })).toMatchObject({
      content: expect.stringContaining('List missing evidence.'),
    });
    await runtime.remove(id);
    expect(await updated?.execute({ name })).toHaveProperty('error');
    await runtime.close();
    runtime = await boot(home);
    expect(await runtime.selection()).toEqual([name]);
    expect(runtime.skillService.listSkills()).toEqual([]);
    expect(
      runtime.skillService.getSkillCatalogPrompt(await runtime.selection()),
    ).toBe('');
    await runtime.assign([]);
    await runtime.install(source);
    expect(
      runtime.skillService.getSkillTool(await runtime.selection()),
    ).toBeNull();
    await runtime.assign([name]);
    expect(readFileSync(note, 'utf8')).toBe('Preserve these observations.');
    const rebound = runtime.skillService.getSkillTool(
      await runtime.selection(),
    );
    expect(await rebound?.execute({ name })).toMatchObject({
      content: expect.stringContaining(marker),
    });
  },
);
