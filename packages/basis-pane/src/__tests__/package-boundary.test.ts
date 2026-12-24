import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const source = join(root, 'src');
const external = [
  'react',
  'react/jsx-runtime',
  '@tanstack/react-query',
  '@kontourai/*',
];

// The combined public SessionInventory renderer and view-model boundary was
// 4,065 gzip bytes before the selected-row detail slot. The visible detail
// action and expanded semantics add 58 bytes. Body readers remain in the lazy
// Station host. Cap the measured combined boundary without extra headroom.
// #4176 lets a host whose chrome titles the reader own that title
// (`titleOwner`), so the pane does not repeat it: measured 4,148.
// #4178 names a command with no recorded result with the shared StatusBadge
// (imported from @kontourai/ui, external here): measured 4,234.
// Chat Details shares the group reader with one focus target: measured 4,217.
const SESSION_INVENTORY_V1_BROWSER_GZIP_BYTES = 4_217;

async function bundledGzipBytes(entry: string) {
  const result = await build({
    entryPoints: [join(source, entry)],
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    write: false,
    external,
    loader: { '.css': 'empty' },
  });
  return gzipSync(result.outputFiles[0]!.contents, { level: 9 }).byteLength;
}

async function combinedSessionInventoryGzipBytes() {
  const result = await build({
    stdin: {
      contents:
        "export { SessionInventory } from './SessionInventory';\nexport * from './session-inventory-view';\n",
      resolveDir: source,
      sourcefile: 'session-inventory-combined.ts',
      loader: 'ts',
    },
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    write: false,
    external,
    loader: { '.css': 'empty' },
  });
  return gzipSync(result.outputFiles[0]!.contents, { level: 9 }).byteLength;
}

describe('@kontourai/station-basis-pane package boundary', () => {
  test('uses published contracts and keeps the optional Surface MCP client out', async () => {
    const files = (await readdir(join(import.meta.dirname, '..'))).filter(
      (name) => /\.(ts|tsx)$/u.test(name),
    );
    const source = (
      await Promise.all(
        files.map((name) =>
          readFile(join(import.meta.dirname, '..', name), 'utf8'),
        ),
      )
    ).join('\n');
    expect(source).not.toMatch(
      /src-ui|src-server|@kontourai\/surface\/basis\/mcp/u,
    );
    expect(source).not.toMatch(/from ['"]@kontourai\/surface['"]/u);
    expect(source).toContain('@kontourai/surface/basis/view');
    expect(source).not.toContain('StationBasisPaneHost');
  });

  test('keeps the package-owned JS and CSS within explicit budgets', async () => {
    expect(await bundledGzipBytes('StationBasisPane.tsx')).toBeLessThanOrEqual(
      5_512,
    );
    // Raised from 6_800 for #1536 B3: telling the route's deliberate 404 apart
    // from a read that could not be performed costs the affordance the
    // `AnswerBasisRequestError` check, and review H3 added the title that
    // states what is true of BOTH 404 cases without claiming which.
    // Measured 6_862 at that change.
    // Raised from 6_880 for the owner decision on #926 (epic #418): the
    // answer chip names a notable Surface standing on its face (a closed list
    // of Surface's standing codes), carries the standing in its accessible
    // name and uses Surface's description as its title. Measured 6_925 at
    // that change (main was 6_877). Raised again to 7_020 when the notable
    // chip split its text into a "Basis · " lead and an ellipsizable Surface
    // label with the full label in its tooltip (narrow docks, #3926 review):
    // measured 6_982, leaving 38 bytes of headroom.
    expect(await bundledGzipBytes('index.ts')).toBeLessThanOrEqual(7_020);
    expect(
      await bundledGzipBytes('workspace-basis-pane.ts'),
    ).toBeLessThanOrEqual(1_536);
    expect(await combinedSessionInventoryGzipBytes()).toBeLessThanOrEqual(
      SESSION_INVENTORY_V1_BROWSER_GZIP_BYTES,
    );

    const css = await readFile(join(source, 'station-basis-pane.css'));
    const minified = await build({
      stdin: {
        contents: css,
        sourcefile: 'station-basis-pane.css',
        loader: 'css',
      },
      minify: true,
      write: false,
    });
    expect(
      gzipSync(minified.outputFiles[0]!.contents, { level: 9 }).byteLength,
    ).toBeLessThanOrEqual(640);
  });
});
