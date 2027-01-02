import type { CodingFileEntry } from '@kontourai/station-sdk';

interface FilteredTree {
  /** Pruned tree containing only matches and their ancestor directories. */
  tree: CodingFileEntry[];
  /** Directory paths that should be force-expanded to reveal the matches. */
  expanded: Set<string>;
}

/**
 * The listed entries, at any depth, whose name holds `query`, or whose path
 * does when it has a `/`: what the whole-project search matches too.
 */
export function listedMatches(
  entries: CodingFileEntry[],
  query: string,
): CodingFileEntry[] {
  const wanted = query.toLowerCase();
  const by = wanted.includes('/') ? 'path' : 'name';
  const matches: CodingFileEntry[] = [];
  const visit = (level: CodingFileEntry[]) => {
    for (const entry of level) {
      if (entry[by].toLowerCase().includes(wanted)) matches.push(entry);
      if (entry.children) visit(entry.children);
    }
  };
  visit(entries);
  return matches;
}

/**
 * Matches, each once and under its folders, in the order of the tree. A found
 * folder is read when it is opened.
 */
export function treeOfMatches(matches: CodingFileEntry[]): FilteredTree {
  const tree: CodingFileEntry[] = [];
  const expanded = new Set<string>();
  const folders = new Map<string, CodingFileEntry>();
  const levelOf = (path: string): CodingFileEntry[] => {
    const cut = path.lastIndexOf('/');
    if (cut < 0) return tree;
    const parent = path.slice(0, cut);
    let folder = folders.get(parent);
    if (!folder) {
      folder = {
        name: parent.slice(parent.lastIndexOf('/') + 1),
        path: parent,
        type: 'directory',
        children: [],
      };
      folders.set(parent, folder);
      levelOf(parent).push(folder);
    }
    // It has a match inside, so it shows that instead of everything.
    delete folder.contents;
    expanded.add(parent);
    folder.children ??= [];
    return folder.children;
  };
  const collator = new Intl.Collator('en', { numeric: true });
  // Shorter paths first, so a found folder exists before what is in it.
  const byPath = [
    ...new Map(matches.map((match) => [match.path, match])).values(),
  ].sort((a, b) => collator.compare(a.path, b.path));
  for (const match of byPath) {
    if (match.type === 'file') levelOf(match.path).push(match);
    else if (!folders.has(match.path)) {
      const folder: CodingFileEntry = {
        ...match,
        children: [],
        contents: 'not-loaded',
      };
      folders.set(match.path, folder);
      levelOf(match.path).push(folder);
    }
  }
  return { tree, expanded };
}
