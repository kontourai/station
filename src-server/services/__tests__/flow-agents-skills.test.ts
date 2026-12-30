import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../domain/config-loader.js';
import { createLogger } from '../../utils/logger.js';
import { SkillService } from '../agents/skill-service.js';
import { operatorSkillSources } from '../flow/flow-agents-skills-source.js';

const temp = trackTempDirs();

test('the installed Flow payload remains readable one operator-selected root at a time', async () => {
  const root = dirname(
    createRequire(import.meta.url).resolve(
      '@kontourai/flow-agents/package.json',
    ),
  );
  const kitRoot = join(root, 'kits');
  const roots = [
    join(root, 'skills'),
    ...readdirSync(kitRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(kitRoot, e.name, 'skills'))
      .filter(existsSync),
  ];
  const home = temp('station-flow-skills-');
  const loader = new ConfigLoader({ projectHomeDir: home });
  const logger = createLogger({ name: 'skill-inventory', level: 'error' });
  const inventory = new Set<string>();
  for (const dir of roots) {
    const expected = readdirSync(dir, { withFileTypes: true })
      .filter(
        (e) => e.isDirectory() && existsSync(join(dir, e.name, 'SKILL.md')),
      )
      .map((e) => e.name);
    if (!expected.length) continue;
    const service = new SkillService(loader, logger, {
      canonicalSources: operatorSkillSources({ FLOW_AGENTS_SKILLS_ROOT: dir }),
    });
    await service.discoverSkills(home);
    expect(
      service
        .listSkills()
        .map((s) => s.name)
        .sort(),
    ).toEqual(expected.sort());
    for (const name of expected) {
      const skill = await service.getSkill(name);
      expect(skill.source).toBe('flow-agents');
      expect(skill.writable).toBe(false);
      expect(skill.body).toBeTruthy();
      expect(readFileSync(join(dir, name, 'SKILL.md'), 'utf8')).toContain(
        skill.body,
      );
      expect(service.getSkillCatalogPrompt([name])).toContain(name);
      expect(
        await service.getSkillTool([name])?.execute({ name }),
      ).toMatchObject({ content: skill.body });
      inventory.add(name);
    }
  }
  expect(inventory).toContain('search-first');
  expect(inventory).toContain('review-work');
  expect(inventory).toContain('knowledge-capture');
});
