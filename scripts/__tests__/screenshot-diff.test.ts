import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  baselineImageFileName,
  baselineImagesDir,
  buildDiffImage,
  DEFAULT_BASELINE_PATH,
  DEFAULT_GALLERY_DIR,
  hashScreenshot,
  parseScreenshotDiffArgs,
  runBaseline,
  runDiff,
  VOLATILE_REFERENCE_SUFFIX,
} from '../screenshot-diff.mjs';

const SCRIPT_PATH = resolve(import.meta.dirname, '../screenshot-diff.mjs');

/** A solid-color PNG buffer — sha256-exact comparison needs no special
 * discriminating shape; any two distinct colors hash differently. */
function solidPng(width: number, height: number, [r, g, b]: number[]) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (width * y + x) << 2;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function runScript(args: string[], cwd: string) {
  try {
    const stdout = execFileSync('node', [SCRIPT_PATH, ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const execError = error as {
      status: number | null;
      stdout?: string;
      stderr?: string;
    };
    return {
      status: execError.status ?? 1,
      stdout: execError.stdout ?? '',
      stderr: execError.stderr ?? '',
    };
  }
}

// Removed in an after-hook whether the test passed or not (#2421).
const makeTempDir = trackTempDirs();

describe('pixelSha256 / hashScreenshot', () => {
  it('is deterministic for identical pixels', () => {
    const png = solidPng(40, 30, [30, 60, 90]);
    expect(hashScreenshot(png)).toEqual(hashScreenshot(png));
  });

  it('produces a 64 lowercase-hex-char sha256', () => {
    const { sha256 } = hashScreenshot(solidPng(40, 30, [30, 60, 90]));
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs for any distinct pixel content', () => {
    const a = hashScreenshot(solidPng(40, 30, [30, 60, 90]));
    const b = hashScreenshot(solidPng(40, 30, [30, 60, 91]));
    expect(a.sha256).not.toBe(b.sha256);
  });

  it('reports the decoded width/height', () => {
    const { width, height } = hashScreenshot(solidPng(41, 33, [0, 0, 0]));
    expect(width).toBe(41);
    expect(height).toBe(33);
  });
});

describe('buildDiffImage', () => {
  it('finds zero differing pixels for identical buffers', () => {
    const png = PNG.sync.read(solidPng(10, 10, [10, 20, 30]));
    const { differing, total } = buildDiffImage(
      png.data,
      png.data,
      png.width,
      png.height,
    );
    expect(differing).toBe(0);
    expect(total).toBe(100);
  });

  it('counts exactly the pixels that differ', () => {
    const base = PNG.sync.read(solidPng(10, 10, [10, 20, 30])).data;
    const changed = PNG.sync.read(solidPng(10, 10, [10, 20, 30])).data;
    // Flip 3 pixels.
    for (const i of [0, 4, 8]) {
      changed[i * 4] = 255;
    }
    const { differing } = buildDiffImage(base, changed, 10, 10);
    expect(differing).toBe(3);
  });
});

describe('baselineImagesDir', () => {
  it('strips .json and uses the manifest basename as a sibling directory', () => {
    expect(baselineImagesDir('tests/screenshots.baseline.json')).toBe(
      'tests/screenshots.baseline',
    );
  });
});

describe('parseScreenshotDiffArgs', () => {
  it('requires a recognized mode', () => {
    expect(() => parseScreenshotDiffArgs([])).toThrow(/Usage/);
    expect(() => parseScreenshotDiffArgs(['bogus'])).toThrow(/Usage/);
  });

  it('applies defaults', () => {
    const options = parseScreenshotDiffArgs(['diff']);
    expect(options.gallery).toBe(DEFAULT_GALLERY_DIR);
    expect(options.baseline).toBe(DEFAULT_BASELINE_PATH);
    expect(options.allowPartial).toBe(false);
    expect(options.screens).toBeNull();
    expect(options.diffDir).toBeNull();
  });

  it('parses --screens as a trimmed, comma-separated list', () => {
    const options = parseScreenshotDiffArgs([
      'diff',
      '--screens= home , agents ,',
    ]);
    expect(options.screens).toEqual(['home', 'agents']);
  });

  it('no longer accepts --threshold (exact comparison has none)', () => {
    expect(() => parseScreenshotDiffArgs(['diff', '--threshold=10'])).toThrow(
      /Unrecognized option/,
    );
  });

  it('accepts --diff-dir and --allow-partial', () => {
    const options = parseScreenshotDiffArgs([
      'baseline',
      '--diff-dir=/tmp/x',
      '--allow-partial',
    ]);
    expect(options.diffDir).toBe('/tmp/x');
    expect(options.allowPartial).toBe(true);
  });

  it('rejects an unrecognized option', () => {
    expect(() => parseScreenshotDiffArgs(['diff', '--bogus=1'])).toThrow(
      /Unrecognized option/,
    );
  });
});

describe('runBaseline and runDiff (in-process)', () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * `variant` shifts every screen's pixels so a SECOND capture of the same
   * screens is distinguishable from the first. Without it an assertion that a
   * reference image was re-stored cannot fail: the bytes are identical whether
   * the file was rewritten or merely left in place. Default 0 keeps the original
   * fixture colors for every existing caller.
   */
  function writeCapture(
    galleryDir: string,
    screens: { name: string; ok: boolean; error?: string }[],
    selection: string[] | null,
    variant = 0,
  ) {
    for (const screen of screens) {
      if (screen.ok) {
        writeFileSync(
          join(galleryDir, `${screen.name}.png`),
          screen.name === 'b'
            ? solidPng(120, 80, [200, 40 + variant, 40])
            : solidPng(120, 80, [50, 100 + variant, 150]),
        );
      }
    }
    writeFileSync(
      join(galleryDir, 'capture.json'),
      JSON.stringify({
        schemaVersion: 1,
        runId: null,
        capturedAt: '2026-01-01T00:00:00.000Z',
        selection,
        screens: screens.map((s) => ({
          file: `${s.name}.png`,
          ok: s.ok,
          name: s.name,
          error: s.error ?? null,
        })),
      }),
    );
  }

  it('writes a baseline from a full, all-ok capture (REPLACE)', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    const baselinePath = join(dir, 'baseline.json');
    const result = runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    expect(result).toEqual({
      updated: 2,
      preservedVolatile: 0,
      total: 2,
      replaced: true,
    });
  });

  it('refuses a capture whose name or file would reach outside the gallery or baseline', () => {
    // A gallery can be a downloaded CI artifact produced by a fork's code, so
    // capture.json is untrusted input to the baseline writer.
    dir = makeTempDir('screenshot-diff-');
    const galleryDir = join(dir, 'gallery');
    mkdirSync(galleryDir);
    writeCapture(galleryDir, [{ name: 'a', ok: true }], null);
    const capturePath = join(galleryDir, 'capture.json');
    const capture = JSON.parse(readFileSync(capturePath, 'utf8'));
    const baselinePath = join(dir, 'baseline', 'baseline.json');
    const attempt = (screen: Record<string, unknown>) => {
      writeFileSync(
        capturePath,
        JSON.stringify({
          ...capture,
          screens: [{ ...capture.screens[0], ...screen }],
        }),
      );
      return () =>
        runBaseline(
          { gallery: galleryDir, baseline: baselinePath, allowPartial: false },
          { log: () => {} },
        );
    };
    expect(attempt({ name: '../../escaped' })).toThrow(/screen name/);
    expect(existsSync(join(dir, 'escaped.png'))).toBe(false);
    expect(attempt({ file: '../outside.png' })).toThrow(/outside the gallery/);
    expect(attempt({ file: '/etc/hosts' })).toThrow(/outside the gallery/);
    // The fixture itself is accepted, so the refusals above are about the
    // hostile fields, not the harness.
    expect(attempt({})().updated).toBe(1);
  });

  it('refuses a partial-selection capture without --allow-partial', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    writeCapture(dir, [{ name: 'a', ok: true }], ['a']);
    const baselinePath = join(dir, 'baseline.json');
    expect(() =>
      runBaseline(
        { gallery: dir, baseline: baselinePath, allowPartial: false },
        { log: () => {} },
      ),
    ).toThrow(/targeted run/);
  });

  it('refuses a full capture with a failed screen without --allow-partial', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: false, error: 'boom' },
      ],
      null,
    );
    const baselinePath = join(dir, 'baseline.json');
    expect(() =>
      runBaseline(
        { gallery: dir, baseline: baselinePath, allowPartial: false },
        { log: () => {} },
      ),
    ).toThrow(/failed screen/);
  });

  it('--allow-partial MERGES: only captured screens change, others survive untouched', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');

    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );

    // A targeted rerun of only 'a', with a failed 'c' thrown in — 'b' must
    // survive untouched and 'c' must never be written.
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'c', ok: false, error: 'boom' },
      ],
      ['a', 'c'],
    );
    const result = runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: true },
      { log: () => {} },
    );
    expect(result).toEqual({
      updated: 1,
      preservedVolatile: 0,
      total: 2,
      replaced: false,
    });
  });

  it('a REPLACE run preserves a hand-marked volatile entry and never overwrites it with a hash', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    const manifest = JSON.parse(readFileSync(baselinePath, 'utf8'));
    manifest.screens = manifest.screens.map((entry: { name: string }) =>
      entry.name === 'b'
        ? { name: 'b', volatile: true, reason: 'test reason' }
        : entry,
    );
    writeFileSync(baselinePath, JSON.stringify(manifest));

    // Full REPLACE rerun — 'b' must survive as the SAME volatile entry, not
    // get overwritten with a freshly computed hash.
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    const result = runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    expect(result.preservedVolatile).toBe(1);
    const after = JSON.parse(readFileSync(baselinePath, 'utf8'));
    const bEntry = after.screens.find((s: { name: string }) => s.name === 'b');
    expect(bEntry).toEqual({
      name: 'b',
      volatile: true,
      reason: 'test reason',
    });
  });

  /**
   * The shape every #1652 case starts from: one full REPLACE run, then 'b'
   * marked volatile by hand. Leaves the auto-generated `b.png` the first run
   * stored still on disk, which is exactly the state that makes the
   * present-but-stale hazard reachable.
   */
  function seedWithVolatileB() {
    const baselinePath = join(dir, 'baseline.json');
    const imagesDir = baselineImagesDir(baselinePath);
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    const manifest = JSON.parse(readFileSync(baselinePath, 'utf8'));
    manifest.screens = manifest.screens.map((entry: { name: string }) =>
      entry.name === 'b'
        ? { name: 'b', volatile: true, reason: 'test reason' }
        : entry,
    );
    writeFileSync(baselinePath, JSON.stringify(manifest));
    return { baselinePath, imagesDir };
  }

  it('names a volatile entry a reference file no capture can write, and a non-volatile one the capture file', () => {
    // Literals, not the exported suffix: the point is to pin the name, and an
    // assertion built from the constant would move with it.
    expect(baselineImageFileName({ name: 'x', volatile: true })).toBe(
      'x.reference.png',
    );
    expect(baselineImageFileName({ name: 'x' })).toBe('x.png');
    expect(VOLATILE_REFERENCE_SUFFIX).toBe('.reference.png');
  });

  /**
   * #1652: a volatile entry's reason may point a human at a hand-curated
   * reference image, and the REPLACE path used to delete it by construction —
   * its keep set was derived from non-volatile entries only. Nothing covered
   * the deletion loop at all, in either direction.
   *
   * The reference is deliberately given different pixels AND different
   * dimensions from anything a capture of that screen produces, so surviving
   * byte-identical is only possible if the loop neither deleted nor rewrote it.
   */
  it('a REPLACE run leaves a hand-added reference image for a volatile entry byte-identical, and still re-stores the non-volatile ones', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const { baselinePath, imagesDir } = seedWithVolatileB();

    // Stand in for the human, at the name a capture can never write.
    const curated = solidPng(31, 17, [7, 8, 9]);
    writeFileSync(join(imagesDir, 'b.reference.png'), curated);

    // variant: 1 — this second capture's pixels differ from the first run's, so
    // the "re-stored" assertion below fails if the file were merely left alone.
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
      1,
    );
    const result = runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );

    expect(result).toEqual({
      updated: 1,
      preservedVolatile: 1,
      total: 2,
      replaced: true,
    });
    expect(readFileSync(join(imagesDir, 'b.reference.png'))).toEqual(curated);
    // The non-volatile entry is re-stored from THIS capture, so preserving the
    // reference has not turned the keep set into "leave everything alone".
    expect(readFileSync(join(imagesDir, 'a.png'))).toEqual(
      readFileSync(join(dir, 'a.png')),
    );
  });

  /**
   * The half that keeps the fix from being the original defect with its polarity
   * flipped. A volatile entry carries no hash, so nothing ever refreshes or
   * enforces an image sitting at its capture name — if REPLACE preserved
   * `<name>.png` for a volatile entry, a screen marked volatile while its
   * auto-generated capture was still on disk would keep that capture forever
   * while the manifest asserted no reference is committed.
   */
  it('a REPLACE run prunes the auto-generated capture left behind when a screen becomes volatile', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const { baselinePath, imagesDir } = seedWithVolatileB();

    // The first run stored this while 'b' was still non-volatile.
    expect(existsSync(join(imagesDir, 'b.png'))).toBe(true);

    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );

    // Pruned, because no current entry claims that name any more.
    expect(existsSync(join(imagesDir, 'b.png'))).toBe(false);
    // And nothing was silently written in its place at the reference name.
    expect(existsSync(join(imagesDir, 'b.reference.png'))).toBe(false);
    expect(existsSync(join(imagesDir, 'a.png'))).toBe(true);
  });

  it('a REPLACE run still deletes a reference image no current manifest entry claims', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const { baselinePath, imagesDir } = seedWithVolatileB();

    // A genuine orphan: a screen this baseline no longer has any entry for,
    // alongside the volatile entry's own reference so the two dispositions are
    // decided in the same run.
    writeFileSync(
      join(imagesDir, 'b.reference.png'),
      solidPng(31, 17, [7, 8, 9]),
    );
    writeFileSync(
      join(imagesDir, 'retired-screen.png'),
      solidPng(12, 9, [3, 2, 1]),
    );
    // The mirror case: 'a' is NOT volatile, so it claims 'a.png' and nothing
    // else. A reference-suffixed file beside it is unclaimed and must prune like
    // any other orphan — the suffix is not a blanket exemption.
    writeFileSync(
      join(imagesDir, 'a.reference.png'),
      solidPng(9, 9, [4, 5, 6]),
    );

    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );

    expect(existsSync(join(imagesDir, 'retired-screen.png'))).toBe(false);
    expect(existsSync(join(imagesDir, 'a.reference.png'))).toBe(false);
    expect(existsSync(join(imagesDir, 'b.reference.png'))).toBe(true);
    expect(existsSync(join(imagesDir, 'a.png'))).toBe(true);
  });

  it('REPLACE refuses when it would drop more than half of the existing baseline, without --force-replace', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
        { name: 'c', ok: true },
        { name: 'd', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    // A near-empty REPLACE capture — only 1 of the previous 4 screens — is
    // the realistic shape of a baseline-conflict resolution that collapsed
    // the manifest array, not an intentional mass screen retirement.
    writeCapture(dir, [{ name: 'a', ok: true }], null);
    expect(() =>
      runBaseline(
        { gallery: dir, baseline: baselinePath, allowPartial: false },
        { log: () => {} },
      ),
    ).toThrow(/more than half/);
    // The refused attempt must leave the existing baseline untouched.
    const after = JSON.parse(readFileSync(baselinePath, 'utf8'));
    expect(after.screens).toHaveLength(4);
  });

  it('REPLACE allows dropping more than half of the existing baseline with --force-replace', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
        { name: 'c', ok: true },
        { name: 'd', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    writeCapture(dir, [{ name: 'a', ok: true }], null);
    const result = runBaseline(
      {
        gallery: dir,
        baseline: baselinePath,
        allowPartial: false,
        forceReplace: true,
      },
      { log: () => {} },
    );
    expect(result).toEqual({
      updated: 1,
      preservedVolatile: 0,
      total: 1,
      replaced: true,
    });
  });

  it('REPLACE does not refuse at exactly half (only a MORE-than-half drop is refused)', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
        { name: 'c', ok: true },
        { name: 'd', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    const result = runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    expect(result.total).toBe(2);
  });

  it('diff reports unchanged for an identical rerun, counted as comparisons', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    const result = runDiff(
      { gallery: dir, baseline: baselinePath, screens: null },
      { log: () => {} },
    );
    expect(result.exitCode).toBe(0);
    expect(result.comparisons).toBe(2);
    expect(result.rows.every((r) => r.status === 'unchanged')).toBe(true);
  });

  it('diff reports changed/new/capture-failed/missing-from-gallery correctly, and only "changed" is named', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );

    // 'a' changes pixels, 'b' fails to capture this run, 'c' is new.
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: false, error: 'crashed' },
        { name: 'c', ok: true },
      ],
      null,
    );
    writeFileSync(join(dir, 'a.png'), solidPng(120, 80, [1, 2, 3]));
    const result = runDiff(
      { gallery: dir, baseline: baselinePath, screens: null },
      { log: () => {} },
    );
    const byName = Object.fromEntries(
      result.rows.map((r) => [r.name, r.status]),
    );
    expect(byName.a).toBe('changed');
    expect(byName.b).toBe('capture-failed');
    expect(byName.c).toBe('new');
    expect(result.exitCode).toBe(1);
    // `failing` deliberately covers every exit-driving status
    // (changed/capture-failed/missing-from-gallery), not only visual
    // regressions — both 'a' (changed) and 'b' (capture-failed) belong here.
    expect(result.failing.map((r) => r.name).sort()).toEqual(['a', 'b']);
    expect(
      result.rows.filter((r) => r.status === 'changed').map((r) => r.name),
    ).toEqual(['a']);
  });

  it('a baseline-only screen missing from this capture is "missing-from-gallery" and fails the run', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    // A capture that never even mentions 'b' (e.g. it was retired from
    // SCREENS since the baseline was cut).
    writeCapture(dir, [{ name: 'a', ok: true }], null);
    const result = runDiff(
      { gallery: dir, baseline: baselinePath, screens: null },
      { log: () => {} },
    );
    const row = result.rows.find((r) => r.name === 'b');
    expect(row?.status).toBe('missing-from-gallery');
    expect(result.exitCode).toBe(1);
  });

  it('an all-volatile scope is a vacuous-OK refusal (exit 1) — the row itself still reads skipped-volatile, not changed/capture-failed', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeFileSync(
      baselinePath,
      JSON.stringify({
        schemaVersion: 2,
        screens: [{ name: 'v', volatile: true, reason: 'flaky rendering' }],
      }),
    );
    writeCapture(dir, [{ name: 'v', ok: true }], null);
    const result = runDiff(
      { gallery: dir, baseline: baselinePath, screens: null },
      { log: () => {} },
    );
    // The row's own status is unaffected: it is still named loudly as
    // 'skipped-volatile', never folded into 'changed'/'capture-failed'.
    expect(result.rows).toEqual([
      {
        name: 'v',
        status: 'skipped-volatile',
        detail: 'flaky rendering',
      },
    ]);
    expect(result.comparisons).toBe(0);
    // But zero actual comparisons happened anywhere in scope, so the RUN
    // as a whole refuses rather than reporting a vacuous OK (station#4464
    // review finding: this used to exit 0).
    expect(result.exitCode).toBe(1);
    expect(result.failing).toEqual([]);
  });

  it('a vacuous (zero-comparison) diff is refused even with no failing rows: all-new scope', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    // An empty baseline — e.g. a mishandled merge conflict, or a REPLACE
    // written from an empty capture — makes every screen read as 'new'.
    writeFileSync(
      baselinePath,
      JSON.stringify({ schemaVersion: 2, screens: [] }),
    );
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    const result = runDiff(
      { gallery: dir, baseline: baselinePath, screens: null },
      { log: () => {} },
    );
    expect(result.rows.every((r) => r.status === 'new')).toBe(true);
    expect(result.comparisons).toBe(0);
    expect(result.exitCode).toBe(1);
  });

  it('a genuinely empty scope (nothing to compare anywhere) stays OK — there is nothing to have silently skipped', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeFileSync(
      baselinePath,
      JSON.stringify({ schemaVersion: 2, screens: [] }),
    );
    writeCapture(dir, [], null);
    const result = runDiff(
      { gallery: dir, baseline: baselinePath, screens: null },
      { log: () => {} },
    );
    expect(result.rows).toEqual([]);
    expect(result.comparisons).toBe(0);
    expect(result.exitCode).toBe(0);
  });

  it('a mix of at least one real comparison alongside new/volatile rows still reports OK', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(dir, [{ name: 'a', ok: true }], null);
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    // 'a' has a real baseline entry (a real comparison); 'c' is new.
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'c', ok: true },
      ],
      null,
    );
    const result = runDiff(
      { gallery: dir, baseline: baselinePath, screens: null },
      { log: () => {} },
    );
    expect(result.comparisons).toBe(1);
    expect(result.exitCode).toBe(0);
  });

  it('--screens validity is CAPTURE membership, not a union with the baseline', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    // Baseline knows about 'a' and 'z'; capture only ever produced 'a'.
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'z', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    writeCapture(dir, [{ name: 'a', ok: true }], null);

    // 'z' is a real, valid baseline name — but it is NOT in this run's
    // capture, so requesting it must fail loudly (exit path), not silently
    // resolve to a "missing-from-gallery" exit-0 row (the bug the arbiter
    // caught in the original union-based check).
    expect(() =>
      runDiff(
        { gallery: dir, baseline: baselinePath, screens: ['z'] },
        { log: () => {} },
      ),
    ).toThrow(/unknown screen/i);
  });

  it('--screens scopes the comparison to exactly the requested names', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    const result = runDiff(
      { gallery: dir, baseline: baselinePath, screens: ['a'] },
      { log: () => {} },
    );
    expect(result.rows.map((r) => r.name)).toEqual(['a']);
  });

  it('refuses an UNSCOPED diff over a partial gallery', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeCapture(
      dir,
      [
        { name: 'a', ok: true },
        { name: 'b', ok: true },
      ],
      null,
    );
    runBaseline(
      { gallery: dir, baseline: baselinePath, allowPartial: false },
      { log: () => {} },
    );
    // A targeted rerun of only 'a' — selection is non-null.
    writeCapture(dir, [{ name: 'a', ok: true }], ['a']);
    expect(() =>
      runDiff(
        { gallery: dir, baseline: baselinePath, screens: null },
        { log: () => {} },
      ),
    ).toThrow(/partial gallery/i);
    // A SCOPED diff over that same partial gallery remains legitimate.
    const scoped = runDiff(
      { gallery: dir, baseline: baselinePath, screens: ['a'] },
      { log: () => {} },
    );
    expect(scoped.exitCode).toBe(0);
  });

  it('a corrupt (non-hex, wrong-length) baseline sha256 throws rather than ever comparing as a match', () => {
    dir = mkdtempSync(join(tmpdir(), 'screenshot-diff-'));
    const baselinePath = join(dir, 'baseline.json');
    writeFileSync(
      baselinePath,
      JSON.stringify({
        schemaVersion: 2,
        screens: [{ name: 'a', width: 120, height: 80, sha256: 'not-hex' }],
      }),
    );
    writeCapture(dir, [{ name: 'a', ok: true }], null);
    expect(() =>
      runDiff(
        { gallery: dir, baseline: baselinePath, screens: null },
        { log: () => {} },
      ),
    ).toThrow(/corrupt or missing sha256/);
  });
});

