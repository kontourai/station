import { expect, test } from 'vitest';
import {
  describeProjectDeletion,
  type ProjectDeletionPreview,
  projectDeletionHasContent,
} from '../project-lifecycle.js';

const empty: ProjectDeletionPreview = {
  removes: { layouts: 0, knowledgeDocuments: 0, schedules: 0 },
  stops: { runningSessions: 0 },
  keeps: { tasks: 0, sessions: 0 },
};

test('a Project with nothing in it loses only its settings', () => {
  const facts = describeProjectDeletion(empty);
  expect(facts.gone).toEqual([{ label: 'Project settings' }]);
  expect(facts.stops).toEqual([]);
  expect(projectDeletionHasContent(facts)).toBe(false);
});

test('the most precious goes first, and an unknown count stays an unknown count', () => {
  const facts = describeProjectDeletion({
    removes: {
      layouts: 1,
      schedules: 0,
      knowledgeDocuments: null,
      memoryNotes: 3,
      recordings: 1,
      libraryFiles: 8,
      otherFiles: 1,
    },
    stops: { runningSessions: 1 },
    keeps: {
      tasks: 14,
      sessions: null,
      channelMessages: 126,
      automations: 1,
      knowledgeLibraries: ['Pier library'],
    },
  });
  expect(facts.gone).toEqual([
    { count: null, label: 'knowledge documents' },
    { count: 3, label: 'memory notes' },
    { count: 1, label: 'recording' },
    { count: 8, label: 'Library files' },
    { count: 1, label: 'saved view' },
    { count: 1, label: 'other file' },
    { label: 'Project settings' },
  ]);
  expect(facts.stays).toEqual([
    { count: 14, label: 'Tasks', note: 'Find them with Search' },
    { count: null, label: 'chats' },
    {
      label: 'Library “Pier library”',
      note: 'Disconnect it under Customize > Knowledge',
    },
    { label: 'Checkout, branches and pull requests' },
  ]);
  expect(facts.stops.map(({ count, label }) => [count, label])).toEqual([
    [1, 'running chat'],
    [126, 'channel messages'],
    [1, 'automation'],
  ]);
  expect(projectDeletionHasContent(facts)).toBe(true);
});

test('something unknown counts as content', () => {
  expect(
    projectDeletionHasContent(
      describeProjectDeletion({
        ...empty,
        removes: { ...empty.removes, schedules: null },
      }),
    ),
  ).toBe(true);
});
