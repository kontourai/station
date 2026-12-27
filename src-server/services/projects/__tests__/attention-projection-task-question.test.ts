/** A question an agent left on a Task, in Needs you until it is answered. */
import {
  isAcknowledgeableAttentionKind,
  needsYou,
} from '@kontourai/station-contracts/attention';
import { expect, test } from 'vitest';
import {
  AttentionProjectionService,
  type OpenTaskQuestion,
} from '../attention-projection.js';

const service = () =>
  new AttentionProjectionService(
    { list: async () => [] },
    { listSessionReadModel: async () => [] } as never,
    {} as never,
  );
const asked = (
  key: string,
  version: number,
  sessionId?: string,
): OpenTaskQuestion => ({
  task: {
    id: 'ferry',
    title: 'Ferry times',
    createdAt: '2026-12-20T08:00:00.000Z',
    ...(sessionId ? { sessionId } : {}),
  },
  projectSlug: 'harbour',
  record: {
    key,
    version,
    text: 'Which pier should the page name?',
    createdAt: '2026-12-26T09:00:00.000Z',
  },
});
const list = (taskQuestions: () => Promise<OpenTaskQuestion[]>) =>
  service().list(undefined, {
    mayDecidePairingRequests: false,
    taskQuestions,
  });

test('shows the Task, the whole question, when it was asked, and a link to it', async () => {
  const projection = await list(async () => [asked('pier', 1, 'run')]);

  expect(projection).toMatchObject({
    needsYouCount: 1,
    needsYouCountByProject: { harbour: 1 },
    items: [
      {
        kind: 'task-question',
        title: 'Ferry times',
        body: 'Which pier should the page name?',
        updatedAt: '2026-12-26T09:00:00.000Z',
        projectSlug: 'harbour',
        sessionId: 'run',
      },
    ],
  });
  const link = new URL(projection.items[0]!.openHref!, 'http://station');
  expect(link.pathname).toBe('/tasks/ferry');
  expect(link.searchParams.get('taskView')).toBe('plan');
  expect(JSON.parse(link.searchParams.get('taskQuestion')!)).toEqual([
    '2026-12-20T08:00:00.000Z',
    'pier',
    1,
  ]);
  expect(needsYou(projection).requestsOf(['ferry'])).toBe(1);
  // Only an answer takes it away, never "Mark done".
  expect(isAcknowledgeableAttentionKind('task-question')).toBe(false);
});

test('the same question asked again is another item', async () => {
  const ids = async (version: number) =>
    (await list(async () => [asked('pier', version)])).items.map(
      ({ id }) => id,
    );
  expect(await ids(3)).not.toEqual(await ids(1));
});

test('while Task memory cannot be read the list still answers', async () => {
  await expect(
    list(async () => {
      throw new Error('task memory unavailable');
    }),
  ).resolves.toMatchObject({ items: [], needsYouCount: 0 });
});