describe('screenshot-diff.mjs as a real child process (exit codes)', () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function seed() {
    // realpathSync: macOS symlinks /tmp -> /private/tmp, and the
    // pathToFileURL(resolve(argv[1])) guard compares against
    // import.meta.url, which the module loader resolves through symlinks —
    // an un-realpath'd /tmp path would make the spaced-path test below
    // exercise that mismatch instead of the space-encoding fix it targets.
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'screenshot-diff-cli-')));
    const galleryDir = join(dir, 'gallery');
    mkdirSync(galleryDir, { recursive: true });
    writeFileSync(join(galleryDir, 'a.png'), solidPng(60, 40, [10, 20, 30]));
    writeFileSync(join(galleryDir, 'b.png'), solidPng(60, 40, [200, 10, 10]));
    writeFileSync(
      join(galleryDir, 'capture.json'),
      JSON.stringify({
        schemaVersion: 1,
        runId: null,
        capturedAt: '2026-01-01T00:00:00.000Z',
        selection: null,
        screens: [
          { file: 'a.png', ok: true, name: 'a', error: null },
          { file: 'b.png', ok: true, name: 'b', error: null },
        ],
      }),
    );
    const baselinePath = join(dir, 'tests', 'screenshots.baseline.json');
    return { galleryDir, baselinePath };
  }

  it('baseline mode exits 0 and writes the manifest', () => {
    const { galleryDir, baselinePath } = seed();
    const result = runScript(
      ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
      dir,
    );
    expect(result.status).toBe(0);
    const manifest = JSON.parse(readFileSync(baselinePath, 'utf8'));
    expect(manifest.screens).toHaveLength(2);
  });

  it.each([{ flags: [] }, { flags: ['--report-only'] }])(
    'a clean diff stays quiet with $flags',
    ({ flags }) => {
      const { galleryDir, baselinePath } = seed();
      runScript(
        ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
        dir,
      );
      const result = runScript(
        [
          'diff',
          `--gallery=${galleryDir}`,
          `--baseline=${baselinePath}`,
          ...flags,
        ],
        dir,
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/OK: 2\/2 compared/);
      expect(result.stdout).not.toContain('REVIEW:');
    },
  );

  it.each([
    { mode: 'strict', flags: [], status: 1, verdict: /FAILED \(1\): a/ },
    {
      mode: 'advisory',
      flags: ['--report-only'],
      status: 0,
      verdict: /REVIEW: 1 changed/,
    },
  ])(
    '$mode pixel changes retain diff evidence and an honest summary',
    ({ flags, status, verdict }) => {
      const { galleryDir, baselinePath } = seed();
      runScript(
        ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
        dir,
      );
      const original = readFileSync(baselinePath, 'utf8');
      writeFileSync(join(galleryDir, 'a.png'), solidPng(60, 40, [1, 1, 1]));
      const summary = join(dir, 'summary.md');
      const result = runScript(
        [
          'diff',
          `--gallery=${galleryDir}`,
          `--baseline=${baselinePath}`,
          `--summary=${summary}`,
          ...flags,
        ],
        dir,
      );
      expect(result.status).toBe(status);
      expect(result.stdout).toMatch(verdict);
      expect(result.stdout).not.toContain('OK:');
      expect(readFileSync(summary, 'utf8')).toMatch(verdict);
      expect(existsSync(join(galleryDir, 'diffs/a.diff.png'))).toBe(true);
      expect(readFileSync(baselinePath, 'utf8')).toBe(original);
    },
  );

  it.each([
    'failed',
    'missing',
    'missing-png',
    'corrupt-png',
    'empty-baseline',
    'partial',
    'dimensions',
    'new-missing-png',
  ])('advisory mode handles %s without swallowing broken evidence', (fault) => {
    const { galleryDir, baselinePath } = seed();
    runScript(
      ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
      dir,
    );
    const capturePath = join(galleryDir, 'capture.json');
    const capture = JSON.parse(readFileSync(capturePath, 'utf8'));
    if (fault === 'failed') capture.screens[1].ok = false;
    if (fault === 'missing') capture.screens.pop();
    if (fault === 'partial') capture.selection = ['a', 'b'];
    if (fault === 'new-missing-png')
      capture.screens.push({ name: 'new', file: 'new.png', ok: true });
    if (fault === 'missing-png') rmSync(join(galleryDir, 'a.png'));
    if (fault === 'corrupt-png')
      writeFileSync(join(galleryDir, 'a.png'), 'invalid');
    if (fault === 'empty-baseline')
      writeFileSync(baselinePath, JSON.stringify({ screens: [] }));
    if (fault === 'dimensions')
      writeFileSync(join(galleryDir, 'a.png'), solidPng(61, 40, [1, 1, 1]));
    writeFileSync(capturePath, JSON.stringify(capture));
    const result = runScript(
      [
        'diff',
        `--gallery=${galleryDir}`,
        `--baseline=${baselinePath}`,
        '--report-only',
      ],
      dir,
    );
    expect(result.status).toBe(fault === 'dimensions' ? 0 : 1);
    expect(result.stdout).not.toContain('OK:');
    if (fault === 'dimensions')
      expect(result.stdout).toContain('dimensions 60x40 -> 61x40');
    if (fault === 'failed') expect(result.stdout).toContain('capture-failed');
    if (fault === 'missing')
      expect(result.stdout).toContain('missing-from-gallery');
    if (fault.endsWith('missing-png'))
      expect(result.stderr).toContain('ENOENT');
    if (fault === 'empty-baseline') expect(result.stdout).toContain('REFUSED');
    if (fault === 'partial') expect(result.stderr).toContain('partial gallery');
  });

  it('an --screens name absent from this capture exits 1 (not a silent exit-0 pass)', () => {
    const { galleryDir, baselinePath } = seed();
    runScript(
      ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
      dir,
    );
    const result = runScript(
      [
        'diff',
        `--gallery=${galleryDir}`,
        `--baseline=${baselinePath}`,
        '--screens=nonexistent',
      ],
      dir,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/unknown screen/i);
  });

  it('an !ok screen exits 1 as a capture failure, never informational', () => {
    const { galleryDir, baselinePath } = seed();
    runScript(
      ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
      dir,
    );
    writeFileSync(
      join(galleryDir, 'capture.json'),
      JSON.stringify({
        schemaVersion: 1,
        runId: null,
        capturedAt: '2026-01-01T00:00:00.000Z',
        selection: null,
        screens: [
          { file: 'a.png', ok: true, name: 'a', error: null },
          { file: 'b.png', ok: false, name: 'b', error: 'browser crashed' },
        ],
      }),
    );
    const result = runScript(
      ['diff', `--gallery=${galleryDir}`, `--baseline=${baselinePath}`],
      dir,
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/capture-failed/);
    expect(result.stdout).toMatch(/FAILED \(1\): b/);
  });

  it('an unscoped diff over a partial gallery exits 1 with a clear refusal', () => {
    const { galleryDir, baselinePath } = seed();
    runScript(
      ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
      dir,
    );
    writeFileSync(
      join(galleryDir, 'capture.json'),
      JSON.stringify({
        schemaVersion: 1,
        runId: null,
        capturedAt: '2026-01-01T00:00:00.000Z',
        selection: ['a'],
        screens: [{ file: 'a.png', ok: true, name: 'a', error: null }],
      }),
    );
    const result = runScript(
      ['diff', `--gallery=${galleryDir}`, `--baseline=${baselinePath}`],
      dir,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/partial gallery/i);
  });

  it.each([
    ['report-only', 'other', ['--screens=a', '--report-only'], 0],
    ['an empty baseline', null, ['--screens=a', '--report-only'], 1],
    ['a strict diff', 'other', ['--screens=a'], 1],
  ])(
    'selected screens without a reference picture: %s',
    (_name, baselineScreen, flags, status) => {
      const { galleryDir, baselinePath } = seed();
      mkdirSync(join(baselinePath, '..'), { recursive: true });
      writeFileSync(
        baselinePath,
        JSON.stringify({
          schemaVersion: 2,
          screens: baselineScreen
            ? [
                {
                  name: baselineScreen,
                  sha256: 'a'.repeat(64),
                  width: 60,
                  height: 40,
                },
              ]
            : [],
        }),
      );
      const result = runScript(
        [
          'diff',
          `--gallery=${galleryDir}`,
          `--baseline=${baselinePath}`,
          ...flags,
        ],
        dir,
      );
      expect(result.status, result.stdout + result.stderr).toBe(status);
      expect(result.stdout).toMatch(
        status === 0 ? /NOTHING TO COMPARE: .*: a$/m : /REFUSED/,
      );
      expect(result.stdout).not.toContain('OK:');
    },
  );

  it('a diff against an empty baseline is a vacuous-OK refusal, exit 1, not "OK: 0/0"', () => {
    const { galleryDir, baselinePath } = seed();
    mkdirSync(join(baselinePath, '..'), { recursive: true });
    writeFileSync(
      baselinePath,
      JSON.stringify({ schemaVersion: 2, screens: [] }),
    );
    const result = runScript(
      ['diff', `--gallery=${galleryDir}`, `--baseline=${baselinePath}`],
      dir,
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/REFUSED/);
    expect(result.stdout).not.toMatch(/OK: 0\/0/);
  });

  it('a near-empty REPLACE is refused without --force-replace and allowed with it', () => {
    const { galleryDir, baselinePath } = seed();
    // Extend the seeded 2-screen gallery to 4, so dropping to 1 is a real
    // more-than-half drop (not the exactly-half boundary).
    writeFileSync(join(galleryDir, 'c.png'), solidPng(60, 40, [10, 200, 10]));
    writeFileSync(join(galleryDir, 'd.png'), solidPng(60, 40, [10, 10, 200]));
    writeFileSync(
      join(galleryDir, 'capture.json'),
      JSON.stringify({
        schemaVersion: 1,
        runId: null,
        capturedAt: '2026-01-01T00:00:00.000Z',
        selection: null,
        screens: [
          { file: 'a.png', ok: true, name: 'a', error: null },
          { file: 'b.png', ok: true, name: 'b', error: null },
          { file: 'c.png', ok: true, name: 'c', error: null },
          { file: 'd.png', ok: true, name: 'd', error: null },
        ],
      }),
    );
    runScript(
      ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
      dir,
    );
    // A near-empty REPLACE capture — the realistic shape of a
    // baseline-conflict resolution that collapsed the manifest array.
    writeFileSync(
      join(galleryDir, 'capture.json'),
      JSON.stringify({
        schemaVersion: 1,
        runId: null,
        capturedAt: '2026-01-01T00:00:00.000Z',
        selection: null,
        screens: [{ file: 'a.png', ok: true, name: 'a', error: null }],
      }),
    );
    const refused = runScript(
      ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
      dir,
    );
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/more than half/);
    const untouched = JSON.parse(readFileSync(baselinePath, 'utf8'));
    expect(untouched.screens).toHaveLength(4);

    const forced = runScript(
      [
        'baseline',
        `--gallery=${galleryDir}`,
        `--out=${baselinePath}`,
        '--force-replace',
      ],
      dir,
    );
    expect(forced.status).toBe(0);
    const after = JSON.parse(readFileSync(baselinePath, 'utf8'));
    expect(after.screens).toHaveLength(1);
  });

  it('executes correctly from a path containing a space (pathToFileURL direct-run guard)', () => {
    const { galleryDir, baselinePath } = seed();
    runScript(
      ['baseline', `--gallery=${galleryDir}`, `--out=${baselinePath}`],
      dir,
    );
    const spacedDir = join(dir, 'a directory with spaces');
    mkdirSync(spacedDir, { recursive: true });
    const spacedScript = join(spacedDir, 'screenshot-diff.mjs');
    copyFileSync(SCRIPT_PATH, spacedScript);
    // Its entry guard (#2682) lives beside it, as in the real checkout.
    mkdirSync(join(spacedDir, 'lib'));
    copyFileSync(
      resolve(import.meta.dirname, '../lib/module-entry.mjs'),
      join(spacedDir, 'lib', 'module-entry.mjs'),
    );
    chmodSync(spacedScript, 0o755);
    // Node's ESM resolver walks up from the script looking for
    // `node_modules` to resolve its bare `pngjs` import — symlink the repo's
    // real one in so this copy resolves it from an isolated temp root.
    symlinkSync(
      resolve(import.meta.dirname, '../../node_modules'),
      join(spacedDir, 'node_modules'),
    );
    const stdout = execFileSync(
      'node',
      [
        spacedScript,
        'diff',
        `--gallery=${galleryDir}`,
        `--baseline=${baselinePath}`,
      ],
      { cwd: dir, encoding: 'utf8', windowsHide: true },
    );
    expect(stdout).toMatch(/OK: 2\/2 compared/);
  });
});
