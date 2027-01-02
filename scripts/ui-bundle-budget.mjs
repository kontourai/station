/**
 * Reports the entry JS payload and enforces the CSS ceiling for build:ui.
 * The cold Home request and byte gate is owned by station#6061.
 *
 * The entry measurement sums index.html scripts, stylesheets and
 * modulepreloads. Station's boot script immediately loads the named
 * station-eager-entry chunk, so its static JS/CSS closure is included too.
 */
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { invokedDirectly } from './lib/module-entry.mjs';
import { assertWorkspacePackageProvenance } from './workspace-dependency-provenance.mjs';

export function evaluateBundleBudget(measured, budget) {
  const failures = [];
  if (measured.entryCssGzipBytes > budget.entryCssGzipBytes) {
    failures.push(
      `entry CSS gzip ${measured.entryCssGzipBytes} exceeds ${budget.entryCssGzipBytes} bytes`,
    );
  }
  return { ok: failures.length === 0, failures };
}

export function assertBundleDependencyProvenance(
  repoRoot = fileURLToPath(new URL('..', import.meta.url)),
) {
  const nodeModulesPath = join(repoRoot, 'node_modules');
  let nodeModulesStat;
  try {
    nodeModulesStat = lstatSync(nodeModulesPath);
  } catch (error) {
    throw new Error(
      `Cannot measure the UI bundle without this worktree's own node_modules (${nodeModulesPath}). Run npm ci in this worktree.`,
      { cause: error },
    );
  }
  if (!nodeModulesStat.isDirectory() || nodeModulesStat.isSymbolicLink()) {
    throw new Error(
      `Refusing to measure the UI bundle: node_modules must be a real directory owned by this worktree, not a symlink (${nodeModulesPath}).`,
    );
  }

  let provenance;
  try {
    provenance = assertWorkspacePackageProvenance({ repositoryRoot: repoRoot });
  } catch (error) {
    throw new Error(
      `Refusing to measure the UI bundle because workspace dependency provenance is invalid. Run npm ci in this worktree. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const contracts = provenance.packages.find(
    ({ name }) => name === '@kontourai/station-contracts',
  );
  if (!contracts)
    throw new Error(
      'Refusing to measure the UI bundle: workspace dependency provenance did not include @kontourai/station-contracts.',
    );
  return { contractsPath: contracts.resolvedRoot };
}

/** Every `<tagName ...>` open tag in `html`, in document order. */
function findTags(html, tagName) {
  return html.match(new RegExp(`<${tagName}\\b[^>]*>`, 'g')) ?? [];
}

/**
 * Reads a root-relative asset path (e.g. `/assets/index-abc123.js`) out of a
 * single already-matched tag's `attr="..."` attribute, stripping any query
 * string. Throws rather than returning `undefined` for any shape this gate
 * cannot interpret (missing attribute, non-root-relative path, an external
 * URL) — per station#1218 AC2, an asset graph the gate can't parse must fail
 * the gate, never silently drop out of the sum.
 */
function requireAssetPath(tag, attr) {
  const raw = tag.match(new RegExp(`${attr}="([^"]*)"`))?.[1];
  if (!raw) {
    throw new Error(
      `Built index.html has a <${tag.replace(/^<(\S+).*$/s, '$1')}> tag missing its ${attr} attribute (${tag}). Cannot measure the initial payload.`,
    );
  }
  const match = raw.match(/^\/([^?]+)/);
  if (!match) {
    throw new Error(
      `Built index.html references "${raw}" via ${attr}, which is not a root-relative path this gate knows how to measure (${tag}).`,
    );
  }
  return match[1];
}

