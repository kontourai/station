import { describe, expect, test } from 'vitest';
import type { HomeLaneItem } from '../../home-lane-model';
import { homeProjects } from '../home-board-model';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const minutes = (count: number) => NOW - count * 60_000;

const work = (id: string, extra: Partial<HomeLaneItem> = {}): HomeLaneItem =>
  ({
    id,
    stableId: id,
    kind: 'orchestration',
    kindLabel: 'Session',
    title: id,
    projectLabel: 'Web',
    projectSlug: 'web',
    agentLabel: 'Claude Code',
    modelLabel: '',
    updatedAt: minutes(10),
    lifecycleLabel: 'Recent',
    orchestrationThreadId: id,
    ...extra,
  }) as HomeLaneItem;
const waiting = (id: string, extra: Partial<HomeLaneItem> = {}) =>
  work(id, { lifecycleLabel: 'Needs attention', ...extra });

describe('the Projects', () => {
  const all = {
    needsYou: [waiting('asks', { updatedAt: minutes(1) })],
    running: [work('runs', { projectSlug: 'app', updatedAt: minutes(2) })],
    idle: [
      work('older', { updatedAt: minutes(60) }),
      work('newer', { updatedAt: minutes(30) }),
      work('loose', { projectSlug: undefined, updatedAt: minutes(5) }),
      work('far', { environmentId: 'peer', updatedAt: minutes(3) }),
    ],
    recentlyFinished: [],
    settled: [],
  };
  const read = () =>
    homeProjects({
      projects: [
        { slug: 'quiet', name: 'Quiet' },
        { slug: 'app', name: 'App' },
        { slug: 'web', name: 'Web' },
      ],
      known: true,
      lanes: all,
      tasks: [],
      canContinue: () => true,
    });

  test('come most recently worked in first, then the chats without one', () => {
    expect(read().map(({ name }) => name)).toEqual([
      'Web',
      'App',
      'Quiet',
      'No project',
    ]);
  });

  test('pick up their newest work, also when it is listed above them', () => {
    const last = Object.fromEntries(
      read().map(({ name, last: item }) => [name, item?.id]),
    );
    expect(last).toEqual({
      Web: 'asks',
      App: 'runs',
      Quiet: undefined,
      'No project': 'loose',
    });
  });

  test('pass over work that cannot be gone on with', () => {
    const [web] = homeProjects({
      projects: [{ slug: 'web', name: 'Web' }],
      known: true,
      lanes: all,
      tasks: [],
      canContinue: (item) => item.id !== 'asks',
    });
    expect(web?.last?.id).toBe('newer');
    expect(web?.at).toBe(minutes(1));
  });

  test('check tied chats in lane order until one can continue, before sorting projects', () => {
    const seen: string[] = [];
    const tasks = { slug: 'web', name: 'Web', open: 1, done: 2 };
    const rows = homeProjects({
      projects: [{ slug: 'web' }, { slug: 'app' }],
      known: true,
      lanes: {
        ...all,
        needsYou: [waiting('skip')],
        running: [work('first')],
        idle: [
          work('second'),
          work('remote', { environmentId: 'peer', updatedAt: NOW }),
          work('loose', { projectSlug: undefined }),
        ],
        done: [work('done', { projectSlug: 'app' })],
        askedElsewhere: [
          work('remote channel', { environmentId: 'peer', updatedAt: NOW }),
        ],
      },
      tasks: [tasks, { ...tasks, open: 3 }, { ...tasks, slug: undefined }],
      canContinue: ({ id }) => {
        seen.push(id);
        return id !== 'skip';
      },
    });
    expect(seen).toEqual(['skip', 'first', 'done', 'loose']);
    expect(rows.map(({ name, last }) => [name, last?.id])).toEqual([
      ['app', 'done'],
      ['web', 'first'],
      ['No project', 'loose'],
    ]);
    expect(rows.map((row) => row.tasks)).toEqual([undefined, tasks, undefined]);
  });

  test('a chat asked in the channel of a Project moves it up, and is not what to pick up', () => {
    const rows = homeProjects({
      projects: [
        { slug: 'quiet', name: 'Quiet' },
        { slug: 'app', name: 'App' },
        { slug: 'web', name: 'Web' },
      ],
      known: true,
      lanes: {
        ...all,
        askedElsewhere: [
          work('in quiet', { projectSlug: 'quiet', updatedAt: NOW }),
          work('in app', { projectSlug: 'app', updatedAt: minutes(90) }),
          work('in a gone one', { projectSlug: 'gone', updatedAt: NOW }),
        ],
      },
      tasks: [],
      canContinue: () => true,
    });
    expect(rows.map(({ name, at, last }) => [name, at, last?.id])).toEqual([
      ['Quiet', NOW, undefined],
      ['Web', minutes(1), 'asks'],
      ['App', minutes(2), 'runs'],
      ['No project', minutes(5), 'loose'],
    ]);
  });

  test('chats of a Project that is gone keep a row, once the Projects are known', () => {
    const names = (known: boolean) =>
      homeProjects({
        projects: [],
        known,
        lanes: {
          ...all,
          idle: [work('kept', { projectSlug: 'gone' })],
          needsYou: [],
          running: [],
        },
        tasks: [],
        canContinue: () => true,
      }).map(({ name, last }) => [name, last?.id]);
    expect(names(true)).toEqual([['No project', 'kept']]);
    expect(names(false)).toEqual([]);
  });

  test('have no row for chats without a Project when there are none', () => {
    const rows = homeProjects({
      projects: [],
      known: true,
      lanes: { ...all, idle: [], needsYou: [], running: [] },
      tasks: [],
      canContinue: () => true,
    });
    expect(rows).toEqual([]);
  });
});
