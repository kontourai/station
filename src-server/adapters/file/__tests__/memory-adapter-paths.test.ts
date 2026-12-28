import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  ConversationPathEscapeError,
  MemoryAdapterPaths,
} from '../memory-adapter-paths.js';

const home = join('/', 'station-home');
const conversations = join(
  home,
  'agents',
  'default',
  'memory',
  'conversations',
);

test('#3075 review: a conversation’s files are named by one plain part, so none is outside its directory', () => {
  const paths = new MemoryAdapterPaths(home, 'linux');
  for (const id of [
    '../escaped',
    '../../agents/other/memory/x',
    'a/../../b',
    // Inside, but not one part: refused as well.
    'sub/x',
    '..',
    '.',
    '',
    'a\\b',
    'a\nb',
  ])
    for (const pathOf of [
      () => paths.getConversationPath('default', id),
      () => paths.getMessagesPath('default', id),
      () => paths.getConversationWorkingMemoryPath('default', id),
    ])
      expect(pathOf, id).toThrow(ConversationPathEscapeError);
  // Ids that are one part keep their file name, the engine colon included.
  expect(paths.getConversationPath('default', 'codex:abc')).toBe(
    join(conversations, 'codex:abc.json'),
  );
  expect(paths.getConversationPath('default', 'a..b')).toBe(
    join(conversations, 'a..b.json'),
  );
});
