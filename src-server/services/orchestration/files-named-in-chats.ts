import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { NamedFiles } from '../projects/worktree-ignored-work.js';
import type { EventStore } from './event-store.js';

/**
 * The files that the agents of a folder's chats named in an answer or handed
 * over, as paths in that folder. It is no more than a list of possible names:
 * whoever asks looks which of them are there. What a chat has a copy of goes
 * with it in `kept`, by its SHA-256.
 */

/** Places in quotes or a link can have spaces; others end at one. */
const QUOTED = /`([^`\n]+)`|"([^"\n]+)"|\]\(<?([^)>\n]+)>?\)/g;
const WORD = /[^\s`"'<>()[\]{}|,;*]+/g;
const MAX_PATH = 1024;
/** Beyond this nobody can say that every name was looked at. */
const MAX_NAMES = 50_000;

/** Talk about an installed package's file doesn't make it anybody's work. */
const INSTALLED =
  /(?:^|\/)(?:node_modules|bower_components|\.pnpm-store|\.venv|venv|Pods)\//;

function* spellings(written: string): Generator<string> {
  const name = written
    .trim()
    .replace(/[.:!?]+$/, '')
    .replace(/^file:\/\/(?:localhost)?/, '')
    // A link to a drive on Windows: `/D:/work/report.html`.
    .replace(/^\/(?=[A-Za-z]:[\\/])/, '');
  const place = name.replace(/(?:#.*|(?::\d+){1,2})$/, '');
  for (const spelling of new Set([name, place])) {
    yield spelling;
    if (!spelling.includes('%')) continue;
    try {
      yield decodeURIComponent(spelling);
    } catch {
      // It isn't an encoded link.
    }
  }
}

function writtenPaths(text: string): Set<string> {
  const found = new Set<string>();
  const add = (written: string) => {
    if (written.length > MAX_PATH || !/[./\\]/.test(written)) return;
    for (const spelling of spellings(written)) found.add(spelling);
    if (found.size > MAX_NAMES)
      throw new Error('The chat names too many files to look at.');
  };
  for (const [, ...inside] of text.matchAll(QUOTED))
    add(inside.find((part) => part !== undefined)!);
  for (const [word] of text.matchAll(WORD)) add(word);
  return found;
}

type Store = Pick<
  EventStore,
  | 'readAnswersAndOutputsIn'
  | 'keepsFilesWithTheirChat'
  | 'readDeliveredFile'
  | 'keepDeliveredFile'
>;

/**
 * Whether the chat has the content of a file its agent delivered. One without
 * a copy gets it now, before its folder can go, if the file is still the same.
 * A copy that goes after some days is none that a folder could go for.
 */
function isKeptWithChat(
  store: Store,
  threadId: string,
  file: string,
  { digest, length }: { digest: string; length: number },
): boolean {
  if (!store.keepsFilesWithTheirChat()) return false;
  if (store.readDeliveredFile(threadId, digest)) return true;
  try {
    const there = statSync(file);
    return (
      there.isFile() &&
      there.size === length &&
      store.keepDeliveredFile(threadId, digest, readFileSync(file))
    );
  } catch {
    return false;
  }
}

export function filesNamedInChats(store: Store, folder: string): NamedFiles {
  const roots = new Set([resolve(folder), realpathSync(folder)]);
  const names = new Set<string>();
  const kept = new Set<string>();
  for (const {
    threadId,
    cwd,
    delivered,
    answers,
  } of store.readAnswersAndOutputsIn(folder)) {
    const add = (written: string, isDelivered: boolean) => {
      const spelled = sep === '/' ? written.replaceAll('\\', '/') : written;
      for (const from of new Set([cwd, folder]))
        for (const root of roots) {
          const path = relative(root, resolve(from, spelled));
          if (!path || isAbsolute(path) || /^\.\.(?:[\\/]|$)/.test(path))
            continue;
          const name = path.replaceAll(sep, '/');
          if (isDelivered || !INSTALLED.test(name)) names.add(name);
        }
    };
    for (const output of delivered) {
      add(output.path, true);
      if (isKeptWithChat(store, threadId, resolve(cwd, output.path), output))
        kept.add(output.digest);
    }
    for (const answer of answers)
      for (const path of writtenPaths(answer)) add(path, false);
  }
  if (names.size > MAX_NAMES)
    throw new Error('The chats name too many files to look at.');
  return { names: [...names], kept };
}
