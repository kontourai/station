import { expect, test } from 'vitest';
import {
  describeProjectDeletion,
  type ProjectDeletionPreview,
  projectDeletionHasContent,
  projectDeletionRefusal,
} from '../project-deletion.js';

const empty: ProjectDeletionPreview = {
  removes: { layouts: 0, knowledgeDocuments: 0, schedules: 0 },
  stops: { runningSessions: 0 },
  keeps: { tasks: 0, sessions: 0 },
};

const settings = {
  label: 'Project settings',
  note: 'Such as tools, agent teams and invitations',
};

test('a Project with nothing in it loses only its settings', () => {
  const facts = describeProjectDeletion(empty);
  expect(facts.gone).toEqual([settings]);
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
      automations: 1,
      knowledgeLibraries: ['Pier library'],
    },
    channels: {
      messages: 126,
      byOtherPeople: 80,
      agentChats: 3,
      copies: [{ station: 'Studio', goesOn: true }],
      losingAccess: 4,
    },
  });
  expect(facts.gone).toEqual([
    { count: null, label: 'knowledge documents' },
    { count: 3, label: 'memory notes' },
    { count: 126, label: 'channel messages', note: 'Also from other people' },
    { count: 1, label: 'recording' },
    { count: 8, label: 'Library files' },
    { count: 1, label: 'saved view' },
    { count: 1, label: 'other file' },
    settings,
  ]);
  expect(facts.stays).toEqual([
    {
      count: 14,
      label: 'Tasks',
      note: 'Find them with Search. Only title and status can still be opened',
    },
    { count: null, label: 'chats' },
    {
      count: 3,
      label: 'chats from channels',
      note: 'With what was said there',
    },
    { label: 'The channels stay on Studio and go on there' },
    {
      label: 'Library “Pier library”',
      note: 'Disconnect it under Customize > Knowledge',
    },
    { label: 'Repository, branches and pull requests' },
  ]);
  expect(facts.stops.map(({ count, label }) => [count, label])).toEqual([
    [1, 'running chat'],
    [4, 'people lose access'],
    [1, 'automation'],
  ]);
  expect(projectDeletionHasContent(facts)).toBe(true);
});

test.each([
  ['browserData', 'Browser data', 'With website logins and visited pages'],
  ['terminalHistory', 'Terminal history', 'What was typed and shown'],
  ['workRecords', 'Reviews, proposed changes and Factory runs', undefined],
] as const)(
  '%s is named only when there is some, or nobody knows',
  (field, label, note) => {
    const gone = (there?: boolean | null) =>
      describeProjectDeletion({
        ...empty,
        removes: { ...empty.removes, [field]: there },
      }).gone.slice(0, -1);
    expect(gone(true)).toEqual([{ label, ...(note && { note }) }]);
    expect(gone(null)).toEqual([{ count: null, label, ...(note && { note }) }]);
    expect(gone(false)).toEqual([]);
    // An older Station doesn't say.
    expect(gone()).toEqual([]);
  },
);

test('chats from channels are part of the chats, not counted again', () => {
  const chats = (sessions: number, agentChats: number) =>
    describeProjectDeletion({
      ...empty,
      keeps: { tasks: 0, sessions },
      channels: {
        messages: 0,
        byOtherPeople: 0,
        agentChats,
        copies: [],
        losingAccess: 0,
      },
    }).stays.slice(0, -1);
  expect(chats(9, 3)).toEqual([
    {
      count: 9,
      label: 'chats',
      note: 'Including 3 from channels, with what was said there',
    },
  ]);
  expect(chats(9, 0)).toEqual([{ count: 9, label: 'chats' }]);
  // More than the Project's chats: they can't all be among them.
  expect(chats(0, 1)).toEqual([
    {
      count: 1,
      label: 'chat from a channel',
      note: 'With what was said there',
    },
  ]);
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

test('says why Delete is refused, and only then', () => {
  const channels = {
    messages: 1,
    byOtherPeople: 0,
    agentChats: 0,
    copies: [{ station: null, goesOn: true }],
    losingAccess: 0,
  };
  const refused = (blocked: 'standby' | 'moving' | 'unconfirmed') =>
    projectDeletionRefusal({ channels: { ...channels, blocked } });
  expect(projectDeletionRefusal({})).toBeUndefined();
  expect(projectDeletionRefusal({ channels })).toBeUndefined();
  expect(projectDeletionRefusal({ channels: null })).toContain('can’t read');
  expect(refused('standby')).toBe(
    'This is the safety copy for the Project on another Station. This mirror can’t be turned off yet.',
  );
  expect(refused('moving')).toContain('when that is done');
  expect(refused('unconfirmed')).toContain('haven’t reached the copy');
});

test('names schedules that work in the Project without belonging to it', () => {
  const { stops } = describeProjectDeletion({
    ...empty,
    keeps: { ...empty.keeps, schedules: 2 },
  });
  expect(stops).toEqual([
    { count: 2, label: 'schedules', note: 'Can’t start work here' },
  ]);
});

test('names a repository only when there is one', () => {
  const stays = (checkout?: 'repository' | 'folder' | false) =>
    describeProjectDeletion({ ...empty, keeps: { ...empty.keeps, checkout } })
      .stays;
  const line = [{ label: 'Repository, branches and pull requests' }];
  expect(stays('repository')).toEqual(line);
  expect(stays('folder')).toEqual([{ label: 'The folder and its files' }]);
  expect(stays(false)).toEqual([]);
  expect(stays()).toEqual(line);
});

test('says where what stays is', () => {
  const stays = (checkout: 'repository' | 'folder') =>
    describeProjectDeletion({
      ...empty,
      keeps: { ...empty.keeps, checkout, folder: '~/Station/harbor-map' },
    }).stays;
  expect(stays('folder')).toEqual([
    { label: '~/Station/harbor-map and its files' },
  ]);
  expect(stays('repository')).toEqual([
    {
      label: 'Repository, branches and pull requests',
      note: 'In ~/Station/harbor-map',
    },
  ]);
});

test('says that an older copy can still contain it, and then promises nothing for good', () => {
  const facts = (olderCopies?: 'in-updates' | 'somewhere' | false) =>
    describeProjectDeletion({
      ...empty,
      keeps: { ...empty.keeps, checkout: false, olderCopies },
    });
  const label = 'Copies of older data from a failed update';
  expect(facts('in-updates')).toMatchObject({
    goneTitle: 'Gone from Station',
    tick: 'Delete all of this from Station',
    stays: [
      {
        label,
        note: 'They can still contain this Project (see Updates)',
      },
    ],
  });
  // Somebody else learns no place.
  expect(facts('somewhere').stays).toEqual([
    { label, note: 'They can still contain this Project' },
  ]);
  for (const none of [undefined, false] as const)
    expect(facts(none)).toMatchObject({
      goneTitle: 'Gone for good',
      stays: [],
    });
});

test('is refused while a folder of something else would go too', () => {
  expect(projectDeletionRefusal({ guests: [] })).toBeUndefined();
  expect(projectDeletionRefusal({ guests: null })).toContain('can’t tell');
  expect(projectDeletionRefusal({ guests: ['/home/theo/pier'] })).toBe(
    '/home/theo/pier lies in the folder Station keeps for this Project, and would be deleted with it. Move it somewhere else first.',
  );
  expect(projectDeletionRefusal({ guests: ['/a', '/b'] })).toMatch(
    /^\/a, \/b lie .*Move them/,
  );
});
