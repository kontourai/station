import { expect, test } from 'vitest';
import {
  createTaskRoomContext,
  formatTaskRoomPrompt,
  validTaskRoomContext,
} from '../task-room-context.js';

const scope = {
  projectId: 'harbor',
  taskId: 'task-1',
  taskCreatedAt: '2026-12-25T08:00:00.000Z',
};
const context = (description: string, text: string) =>
  createTaskRoomContext(scope, {
    title: 'Plan the berths',
    description,
    documentRevision: 'rev-1',
    text,
  })!;

test.each([
  ['the description, while there is no Plan', 'By length.', '', 'By length.'],
  ['the Plan', '', 'By draught.', 'By draught.'],
  // Kept before a Task had one text; it must stay readable.
  ['the Plan of an older snapshot', 'By length.', 'By draught.', 'By draught.'],
])('an agent asked in a Task reads %s', (_name, description, text, said) => {
  const snapshot = context(description, text);
  expect(validTaskRoomContext(snapshot, scope)).toBe(true);
  expect(formatTaskRoomPrompt('Go on.', snapshot)).toBe(
    `Go on.\n\n---\n# Task brief: Plan the berths\n\n${said}`,
  );
});
