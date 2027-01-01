import { readFileSync } from 'node:fs';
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
  // These are the reviewed roots of the pinned Flow Agents 11.5.1 payload.
  // Have Station do the discovery. Missing files must fail this audit even
  // when the dependency and the discovered catalog lose the same entry.
  const roots = [
    ['skills', 6, 'search-first'],
    ['kits/builder/skills', 19, 'review-work'],
    ['kits/knowledge/skills', 1, 'knowledge-capture'],
  ] as const;
  const home = temp('station-flow-skills-');
  const loader = new ConfigLoader({ projectHomeDir: home });
  const logger = createLogger({ name: 'skill-inventory', level: 'error' });
  const inventory = new Set<string>();
  for (const [path, count, example] of roots) {
    const dir = join(root, path);
    const service = new SkillService(loader, logger, {
      canonicalSources: operatorSkillSources({ FLOW_AGENTS_SKILLS_ROOT: dir }),
    });
    await service.discoverSkills(home);
    const names = service.listSkills().map((skill) => skill.name);
    expect(names).toHaveLength(count);
    expect(names).toContain(example);
    for (const name of names) {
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
  expect(inventory.size).toBe(26);
  await loader.dispose();
});
