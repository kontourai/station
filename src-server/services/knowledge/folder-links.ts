import { posix } from 'node:path';
import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';

const markdown = /\.(?:md|markdown)$/i;
type FolderLink = {
  source: string;
  target: string;
  kind: 'wikilink' | 'markdown';
};

// Bracket-free captures keep a run of malformed openers from rescanning the line.
const tokens = /\\[\\[`]|`+|\[\[([^[\]`]+)\]\]|\[[^[\]`]*\]\(([^[\]()`]+)\)/g;

function* destinations(body: string) {
  let fence = '';
  for (const raw of body.split(/\r\n?|\n/)) {
    const line = raw.replace(/^(?: {0,3}> ?)+/, '');
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (/^(?: {4}| {0,3}\t)/.test(line)) continue;
    let code = '';
    for (const match of line.matchAll(tokens)) {
      const [token, wiki, href] = match;
      if (token.startsWith('`')) {
        if (!code) code = token;
        else if (code === token) code = '';
      } else if (!code && (wiki || href) && line[match.index - 1] !== '!') {
        yield { wiki, href };
      }
    }
  }
}

function localPath(wiki: string | undefined, href: string) {
  let path = wiki
    ? wiki.split('|', 1)[0].trim()
    : href.replaceAll('\\ ', '%20');
  if (!wiki && /\s/.test(path)) return;
  path = path.split('#', 1)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    return;
  }
  if (!path || path.startsWith('/') || /[\\:?\p{Cc}]/u.test(path)) return;
  return path;
}

type Index = Map<string, string | null>;
function add(index: Index, key: string, id: string) {
  index.set(key, index.has(key) ? null : id);
}

/** Resolve only explicit references to records already authorized in this folder. */
export function* folderLinks(
  records: readonly KitRecord[],
  complete: boolean,
): Generator<FolderLink> {
  const files: Index = new Map();
  const paths: Index = new Map();
  const names: Index = new Map();
  for (const { id, title } of records) {
    add(files, title, id);
    add(paths, title, id);
    if (complete) add(names, posix.basename(title), id);
    if (markdown.test(title)) {
      const stem = title.replace(markdown, '');
      add(paths, stem, id);
      if (complete) add(names, posix.basename(stem), id);
    }
  }
  for (const { id: source, title, body } of records) {
    if (!markdown.test(title)) continue;
    const directory = posix.dirname(title);
    const seen = new Set<string>();
    for (const { wiki, href } of destinations(body)) {
      const path = localPath(wiki, href);
      if (!path) continue;
      // Bare wiki names require a unique match across the entire folder. Qualified
      // wiki paths start at the root unless they explicitly use ./ or ../.
      let target: string | null | undefined;
      if (!wiki) target = files.get(posix.join(directory, path));
      else if (!path.includes('/')) target = names.get(path);
      else if (path.startsWith('./') || path.startsWith('../'))
        target = paths.get(posix.join(directory, path));
      else target = paths.get(posix.normalize(path));
      const kind = wiki ? 'wikilink' : 'markdown';
      if (!target || target === source || seen.has(kind + target)) continue;
      seen.add(kind + target);
      yield { source, target, kind };
    }
  }
}
