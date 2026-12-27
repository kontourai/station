/** @vitest-environment jsdom */
import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { expect, test, vi } from 'vitest';
import { rankCommands } from '../../command-palette-utils';
import { inboxSearchCommands } from '../inbox-search-commands';

const at = '2026-12-23T10:00:00.000Z';
const approval = {
  id: 'approval:n1',
  kind: 'approval',
  title: 'Claude Code wants to run a command',
  body: 'npm run db:migrate',
  projectSlug: 'billing-api',
  createdAt: at,
  updatedAt: at,
  source: { notificationId: 'n1', notificationSource: 'approval-inbox' },
  actions: [],
} as AttentionItem;
const finished: Notification = {
  id: 'f1',
  source: 'turn-completion',
  category: 'turn-completed',
  title: 'Your agent finished',
  priority: 'normal',
  status: 'delivered',
  createdAt: at,
  updatedAt: at,
  metadata: { chatTitle: 'Group the settings page', projectSlug: 'docs-site' },
};

const find = (query: string, items = [approval]) =>
  rankCommands(query, inboxSearchCommands(items, [finished], open, activate));
const open = vi.fn();
const activate = vi.fn();

test.each([
  ['run a command', 'approval:n1'],
  ['db:migrate', 'approval:n1'],
  ['billing-api', 'approval:n1'],
  ['settings page', 'notification:f1'],
  ['docs-site', 'notification:f1'],
])('searching "%s" finds its entry', (query, id) => {
  expect(find(query).map((command) => command.id)).toEqual([`inbox:${id}`]);
});

test('each entry says what kind of thing it is', () => {
  expect(find('db:migrate')[0]?.kind).toBe('Needs approval');
  expect(find('settings page')[0]?.kind).toBe('Done');
});

test('a request opens where it is answered, finished work at its own target', () => {
  find('db:migrate')[0]?.run();
  expect(open).toHaveBeenCalledExactlyOnceWith('/inbox?approval=n1');
  find('settings page')[0]?.run();
  expect(activate).toHaveBeenCalledExactlyOnceWith(finished);
});

test('a snoozed entry is found, says so and leads to its row', () => {
  open.mockClear();
  const [found] = find('run a command', [
    { ...approval, snoozedUntil: '2099-01-01T00:00:00.000Z' },
  ]);
  expect(found?.kind).toBe('Snoozed');
  found?.run();
  expect(open).toHaveBeenCalledExactlyOnceWith('/inbox?approval=n1');
});

test('an entry already dealt with is not found', () => {
  expect(find('run a command', [{ ...approval, acknowledgedAt: at }])).toEqual(
    [],
  );
});
