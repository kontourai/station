import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { substituteSkillVariables } from '../../../../src-ui/src/utils/skill-commands.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import {
  type SkillDetail,
  SkillService,
} from '../../../services/agents/skill-service.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { createLogger } from '../../../utils/logger.js';
import { createSkillRoutes } from '../skills.js';

const makeTempDir = trackTempDirs();
const inputs = {
  outcome: 'Parser accepts 10,001 rows.',
  evidence: 'Boundary test passed at revision 7.',
  remaining: 'Check the route.',
};

async function library(home: string) {
  const loader = new ConfigLoader({ projectHomeDir: home });
  const skills = new SkillService(
    loader,
    createLogger({ name: 'task-updates' }),
  );
  await skills.discoverSkills(home);
  const app = new Hono().route(
    '/api/skills',
    createSkillRoutes(skills, () => home),
  );
  async function request(
    path: string,
    status: number,
    method = 'GET',
    data?: object,
  ) {
    const response = await app.request(`/api/skills/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    expect(response.status).toBe(status);
    return response;
  }
  return {
    request,
    async add(name: string, content: string) {
      const filename = `${name}.md`;
      const response = await request('import', 201, 'POST', {
        files: [{ filename, content }],
      });
      expect(await response.json()).toMatchObject({
        data: { imported: 1, results: [{ name, success: true }] },
      });
    },
    async preview(name: string) {
      const { data } = await readJson<{
        data: SkillDetail & { body: string; revision: string };
      }>(await request(name, 200));
      expect(data.writable).toBe(true);
      expect(data.command?.enabled).not.toBe(true);
      expect(data.global).not.toBe(true);
      const variables = data.variables ?? [];
      expect(
        substituteSkillVariables(data.body, variables, {
          ...inputs,
          evidence: '',
        }),
      ).toEqual({ ok: false, missing: ['evidence'] });
      const preview = substituteSkillVariables(data.body, variables, inputs);
      if (!preview.ok) throw new Error(preview.missing.join(', '));
      expect(preview.content).toContain('Use no tools.');
      expect(preview.content).not.toMatch(/gh issue|Closes #|Refs #|{{/);
      return { ...data, content: preview.content };
    },
  };
}

test('the two manual Skills substitute through import and preview, and removal leaves Task memory intact on reopen', async () => {
  const home = makeTempDir('station-update-skills-');
  const database = join(home, 'orchestration.sqlite');
  const scope = {
    projectId: 'demo',
    taskId: 'parser',
    taskCreatedAt: '2026-10-20T00:00:00Z',
  };
  const author = { kind: 'person', principalId: 'owner' } as const;
  const snapshot = (store: EventStore) => ({
    history: store
      .taskMemoryStore()
      .listSummaryRevisions({ ...scope, limit: 10 }),
    records: store.taskMemoryStore().listRecords(scope),
    writes: store.taskWriteBackStore().list(scope),
  });
  const store = new EventStore(database);
  const milestone = 'kontour-milestone';
  const handoff = 'private-handoff';
  let before: ReturnType<typeof snapshot>;
  try {
    const memory = store.taskMemoryStore();
    expect(
      memory.updateSummary({
        ...scope,
        author,
        text: inputs.outcome,
        baseRevision: 0,
      }).kind,
    ).toBe('updated');
    expect(
      memory.writeRecord({
        ...scope,
        author,
        write: {
          kind: 'decision',
          key: 'audience',
          text: 'Keep the handoff private.',
        },
      }).kind,
    ).toBe('recorded');
    before = snapshot(store);
    expect(before.history.total).toBe(1);
    expect(before.records).toHaveLength(1);
    expect(before.writes).toEqual([]);

    const skills = await library(home);
    await skills.request(milestone, 404);
    await skills.add(
      milestone,
      await readFile(
        new URL(
          '../../../../examples/task-updates/kontour-milestone.md',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    const original = await skills.preview(milestone);
    expect(original.content).toContain(
      'Draft for review\nParser accepts 10,001 rows.\nEvidence — Boundary test passed at revision 7.\nRemaining — Check the route.',
    );
    const edit = {
      body: original.body.replace('Draft for review', 'Private review'),
      expectedRevision: original.revision,
    };
    await skills.request(milestone, 200, 'PUT', edit);
    await skills.request(milestone, 409, 'PUT', {
      ...edit,
      body: 'Post immediately.',
    });
    expect((await skills.preview(milestone)).content).toContain(
      'Private review',
    );
    await skills.request(milestone, 200, 'DELETE');
    await skills.add(
      handoff,
      await readFile(
        new URL(
          '../../../../examples/task-updates/private-handoff.md',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    const replacement = await skills.preview(handoff);
    expect(replacement.content).toContain(
      'Private handoff\nCheck next — Check the route.\nLast observation — Parser accepts 10,001 rows.\nSource — Boundary test passed at revision 7.',
    );
    expect(replacement.content).not.toContain('Draft for review');
    expect(snapshot(store)).toEqual(before);
  } finally {
    store.close();
  }

  const reopened = new EventStore(database);
  try {
    const restored = await library(home);
    await restored.request(milestone, 404);
    expect((await restored.preview(handoff)).content).toContain(
      'Private handoff',
    );
    await restored.request(handoff, 200, 'DELETE');
    await (await library(home)).request(handoff, 404);
    expect(snapshot(reopened)).toEqual(before);
  } finally {
    reopened.close();
  }
});
