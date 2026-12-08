import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadPublicDocs,
  PAGES_GALLERY_SCREENS,
  renderMarkdown,
} from '../build-github-pages.mjs';

const CANONICAL_REPOSITORY = 'https://github.com/kontourai/station';
const PREDECESSOR_REPOSITORY =
  'https://github.com/briananderson1222/work-agent';

function markdownFilesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return markdownFilesUnder(entryPath);
    return entry.isFile() && /\.mdx?$/.test(entry.name) ? [entryPath] : [];
  });
}

describe('public product documentation source links', () => {
  it('renders unique section targets from visible heading text in each document', () => {
    const source = [
      '# Install **Nightly**',
      '## Install `snake_case` & [Flow](https://example.com/hidden-target)',
      '### Install Nightly',
      '#### Install Nightly-1',
      '##### Install Nightly',
      '###### Café 中文',
      '## <Quoted> "text"',
    ].join('\n');
    const html = renderMarkdown(source);
    const headings = [...html.matchAll(/<h[1-6]\b[^>]*\bid="([^"]*)"/g)];
    expect(headings.map((heading) => heading[1])).toEqual([
      'install-nightly',
      'install-snake_case--flow',
      'install-nightly-1',
      'install-nightly-1-1',
      'install-nightly-2',
      'café-中文',
      'quoted-text',
    ]);
    expect(html).toContain(
      'Install <code>snake_case</code> &amp; <a href="https://example.com/hidden-target">Flow</a>',
    );
    expect(html).toContain('&lt;Quoted&gt; &quot;text&quot;');
    expect(renderMarkdown('# Install Nightly')).toContain(
      '<h1 id="install-nightly">Install Nightly</h1>',
    );
  });

  it('resolves the getting-started installation links to rendered sections', () => {
    const source = readFileSync('docs/user/getting-started.md', 'utf8');
    const html = renderMarkdown(source);
    const links = [...html.matchAll(/<a\b[^>]*\bhref="(#[^"]+)"/g)];
    const ids = new Set(
      [...html.matchAll(/\bid="([^"]+)"/g)].map((id) => id[1]),
    );
    expect(links.map((link) => link[1])).toEqual(
      expect.arrayContaining([
        '#install-nightly',
        '#nightly-desktop-downloads',
        '#install-or-upgrade',
      ]),
    );
    for (const link of links) {
      expect(ids.has(decodeURIComponent(link[1].slice(1))), link[0]).toBe(true);
    }
  });

  it('uses the canonical Station repository in the Pages source and generator', () => {
    for (const file of [
      'docs/pages/index.html',
      'scripts/build-github-pages.mjs',
    ]) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).toContain(CANONICAL_REPOSITORY);
      expect(source, file).not.toContain(PREDECESSOR_REPOSITORY);
    }
  });

  it('admits every allowlisted public doc through the build loader', async () => {
    // The real manifest through the real admission: schema, allowed roots,
    // git tracking, and regular-file checks all run against the checked-in
    // allowlist, so an entry outside the admitted roots fails here.
    const sources = (await loadPublicDocs()).map(({ source }) => source);
    expect(sources.length).toBeGreaterThan(0);
    // Admissible by path, but contributor-internal.
    expect(sources).not.toContain('guides/testing.md');
    // The only binding between the published set and the allowlist: the
    // build reads its documents from loadPublicDocs, not a directory walk.
    const generator = readFileSync('scripts/build-github-pages.mjs', 'utf8');
    expect(generator).toContain('await loadPublicDocs()');
  });

  it('fails closed on escaping and duplicate public-doc sources', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'station-public-docs-'));
    const manifestPath = path.join(root, 'pages', 'public-docs.json');
    const options = { isTracked: () => true, manifestPath, root };
    try {
      await mkdir(path.join(root, 'pages'), { recursive: true });
      await mkdir(path.join(root, 'user'), { recursive: true });
      await writeFile(path.join(root, 'user', 'start.md'), '# Start\n');

      await writeFile(
        manifestPath,
        JSON.stringify({
          schemaVersion: 1,
          documents: [{ section: 'Start', source: '../outside.md' }],
        }),
      );
      await expect(loadPublicDocs(options)).rejects.toThrow(
        'Invalid public docs source',
      );

      await writeFile(
        manifestPath,
        JSON.stringify({
          schemaVersion: 1,
          documents: [
            { section: 'Start', source: 'user/start.md' },
            { section: 'Again', source: 'user/start.md' },
          ],
        }),
      );
      await expect(loadPublicDocs(options)).rejects.toThrow(
        'Duplicate public docs source',
      );

      await mkdir(path.join(root, 'reference'), { recursive: true });
      await writeFile(path.join(root, 'reference', 'other.md'), '# Other\n');
      await writeFile(
        manifestPath,
        JSON.stringify({
          schemaVersion: 1,
          documents: [{ section: 'Reference', source: 'reference/other.md' }],
        }),
      );
      await expect(loadPublicDocs(options)).rejects.toThrow(
        'Invalid public docs source',
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it('keeps public product copy on canonical user-facing vocabulary', () => {
    const manifest = JSON.parse(
      readFileSync('docs/pages/public-docs.json', 'utf8'),
    ) as { documents: Array<{ source: string }> };
    const publicSources = [
      'README.md',
      'docs/pages/index.html',
      ...manifest.documents.map(({ source }) => `docs/${source}`),
    ];
    const retiredPhrases = [
      'managed agent',
      'connected runtime',
      'ACP runtime',
      'ACP agent',
      'ACP-compatible',
      'multiple runtimes',
      'Product Truth: Shipped, Gap, and Next',
    ];

    for (const file of publicSources) {
      const source = readFileSync(file, 'utf8');
      for (const phrase of retiredPhrases) {
        expect(source.toLowerCase(), `${file}: ${phrase}`).not.toContain(
          phrase.toLowerCase(),
        );
      }
    }
  });

  it('makes the admitted contributor guide self-sufficient across Just platforms', () => {
    const guide = readFileSync('docs/guides/contributing.md', 'utf8');
    for (const command of [
      'brew install just',
      'cargo install just --locked',
      'winget install --id Casey.Just --exact',
      'just --version',
      "just test 'name with spaces'",
      'just test "name with spaces"',
    ])
      expect(guide).toContain(command);
  });

  it('keeps example READMEs free of retired user-facing agent categories', () => {
    const exampleReadmes = readdirSync('examples', { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join('examples', entry.name, 'README.md'))
      .filter(existsSync);
    const retiredPhrases = [
      'managed agent',
      'connected runtime',
      'ACP runtime',
      'ACP agent',
    ];

    expect(exampleReadmes.length).toBeGreaterThan(0);
    for (const file of exampleReadmes) {
      const source = readFileSync(file, 'utf8').toLowerCase();
      for (const phrase of retiredPhrases) {
        expect(source, `${file}: ${phrase}`).not.toContain(
          phrase.toLowerCase(),
        );
      }
    }
  });

  it('keeps current developer guidance on canonical agent categories', () => {
    const currentGuidance = [
      ...markdownFilesUnder('docs/guides'),
      ...markdownFilesUnder('docs/architecture'),
      ...markdownFilesUnder('docs/patterns'),
      'docs/architecture.md',
      'docs/reference/endpoints.md',
      'docs/reference/session-api.md',
    ];
    const retiredPhrases = [
      'managed agent',
      'connected runtime',
      'ACP runtime',
      'ACP agent',
      'runtime picker',
    ];

    expect(currentGuidance.length).toBeGreaterThan(0);
    for (const file of currentGuidance) {
      const source = readFileSync(file, 'utf8').toLowerCase();
      for (const phrase of retiredPhrases) {
        expect(source, `${file}: ${phrase}`).not.toContain(
          phrase.toLowerCase(),
        );
      }
    }
  });

  it('keeps generated Markdown tables horizontally reachable and focusable', () => {
    const html = renderMarkdown(
      ['| Name | Value |', '| --- | --- |', '| a | 1 |'].join('\n'),
    );
    const styles = readFileSync('docs/pages/styles.css', 'utf8');

    expect(html).toMatch(
      /<div class="table-scroll" tabindex="0" role="region" aria-label="[^"]+"><table>[\s\S]*<\/table><\/div>/,
    );
    expect(styles).toContain('.table-scroll {');
    expect(styles).toContain('overflow-x: auto;');
    expect(styles).toContain('.table-scroll:focus-visible');
  });

  it('routes contributors through the Module map', () => {
    const docsReadme = readFileSync('docs/README.md', 'utf8');
    const architecture = readFileSync('docs/architecture.md', 'utf8');

    expect(docsReadme).toContain('[architecture/module-map.md]');
    expect(architecture).toContain('[Module map](architecture/module-map.md)');
  });

  it('takes README and Pages product images from current gallery baseline screens', () => {
    const baseline = JSON.parse(
      readFileSync('tests/screenshots.baseline.json', 'utf8'),
    ) as { screens: Array<{ name: string; volatile?: boolean }> };
    // A full baseline regeneration drops screens it no longer captures and
    // stores no image for a volatile one, so either would break these images.
    const imaged = new Set(
      baseline.screens
        .filter((screen) => !screen.volatile)
        .map((screen) => screen.name),
    );

    const readme = readFileSync('README.md', 'utf8');
    const readmeScreens = [...readme.matchAll(/(?:src|srcset)="([^"]+)"/g)].map(
      ([, source]) => {
        const match = /^tests\/screenshots\.baseline\/([a-z0-9-]+)\.png$/.exec(
          source,
        );
        expect(match, `README image ${source}`).not.toBeNull();
        return match?.[1] ?? '';
      },
    );
    // The hero picture pairs a dark and a light capture of the same screen.
    expect(readmeScreens).toContain('room-task-thread-dark-desktop');
    expect(readmeScreens).toContain('room-task-thread-light-desktop');

    const index = readFileSync('docs/pages/index.html', 'utf8');
    const pagesScreens = [
      ...index.matchAll(
        /(?:(?:src|srcset)="\.\/media\/|content="https:\/\/kontourai\.github\.io\/station\/media\/)([a-z0-9-]+)\.png"/g,
      ),
    ].map(([, name]) => name);
    expect(index).toMatch(/<meta property="og:image" content="https:/);
    expect(index).toMatch(/<meta name="twitter:image" content="https:/);
    expect(pagesScreens.length).toBeGreaterThanOrEqual(3);
    // Dark and phone captures load only through <source srcset>.
    expect(pagesScreens).toContain('room-long-dark-mobile');
    expect(index).not.toMatch(/srcset="[^"]*[\s,]/);
    for (const name of pagesScreens)
      expect(PAGES_GALLERY_SCREENS, `Pages image ${name}`).toContain(name);

    for (const name of new Set([...readmeScreens, ...PAGES_GALLERY_SCREENS])) {
      expect(imaged.has(name), `baseline screen ${name}`).toBe(true);
      expect(
        existsSync(`tests/screenshots.baseline/${name}.png`),
        `baseline image ${name}`,
      ).toBe(true);
    }
  });

  it('reserves each Pages picture variant at the size of the capture it loads', () => {
    // A source without width/height borrows its <img>'s box. When that box
    // differs from the capture the source loads, a lazy image above an anchor
    // grows the page after a jump (#4801: a 390px jump to #self-host landed
    // 548px short when the phone Task capture filled a 1440x900 box).
    const baseline = JSON.parse(
      readFileSync('tests/screenshots.baseline.json', 'utf8'),
    ) as { screens: Array<{ name: string; width: number; height: number }> };
    const size = new Map(
      baseline.screens.map((screen) => [
        screen.name,
        `${screen.width}x${screen.height}`,
      ]),
    );
    const index = readFileSync('docs/pages/index.html', 'utf8');
    const attribute = (tag: string, name: string) =>
      new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
    const pictures = [...index.matchAll(/<picture\b[\s\S]*?<\/picture>/g)].map(
      ([picture]) => picture,
    );
    expect(pictures.length).toBeGreaterThanOrEqual(5);
    let variants = 0;
    for (const picture of pictures) {
      const img = /<img\b[^>]*>/.exec(picture)?.[0] ?? '';
      const imgBox = `${attribute(img, 'width')}x${attribute(img, 'height')}`;
      for (const tag of picture.match(/<(?:source|img)\b[^>]*>/g) ?? []) {
        const file = attribute(tag, tag.startsWith('<img') ? 'src' : 'srcset');
        const name = /^\.\/media\/([a-z0-9-]+)\.png$/.exec(file ?? '')?.[1];
        expect(name, `picture variant ${file}`).toBeDefined();
        const width = attribute(tag, 'width');
        const height = attribute(tag, 'height');
        const reserved = width && height ? `${width}x${height}` : imgBox;
        expect(reserved, `reserved box for ${name}`).toBe(size.get(name!));
        // The manifest's size must be the committed PNG's own: read the
        // IHDR width and height (bytes 16-23) so a resized image fails even
        // when the JSON and HTML are unchanged.
        const png = readFileSync(`tests/screenshots.baseline/${name}.png`);
        expect(
          png.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')),
          `${name} is a PNG`,
        ).toBe(true);
        expect(png.subarray(12, 16).toString('latin1'), `${name} IHDR`).toBe(
          'IHDR',
        );
        expect(
          `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`,
          `${name} PNG size`,
        ).toBe(size.get(name!));
        variants += 1;
      }
    }
    // 12 captures: the hero pair, two phone figures and the Task figure.
    expect(variants).toBe(12);

    // Engines that ignore <source> width/height still reserve the right box
    // from CSS: the Task figure's ratio follows the capture each breakpoint
    // loads, under the same media condition as its phone <source>.
    const css = readFileSync('docs/pages/styles.css', 'utf8');
    const ratio = (block: string) =>
      /\.story-media\.task-figure img\s*\{\s*aspect-ratio:\s*(\d+)\s*\/\s*(\d+);/
        .exec(block)
        ?.slice(1)
        .join('x');
    const phoneSource = /<source media="\(max-width: (\d+)px\)"/.exec(index);
    expect(phoneSource, 'Task phone <source> media').not.toBeNull();
    const phoneBlock = new RegExp(
      `@media \\(max-width: ${phoneSource![1]}px\\) \\{\\s*\\.story-media\\.task-figure img \\{[^}]*\\}`,
    ).exec(css)?.[0];
    expect(ratio(css), 'Task figure desktop ratio').toBe(
      size.get('task-capabilities-light-desktop'),
    );
    expect(ratio(phoneBlock ?? ''), 'Task figure phone ratio').toBe(
      size.get('task-capabilities-light-mobile'),
    );
  });

  it('links contributors to the repository and public documentation boundaries', () => {
    const readme = readFileSync('README.md', 'utf8');
    const contributing = readFileSync('CONTRIBUTING.md', 'utf8');

    expect(readme).toContain('[Contributing](CONTRIBUTING.md)');
    expect(contributing).toContain('docs/pages/public-docs.json');
  });
});
