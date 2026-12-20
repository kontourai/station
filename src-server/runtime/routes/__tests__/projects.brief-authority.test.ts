import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { projectAuthorityFixture } from './helpers/project-authority-fixture.js';

const brief = {
  goal: 'Review the queue',
  instructions: 'Start with unanswered requests.',
  rulesAdopted: true,
};

test('contributors and admins get 403, and the operator can save instructions and adopt rules', async () => {
  const f = await projectAuthorityFixture();
  const path = `/api/projects/${f.project.slug}`;
  const file = join(f.home, 'projects', f.project.slug, 'project.json');
  expect(f.storage.getProject(f.project.slug)).not.toHaveProperty(
    'instructionsMigratedAt',
  );
  const before = readFileSync(file);
  const write = {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(brief),
  };
  for (const member of f.people) {
    const refused = await f.request(member, path, write);
    expect(refused.status).toBe(403);
    expect(readFileSync(file)).toEqual(before);
  }
  const saved = await f.operatorRequest(path, write);
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(f.storage.getProject(f.project.slug)).toMatchObject({
    goal: brief.goal,
    instructions: brief.instructions,
    instructionsMigratedAt: expect.any(String),
    legacyRulesResolution: 'copied',
  });
  expect(f.storage.getProject(f.project.slug)).not.toHaveProperty(
    'rulesAdopted',
  );
});

test.each([
  { goal: 'x'.repeat(201) },
  { goal: 'two\nlines' },
  { instructions: 'x'.repeat(16_001) },
])(
  'adheres to the brief bounds and leaves stored bytes untouched',
  async (update) => {
    const f = await projectAuthorityFixture();
    const file = join(f.home, 'projects', f.project.slug, 'project.json');
    const before = readFileSync(file);
    const response = await f.operatorRequest(
      `/api/projects/${f.project.slug}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(update),
      },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ persisted: false });
    expect(readFileSync(file)).toEqual(before);
  },
);

test('only the operator can save the choice to stop sending the legacy rules', async () => {
  const f = await projectAuthorityFixture();
  const slug = f.project.slug;
  const path = `/api/projects/${slug}`;
  const write = {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rulesDismissed: true }),
  };
  const before = f.storage.getProject(slug);
  for (const member of f.people) {
    expect((await f.request(member, path, write)).status).toBe(403);
    expect(f.storage.getProject(slug)).toEqual(before);
  }
  expect((await f.operatorRequest(path, write)).status).toBe(200);
  expect(f.storage.getProject(slug)).toMatchObject({
    legacyRulesResolution: 'dismissed',
  });
  expect(f.storage.getProject(slug)).not.toHaveProperty('instructions');
});
