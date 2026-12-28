import {
  type AttentionItem,
  needsYou,
} from '@kontourai/station-contracts/attention';
import type { TaskListRecord } from '@kontourai/station-sdk';
import { expect, test } from 'vitest';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { buildWorkFacts } from '../views/home/work-facts';
import { workRequests } from '../views/home/work-needs-you';
import { sessionSummary } from './helpers/session-summary';

const at = '2026-12-26T00:00:00Z';
const question = (sessionId: string): AttentionItem => ({
  id: `needs_input:${sessionId}`,
  kind: 'needs_input',
  title: 'Which ferry?',
  createdAt: at,
  updatedAt: at,
  sessionId,
  openHref: '/',
  source: { threadId: sessionId },
});
const row = (extra: Partial<HomeWorkItem>): HomeWorkItem => ({
  id: 'row',
  kind: 'chat',
  kindLabel: 'Direct chat',
  title: 'Ferry times',
  projectLabel: 'No project',
  agentLabel: 'Scout',
  modelLabel: 'Model not reported',
  updatedAt: 0,
  lifecycleLabel: 'Ready',
  ...extra,
});
const needs = needsYou({ items: [question('run-2')] });

test('a chat needs you while any Session it has run in asks', () => {
  expect(workRequests(needs, row({ conversationId: 'run-2' }))).toBe(1);
  expect(
    workRequests(
      needs,
      row({
        orchestrationThreadId: 'run-3',
        orchestrationThreadIds: ['run-2', 'run-3'],
      }),
    ),
  ).toBe(1);
  expect(workRequests(needs, row({ conversationId: 'run-1' }))).toBe(0);
});

test('a row that only says it needs attention does not need you without a request', () => {
  expect(
    workRequests(
      needs,
      row({ kind: 'task', lifecycleLabel: 'Needs attention' }),
    ),
  ).toBe(0);
});

test('a Task needs you when the Session it runs in now asks, not only its first one', () => {
  const item = row({ id: 'task', kind: 'task', taskSessionId: 'run-1' });
  const facts = buildWorkFacts({
    items: [item],
    tasks: [{ id: 'task', sessionId: 'run-1' } as TaskListRecord],
    sessions: [
      sessionSummary({ threadId: 'run-1', currentSessionId: 'run-2' }),
    ],
  });

  expect(workRequests(needs, item)).toBe(0);
  expect(workRequests(needs, item, facts.get('task'))).toBe(1);
});

test('a chat on another Station is not matched by a Session id of the same name', () => {
  expect(
    workRequests(
      needs,
      row({ kind: 'remote-session', conversationId: 'run-2' }),
    ),
  ).toBe(0);
});

test('a question an agent left on a Task belongs to the Task’s row and not to its chat’s', () => {
  const asked = needsYou({
    items: [
      {
        id: 'task-question:task',
        kind: 'task-question',
        title: 'Ferry times',
        createdAt: at,
        updatedAt: at,
        sessionId: 'run-1',
        openHref: '/',
        source: { taskId: 'task', key: 'pier', version: 1 },
      },
    ],
  });
  const task = row({ id: 'task', kind: 'task', taskSessionId: 'run-1' });

  expect(workRequests(asked, task)).toBe(1);
  expect(workRequests(asked, row({ orchestrationThreadId: 'run-1' }))).toBe(0);
});