const VITE_CONTENT_HASH =
  /-[A-Za-z0-9_-]{8}(?=\.(?:css|js|jpe?g|map|png|svg|wasm|webp|woff2?)(?:["'`),;\s]|$))/g;

/**
 * Vite names lazy assets with content hashes and writes those names into the
 * eager chunks. The hash value is entropy, not product payload: Vite can
 * derive a different value for the same source tree in a different absolute
 * checkout, and those random-looking characters gzip by a few different
 * bytes. Preserve every reference and its byte length while canonicalizing
 * only that eight-character entropy before measuring the ratchet.
 */
export function normalizeViteContentHashEntropy(source, knownHashes) {
  const admitted = new Set(knownHashes);
  return source.replace(VITE_CONTENT_HASH, (match) =>
    admitted.has(match.slice(1)) ? '-00000000' : match,
  );
}

export function collectBuiltContentHashes(outputDir) {
  const hashes = [];
  const pending = [outputDir];
  while (pending.length > 0) {
    const directory = pending.pop();
    if (!directory) continue;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        pending.push(join(directory, entry.name));
        continue;
      }
      const hash = entry.name.match(VITE_CONTENT_HASH)?.[0].slice(1);
      if (hash) hashes.push(hash);
    }
  }
  return hashes;
}

function sumGzipBytes(outputDir, files, { contentHashes } = {}) {
  return files.reduce((sum, file) => {
    const bytes = readFileSync(join(outputDir, file));
    const measured = contentHashes
      ? Buffer.from(
          normalizeViteContentHashEntropy(
            bytes.toString('utf8'),
            contentHashes,
          ),
        )
      : bytes;
    return sum + gzipSync(measured).byteLength;
  }, 0);
}

export function measureEntryBundle(outputDir) {
  const html = readFileSync(join(outputDir, 'index.html'), 'utf8');

  const scriptTags = findTags(html, 'script').filter((tag) =>
    /\bsrc="/.test(tag),
  );
  const linkTags = findTags(html, 'link');
  const stylesheetTags = linkTags.filter((tag) =>
    /\brel="stylesheet"/.test(tag),
  );
  const modulepreloadTags = linkTags.filter(
    (tag) =>
      /\brel="modulepreload"/.test(tag) ||
      (/\brel="preload"/.test(tag) && /\bas="script"/.test(tag)),
  );

  if (scriptTags.length === 0 || stylesheetTags.length === 0) {
    throw new Error(
      'Built index.html must reference at least one entry script and one stylesheet.',
    );
  }

  const scripts = scriptTags.map((tag) => requireAssetPath(tag, 'src'));
  const stylesheets = stylesheetTags.map((tag) =>
    requireAssetPath(tag, 'href'),
  );
  const modulepreloads = modulepreloadTags.map((tag) =>
    requireAssetPath(tag, 'href'),
  );

  // Dedupe: the same chunk can appear as both a <script src> and a
  // modulepreload link. Count its bytes once, not once per reference.
  const eagerJs = [...scripts, ...modulepreloads];
  const eagerCss = [...stylesheets];
  const appEntry = findTags(html, 'meta').find((tag) =>
    /\bname="station-eager-entry"/.test(tag),
  );
  const manifestPath = join(outputDir, '.vite/manifest.json');
  const manifest = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, 'utf8'))
    : null;
  if (
    !appEntry &&
    manifest &&
    Object.values(manifest).some(
      (chunk) => chunk.name === 'main' && chunk.isDynamicEntry === true,
    )
  )
    throw new Error(
      'Station boot output is missing station-eager-entry metadata.',
    );
  if (appEntry) {
    const entry = appEntry.match(/\bcontent="([^"]+)"/)?.[1];
    if (!entry)
      throw new Error('Station eager entry is missing its chunk name.');
    if (!manifest)
      throw new Error('Station eager entry is missing its Vite manifest.');
    const visited = new Set();
    const visit = (key) => {
      if (visited.has(key)) return;
      visited.add(key);
      const chunk = manifest[key];
      if (!chunk || typeof chunk.file !== 'string')
        throw new Error(
          `Station eager entry references missing manifest chunk ${key}.`,
        );
      eagerJs.push(chunk.file);
      for (const file of chunk.css ?? []) eagerCss.push(file);
      for (const dependency of chunk.imports ?? []) visit(dependency);
    };
    const candidates = Object.entries(manifest).filter(
      ([, chunk]) => chunk.name === entry && chunk.isDynamicEntry === true,
    );
    if (candidates.length !== 1)
      throw new Error(
        `Station eager entry needs one dynamic chunk named ${entry}; found ${candidates.length}.`,
      );
    visit(candidates[0][0]);
  }
  const entryJsFiles = Array.from(new Set(eagerJs));
  const entryCssFiles = Array.from(new Set(eagerCss));

  // Gzip each file individually and sum, matching what a browser actually
  // receives (independent gzip streams, one per HTTP response) rather than
  // concatenating sources and gzipping once, which would report an
  // unrealistically good number by letting the compressor share a
  // dictionary across files no browser ever receives as a single stream.
  const contentHashes = collectBuiltContentHashes(outputDir);
  const entryJsRawGzipBytes = sumGzipBytes(outputDir, entryJsFiles);
  const entryCssRawGzipBytes = sumGzipBytes(outputDir, entryCssFiles);
  const entryJsGzipBytes = sumGzipBytes(outputDir, entryJsFiles, {
    contentHashes,
  });
  const entryCssGzipBytes = sumGzipBytes(outputDir, entryCssFiles, {
    contentHashes,
  });

  return {
    entryJsFiles,
    entryJsGzipBytes,
    entryJsRawGzipBytes,
    entryCssFiles,
    entryCssGzipBytes,
    entryCssRawGzipBytes,
    assetCount: entryJsFiles.length + entryCssFiles.length,
  };
}

