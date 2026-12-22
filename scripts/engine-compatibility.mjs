import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { smokeEngine } from './lib/engine-smoke.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const readPackage = (path) =>
  JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
const stable = /^\d+\.\d+\.\d+$/;

async function latest(name) {
  const response = await fetch(`https://registry.npmjs.org/${name}/latest`, {
    signal: AbortSignal.timeout(15000),
  });
  assert.ok(response.ok, 'release lookup failed');
  const { version } = await response.json();
  assert.match(version, stable);
  return version;
}

// Use the platform packages directly. Never install an engine into the checkout
// or run registry lifecycle scripts. Claude's control follows Station's SDK lock.
function install(directory, engine, version) {
  assert.match(version, stable);
  const platform = `${process.platform}-${process.arch}`;
  // Keep registry data out of every component of the executable path.
  const packageName =
    engine === 'claude'
      ? `@anthropic-ai/claude-agent-sdk-${platform}`
      : '@openai/codex';
  const release = engine === 'claude' ? version : `${version}-${platform}`;
  const manifest = {
    private: true,
    packageManager: readPackage('.').packageManager,
  };
  const work = mkdtempSync(join(directory, 'install-'));
  writeFileSync(join(work, 'package.json'), JSON.stringify(manifest));
  execFileSyncBounded(
    'pnpm',
    ['add', '--ignore-scripts', '--save-exact', `${packageName}@${release}`],
    {
      cwd: work,
      timeout: 150000,
      windowsHide: true,
      stdio: 'pipe',
    },
  );
  const root = join(work, 'node_modules', packageName);
  assert.equal(readPackage(root).version, release);
  if (engine === 'claude') return join(root, 'claude');
  const triple =
    (process.arch === 'arm64' ? 'aarch64' : 'x86_64') +
    (process.platform === 'darwin' ? '-apple-darwin' : '-unknown-linux-musl');
  return join(root, 'vendor', triple, 'bin', 'codex');
}

export async function compareEngine(engine, pin, resolveLatest, probe) {
  const rows = [];
  for (const channel of ['pin', 'latest']) {
    let version;
    try {
      version = channel === 'pin' ? pin : await resolveLatest();
      assert.match(version, stable);
      if (channel === 'latest' && version === pin) {
        rows.push({ engine, channel, version, status: 'same version' });
        continue;
      }
      await probe(version);
      rows.push({ engine, channel, version, status: 'passed' });
    } catch (error) {
      // A child error can contain prompts or environment data. Publish only a
      // known stage and version, never a stack, HTTP body or transcript.
      const stage =
        /^(claude|codex) failed at (tool|denial|resume|cancel)$/.test(
          error?.message,
        )
          ? error.message
          : 'setup failed';
      rows.push({
        engine,
        channel,
        version: stable.test(version) ? version : null,
        status: stage,
      });
    }
  }
  return rows;
}

if (invokedDirectly(import.meta.url)) {
  const output = resolve(process.argv[2] ?? 'engine-compatibility.json');
  const dir = mkdtempSync(join(tmpdir(), 'station-versions-'));
  const rows = [];
  try {
    for (const [engine, name, pin] of [
      [
        'claude',
        '@anthropic-ai/claude-agent-sdk',
        readPackage('node_modules/@anthropic-ai/claude-agent-sdk').version,
      ],
      ['codex', '@openai/codex', '0.177.3'],
    ]) {
      rows.push(
        ...(await compareEngine(
          engine,
          pin,
          () => latest(name),
          async (version) => {
            const binary = install(dir, engine, version);
            await smokeEngine(engine, binary);
          },
        )),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const report = { source: process.env.GITHUB_SHA, rows };
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  const summary = [
    '## Engine compatibility',
    '',
    'Engine | Release | Version | Result',
    '--- | --- | --- | ---',
    ...rows.map((r) =>
      [r.engine, r.channel, r.version ?? 'unknown', r.status].join(' | '),
    ),
    '',
  ].join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  if (rows.some((r) => !['passed', 'same version'].includes(r.status)))
    process.exitCode = 1;
}
