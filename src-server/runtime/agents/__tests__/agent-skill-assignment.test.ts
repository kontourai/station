import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createAgentRaw,
  fetchAgentCatalog,
  getAgent,
  updateAgentRaw,
} from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createAgentRoutes } from '../../../routes/agents/agents.js';
import {
  agentCatalogReadSeam,
  createEnrichedAgentRoutes,
} from '../../../routes/agents/enriched-agents.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { SkillService } from '../../../services/agents/skill-service.js';
import { createLogger } from '../../../utils/logger.js';

const makeTempDir = trackTempDirs();
const logger = createLogger({ name: 'skill-assignments' });
const base = 'http://station.test';
afterEach(() => {
  vi.unstubAllGlobals();
});

async function start(home: string, root: string) {
  const loader = new ConfigLoader({ projectHomeDir: home });
  const skills = new SkillService(loader, logger, {
    canonicalSources: [{ root, label: 'flow-agents' }],
  });
  await skills.discoverSkills(home);
  const agents = new AgentService(
    loader,
    new FileStorageAdapter(home),
    new Map(),
    new Map(),
    new Map(),
    logger,
  );
  const app = new Hono();
  app.route(
    '/agents',
    createAgentRoutes(
      agents,
      skills,
      (op) => op(() => {}),
      () => undefined,
    ),
  );
  app.route(
    '/api/agents',
    createEnrichedAgentRoutes({
      ...agentCatalogReadSeam(agents),
      agentMetadataMap: new Map(),
      activeAgents: new Map(),
      defaultModel: 'recording',
      defaultTools: { mcpServers: [], autoApprove: [] },
      getRuntimeConnections: async () => [],
      logger,
    }),
  );
  vi.stubGlobal(
    'fetch',
    (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      app.fetch(new Request(input, init)),
  );
  return { loader, skills };
}

test('SDK reads, catalog and activation keep the reviewed source across restart, shadowing, removal and restoration', async () => {
  const home = makeTempDir('station-skill-bindings-');
  const root = join(home, 'package');
  const write = (dir: string, name: string, body: string) => {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(
      join(dir, name, 'SKILL.md'),
      '---\nname: ' +
        name +
        '\ndescription: ' +
        body +
        ' description\n---\n' +
        body,
    );
  };
  write(root, 'review', 'Original');
  await start(home, root);
  await createAgentRaw(base, { name: 'Writer', prompt: 'Write.' });
  expect(await getAgent(base, 'writer')).toMatchObject({ skills: [] });
  await updateAgentRaw(base, 'writer', { skills: ['review'] });
  const { loader, skills } = await start(home, root);
  const saved = await loader.loadAgent('writer');
  const assignment = {
    skills: ['review'],
    skillBindings: {
      mode: 'selected',
      sources: { review: expect.stringMatching(/^[a-f0-9]{64}$/) },
    },
  };
  expect(saved).toMatchObject(assignment);
  expect(
    (await fetchAgentCatalog(base)).agents.find((a) => a.slug === 'writer'),
  ).toMatchObject(assignment);
  const prompt = () =>
    skills.getSkillCatalogPrompt(saved.skills, saved.skillBindings);
  const tool = skills.getSkillTool(saved.skills, saved.skillBindings)!;
  const activate = () => tool.execute({ name: 'review' });
  expect(prompt()).toContain('Original description');
  expect((await activate()).content).toContain('Original');
  const local = join(home, 'skills');
  write(local, 'review', 'Override');
  await skills.discoverSkills(home);
  expect(skills.listSkills().find((s) => s.name === 'review')?.origin).toBe(
    'user',
  );
  expect(prompt()).toBe('');
  expect(await activate()).toHaveProperty('error');
  await expect(skills.getSkill('review', saved.skillBindings)).rejects.toThrow(
    'unavailable',
  );
  await updateAgentRaw(base, 'writer', { description: 'Updated' });
  expect(await getAgent(base, 'writer')).toMatchObject({
    skillBindings: saved.skillBindings,
  });
  await updateAgentRaw(base, 'writer', { skills: ['review'] });
  expect(await getAgent(base, 'writer')).toMatchObject({
    skillBindings: saved.skillBindings,
  });
  await createAgentRaw(base, {
    name: 'Local',
    prompt: 'Write.',
    skills: ['review'],
  });
  const override = await loader.loadAgent('local');
  expect(
    skills.getSkillCatalogPrompt(override.skills, override.skillBindings),
  ).toContain('Override description');
  rmSync(join(local, 'review'), { recursive: true });
  rmSync(root, { recursive: true });
  await skills.discoverSkills(home);
  expect(prompt()).toBe('');
  expect(await activate()).toHaveProperty('error');
  write(root, 'review', 'Replacement');
  await skills.discoverSkills(home);
  expect(prompt()).toBe('');
  expect(await activate()).toHaveProperty('error');
  write(root, 'review', 'Original');
  write(root, 'extra', 'Surprise');
  await skills.discoverSkills(home);
  expect(prompt()).toContain('Original description');
  expect(prompt()).not.toContain('Surprise');
  expect((await activate()).content).toContain('Original');
  expect(await tool.execute({ name: 'extra' })).toHaveProperty('error');
  expect(
    skills.getSkillCatalogPrompt(override.skills, override.skillBindings),
  ).toBe('');
  await updateAgentRaw(base, 'writer', { skills: [] });
  const restarted = await start(home, root);
  const cleared = await restarted.loader.loadAgent('writer');
  expect(cleared.skills).toEqual([]);
  expect(cleared.skillBindings).toBeUndefined();
  expect(
    restarted.skills.getSkillTool(cleared.skills, cleared.skillBindings),
  ).toBeNull();
});