export function shouldMeasureUiBundle(env = process.env) {
  return env.VITE_STATION_INTERACTIVE_WORKSPACE_PERFORMANCE !== '1';
}

/**
 * The CSS ceiling is enforced in the canonical verification environment. A foreign
 * build environment (the container image build: git-less, /app paths)
 * legitimately drifts a few gzip bytes, and the ceiling cannot arbitrate two
 * measuring environments — observe mode measures and reports there without
 * failing, leaving enforcement to the canonical lane.
 */
export function uiBundleBudgetObserveOnly(env = process.env) {
  return env.STATION_UI_BUNDLE_BUDGET === 'observe';
}

if (invokedDirectly(import.meta.url)) {
  if (!shouldMeasureUiBundle()) {
    console.log(
      'Reference diagnostic UI build: entry bundle measurement is not applicable.',
    );
  } else {
    const provenance = assertBundleDependencyProvenance();
    const outputDir = process.env.STATION_BUILD_UI_DIR || 'dist-ui';
    const budget = JSON.parse(
      readFileSync(new URL('./ui-bundle-budget.json', import.meta.url), 'utf8'),
    );
    const measured = measureEntryBundle(outputDir);
    const result = evaluateBundleBudget(measured, budget);
    console.log(
      `Initial UI bundle (${measured.assetCount} assets summed: ${measured.entryJsFiles.length} JS, ${measured.entryCssFiles.length} CSS): ` +
        `JS ${measured.entryJsGzipBytes} gzip bytes (reporting reference ${budget.entryJsGzipBytes}); CSS ${measured.entryCssGzipBytes}/${budget.entryCssGzipBytes} gzip bytes.`,
    );
    console.log(
      `Raw delivered gzip bytes before path-sensitive Vite hash normalization: JS ${measured.entryJsRawGzipBytes}; CSS ${measured.entryCssRawGzipBytes}.`,
    );
    console.log(`Bundle dependency provenance: ${provenance.contractsPath}`);
    if (!result.ok && uiBundleBudgetObserveOnly()) {
      console.log(
        `OBSERVE: over-ceiling in a foreign build environment (${result.failures.join('; ')}); ` +
          'the CSS ceiling is enforced only in the canonical verification environment.',
      );
    } else if (!result.ok) {
      console.error(result.failures.join('\n'));
      console.error(
        'Compare CSS with the merge base using the UI entry bundle delta report. ' +
          'Reuse existing styles or defer CSS for lazy surfaces before raising the ceiling.',
      );
      process.exitCode = 1;
    }
  }
}
