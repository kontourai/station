// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the exemptions and cases are source text the scan reads, not templates.
/**
 * No surface numbers a pull request itself (#4834).
 *
 * A GitLab merge request is `!42`, a GitHub pull request `#42`, and
 * `pullRequestWording` in `@kontourai/station-contracts/conversation-pull-request-links`
 * is the one place that knows which. Every surface that wrote `#${link.ref}`
 * itself showed GitLab's merge requests with GitHub's mark, so this scans the
 * UI and the contracts package (where `station-tool-phrases` and the Task lane
 * words live) for a `#` written in front of a `.ref`:
 *
 * - a template, `#${link.ref}` or `#${oneLine(link.ref)}`;
 * - JSX text, `#{link.ref}`;
 * - a concatenation, `'#' + link.ref`;
 * - a bare `#` mark returned for a reference (`return '#'`), as the composer
 *   draft once did for every pull request token;
 * - a card word or action that names the kind itself (`word: 'PR merged'`,
 *   `prOpen: 'PR open'`, `label: 'Open PR'`), where a GitLab card says MR;
 * - a reading status that names the kind itself (`'Finding pull requests…'`),
 *   where the list's own wording names the forge.
 *
 * Every file under those roots is scanned, so a new surface is covered the
 * moment it lands. Consumer tests per surface prove the words reach the
 * screen; this proves no surface goes around the helper.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, test } from 'vitest';

const REPO = join(__dirname, '..', '..', '..');
const ROOTS = ['src-ui/src', 'packages/contracts/src'];

/**
 * Global, and `\s*` may cross a line break: JSX collapses `#` at the end of
 * one line and `{link.ref}` on the next into the same `# 42` text.
 */
const LITERAL_REFERENCE = [
  /#\$\{[^}]*\.ref\b[^}]*\}/g,
  /#\s*\{[^}]*\.ref\b[^}]*\}/g,
  /['"`]#['"`]\s*\+\s*[\w.?!()]*\.ref\b/g,
  /\breturn\s+['"`]#['"`]/g,
  /\b(?:word|label|draft|prOpen):\s*['"`](?:Draft PR|PR open|PR merged|PR status unavailable|Open PR)['"`]/g,
  /['"`](?:Finding|Loading|Reading) (?:pull|merge) requests/g,
];

const matches = (text: string) =>
  LITERAL_REFERENCE.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => match.index ?? 0),
  );

/**
 * Lines that join a pull request's identity into a key nobody reads: a React
 * key, a menu item id, a pane id. They must stay as they are, because changing
 * them would change storage or routing (#4834 keeps both). Keyed on the exact
 * trimmed line, so a visible label added to the same file still fails.
 */
const IDENTITY_KEYS: ReadonlyArray<{
  file: string;
  line: string;
  why: string;
}> = [
  {
    file: 'packages/contracts/src/conversation-pull-request-links.ts',
    line: 'reference: `#${link.ref}`,',
    why: 'The helper itself: the one place the GitHub mark is written.',
  },
  {
    file: 'packages/contracts/src/workspace-pull-request-pane.ts',
    line: 'return `${WORKSPACE_PULL_REQUEST_PANE_ID_PREFIX}${host}/${owner}/${repository}#${key.ref}`;',
    why: 'The pull request pane id: persisted in layouts and parsed back by parseWorkspacePullRequestPaneId, never shown.',
  },
  {
    file: 'src-ui/src/components/chat/ChatInputArea.tsx',
    line: 'key={`${pullRequestLinkOffer.repository.owner}/${pullRequestLinkOffer.repository.name}#${pullRequestLinkOffer.ref}`}',
    why: 'A React key that remounts the link offer per pull request.',
  },
  {
    file: 'src-ui/src/components/chat-dock/ChatInboxHoverCard.tsx',
    line: 'key={`${link.source}:${link.host}/${link.repository.owner}/${link.repository.name}#${link.ref}`}',
    why: 'A React key for a hover card row.',
  },
  {
    file: 'src-ui/src/components/chat-dock/SessionContextCard.tsx',
    line: 'key={`${link.source}:${link.host}/${link.repository.owner}/${link.repository.name}#${link.ref}`}',
    why: 'A React key for a session context card row.',
  },
  {
    file: 'src-ui/src/components/chat-dock/InboxLinkedPullRequest.tsx',
    line: 'id: `${link.provider}:${link.host}/${link.repository.owner}/${link.repository.name}#${link.ref}`,',
    why: 'An AnchoredMenuActions item id; the item label comes from the helper.',
  },
  {
    file: 'src-ui/src/components/chat-dock/InboxScopeFilter.tsx',
    line: "{ value: 'merged', label: 'PR merged' },",
    why: 'A filter over every chat whatever its forge: it names a state, not one link, and its value is stored.',
  },
  {
    file: 'src-ui/src/components/coding-layout/CodingDiffPaneBody.tsx',
    line: '? `jump:${jump.host}/${jump.repository.owner}/${jump.repository.name}#${jump.ref}`',
    why: 'A React key that remounts the pull request panel for a new jump.',
  },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === '__tests__' || name === 'node_modules'
        ? []
        : sourceFiles(path);
    return /\.tsx?$/.test(name) &&
      !/\.(test|spec|stories)\.tsx?$/.test(name) &&
      !name.endsWith('.d.ts')
      ? [path]
      : [];
  });
}

function literalReferences() {
  return ROOTS.flatMap((root) =>
    sourceFiles(join(REPO, root)).flatMap((path) => {
      const file = relative(REPO, path).split(sep).join('/');
      const text = readFileSync(path, 'utf8');
      const lines = text.split('\n');
      return [
        ...new Set(
          matches(text).map((at) => text.slice(0, at).split('\n').length),
        ),
      ].map((line) => ({
        file,
        line: lines[line - 1]!.trim(),
        at: `${file}:${line}`,
      }));
    }),
  );
}

describe('pull request references come from pullRequestWording (#4834)', () => {
  test('no surface writes `#` in front of a pull request number itself', () => {
    const found = literalReferences().filter(
      (hit) =>
        !IDENTITY_KEYS.some(
          (key) => key.file === hit.file && key.line === hit.line,
        ),
    );
    expect(
      found.map(({ at, line }) => `${at}: ${line}`),
      'Use pullRequestWording(link).reference: a GitLab merge request is !n',
    ).toEqual([]);
  });

  test('every identity-key exemption still matches a line', () => {
    const hits = literalReferences();
    const stale = IDENTITY_KEYS.filter(
      (key) =>
        !hits.some((hit) => hit.file === key.file && hit.line === key.line),
    );
    expect(stale.map(({ file, line }) => `${file}: ${line}`)).toEqual([]);
  });

  test('the scan finds a literal reference in each form it names', () => {
    for (const line of [
      'label: `#${link.ref}`,',
      '<span>#{pullRequest.ref}</span>',
      '{owner}/{name} #\n            {pullRequest.ref}',
      "const label = '#' + link.ref;",
      'title: `Open ${owner}/${name} #${oneLine(link.ref)}`,',
      "  if (isPullRequestReferenceToken(token)) return '#';",
      "      word: 'PR merged',",
      "  prOpen: 'PR open',",
      "      label: 'Open PR' as const,",
      "  else if (recent.isLoading) status = 'Finding pull requests…';",
    ])
      expect(matches(line), line).toHaveLength(1);
  });
});
