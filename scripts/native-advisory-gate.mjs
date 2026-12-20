import { createHash } from 'node:crypto';
import {
  globSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const database = 'https://github.com/RustSec/advisory-db.git';
const version = '0.23.0';
const archives = {
  'linux-x64': [
    'x86_64-unknown-linux-musl',
    '4f01c74ed84b2dffd0b1d37012a62cdf2a92c96e25bdf8eec7fcc0d4d3eb7811',
  ],
  'darwin-arm64': [
    'aarch64-apple-darwin',
    '84101204e5b8013c9a8d7251766aebdef3e7fa1a3ef040cde44d65b48b8c4056',
  ],
};
const locks = [
  'src-desktop/Cargo.lock',
  'patches/android-native-keyring-store/Cargo.lock',
];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sha = /^[0-9a-f]{40}$/;
class EvidenceError extends Error {}
function requireEvidence(ok, message) {
  if (!ok) throw new EvidenceError(message);
}

function command(cwd, name, args) {
  return execFileSyncBounded(name, args, {
    cwd,
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function git(root, ...args) {
  return command(root, 'git', ['--no-replace-objects', ...args])
    .toString()
    .trim();
}
function verifyRevision(root, expected) {
  requireEvidence(
    sha.test(expected) && git(root, 'rev-parse', 'HEAD') === expected,
    'Checkout identity mismatch',
  );
}

function installScanner(dir) {
  const [target, checksum] = archives[`${process.platform}-${process.arch}`];
  const name = `cargo-audit-${target}-v${version}`;
  const url = `https://github.com/RustSec/rustsec/releases/download/cargo-audit/v${version}/${name}.tgz`;
  command(dir, 'curl', [
    '-q',
    '-fsSL',
    '--proto',
    '=https',
    '--max-time',
    '50',
    '-o',
    'audit.tgz',
    url,
  ]);
  requireEvidence(
    sha256(readFileSync(join(dir, 'audit.tgz'))) === checksum,
    'Scanner checksum mismatch',
  );
  command(dir, 'tar', ['-xzf', 'audit.tgz', `${name}/cargo-audit`]);
  return join(dir, name, 'cargo-audit');
}

// cargo-audit parses TOML. Independently account for every generated v4 package
// so a skipped registry or a newly introduced source cannot look like zero yanks.
function inventory(bytes) {
  const [header, ...blocks] = bytes.toString().trimEnd().split('\n\n');
  requireEvidence(
    header.endsWith('\nversion = 4') && blocks.length,
    'Expected Cargo lock v4',
  );
  const packages = new Map();
  for (const block of blocks) {
    const [section, nameLine, versionLine, ...fields] = block.split('\n');
    const [source, checksumLine] = fields;
    const name = /^name = "([\w-]+)"$/.exec(nameLine)?.[1];
    const release = /^version = "([\w.+-]+)"$/.exec(versionLine)?.[1];
    const checksum = /^checksum = "([a-f0-9]{64})"$/.exec(checksumLine)?.[1];
    requireEvidence(
      section === '[[package]]' && name && release,
      'Malformed Cargo package',
    );
    const key = `${name}@${release}`;
    requireEvidence(!packages.has(key), 'Duplicate Cargo package');
    if (
      source ===
      'source = "registry+https://github.com/rust-lang/crates.io-index"'
    ) {
      requireEvidence(checksum, 'Missing registry checksum');
      packages.set(key, checksum);
    } else {
      requireEvidence(
        /^(station|android-native-keyring-store|tauri-plugin-station-[\w-]+)$/.test(
          name,
        ) &&
          (!fields.length ||
            (source === 'dependencies = [' &&
              fields.at(-1) === ']' &&
              fields
                .slice(1, -1)
                .every((line) => /^ "[\w-]+(?: [\w.+-]+)?",$/.test(line)))),
        'Unverified Cargo source',
      );
      packages.set(key, null);
    }
  }
  return packages;
}

// In JSON mode cargo-audit can silently skip index initialization. Inspect the
// sparse records written into this run's empty Cargo home, including versions
// shared by multiple targets. A cache format change must fail closed.
function verifyRegistry(home, packages) {
  const pending = new Map([...packages].filter(([, checksum]) => checksum));
  const checked = pending.size;
  const yanked = [];
  requireEvidence(checked > 0, 'Empty registry inventory');
  for (const file of globSync('registry/index/index.crates.io-*/.cache/**/*', {
    cwd: home,
    withFileTypes: true,
  })) {
    if (!file.isFile()) continue;
    const records = readFileSync(
      join(file.parentPath, file.name),
      'utf8',
    ).split('\0');
    for (const line of records) {
      if (!line.startsWith('{')) continue;
      const record = JSON.parse(line);
      const key = `${record.name}@${record.vers}`;
      if (!packages.get(key)) continue;
      requireEvidence(
        record.cksum === pending.get(key) && typeof record.yanked === 'boolean',
        'Invalid registry evidence',
      );
      pending.delete(key);
      if (record.yanked) yanked.push(key);
    }
  }
  requireEvidence(!pending.size, 'Incomplete crates.io index');
  return { checked, yanked: yanked.sort() };
}

function readReport(run, packages, revision, updatedAt) {
  requireEvidence(
    !run.error && !run.stderr && [0, 1].includes(run.status),
    'Scanner or registry error',
  );
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    throw new EvidenceError('Malformed RustSec report');
  }
  const {
    database: db,
    lockfile,
    settings,
    vulnerabilities,
    warnings,
  } = report;
  verifyDatabase(db, revision, updatedAt);
  verifyCoverage(settings, lockfile, packages);
  requireEvidence(
    Array.isArray(vulnerabilities.list) &&
      vulnerabilities.count === vulnerabilities.list.length &&
      vulnerabilities.found === Boolean(vulnerabilities.count) &&
      warnings &&
      typeof warnings === 'object' &&
      !Array.isArray(warnings),
    'Malformed RustSec report',
  );
  return { vulnerabilities, warnings };
}

function verifyDatabase(db, revision, updatedAt) {
  const timestamp = Date.parse(updatedAt);
  const age = Date.now() - timestamp;
  requireEvidence(
    db['last-commit'] === revision &&
      Date.parse(db['last-updated']) === timestamp &&
      age >= 0 &&
      age <= 7 * 86400000 &&
      Number.isSafeInteger(db['advisory-count']) &&
      db['advisory-count'] > 0,
    'Stale or unverified RustSec database',
  );
}

function verifyCoverage(settings, lockfile, packages) {
  requireEvidence(
    lockfile['dependency-count'] === packages.size &&
      settings.severity === null &&
      [settings.ignore, settings.target_arch, settings.target_os].every(
        (values) => Array.isArray(values) && !values.length,
      ) &&
      Array.isArray(settings.informational_warnings) &&
      isDeepStrictEqual(settings.informational_warnings.sort(), [
        'notice',
        'unmaintained',
        'unsound',
      ]),
    'Incomplete RustSec coverage',
  );
}

function evaluate(run, packages, revision, updatedAt, registry) {
  const { vulnerabilities, warnings } = readReport(
    run,
    packages,
    revision,
    updatedAt,
  );
  const findings = [];
  const maintenance = [];
  const yanked = [];
  function record(kind, item) {
    const key = `${item.package.name}@${item.package.version}`;
    requireEvidence(packages.has(key), 'Unexpected scanner package');
    if (kind === 'yanked') yanked.push(key);
    else {
      const id = item.advisory.id;
      requireEvidence(/^RUSTSEC-\d{4}-\d{4,}$/.test(id), 'Invalid advisory ID');
      const group = ['unmaintained', 'notice'].includes(kind)
        ? maintenance
        : findings;
      group.push({ kind, id, package: key });
    }
  }
  for (const item of vulnerabilities.list) record('vulnerability', item);
  for (const [kind, items] of Object.entries(warnings)) {
    requireEvidence(
      ['unmaintained', 'notice', 'unsound', 'yanked'].includes(kind) &&
        Array.isArray(items),
      'Unexpected RustSec warning',
    );
    for (const item of items) {
      requireEvidence(item.kind === kind, 'Inconsistent RustSec warning');
      record(kind, item);
    }
  }
  requireEvidence(
    isDeepStrictEqual(yanked.sort(), registry.yanked),
    'Inconsistent yank evidence',
  );
  const passed = !findings.length && !yanked.length;
  requireEvidence(run.status === (passed ? 0 : 1), 'Inconsistent scanner exit');
  return { passed, registry, findings, maintenance };
}

function scan(scanner, home, bytes) {
  return spawnSyncBounded(
    scanner,
    [
      'audit',
      '--url',
      database,
      '--deny',
      'unsound',
      '--deny',
      'yanked',
      '--file',
      '-',
      '--json',
    ],
    {
      cwd: home,
      input: bytes,
      encoding: 'utf8',
      timeout: 180000,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CARGO_HOME: home,
        RUSTUP_HOME: process.env.RUSTUP_HOME || join(homedir(), '.rustup'),
      },
    },
  );
}

export function auditNative(
  {
    sourceRoot,
    sourceSha,
    policySha,
    policyRoot = resolve(import.meta.dirname, '..'),
  },
  {
    install = installScanner,
    remote = (dir) =>
      git(dir, 'ls-remote', '--exit-code', database, 'HEAD').split('\t')[0],
    run = scan,
  } = {},
) {
  const receipt = {
    schemaVersion: 1,
    registry: 'https://index.crates.io/',
    kind: 'station.native-advisory',
    sourceSha,
    policySha,
    scanner: `cargo-audit ${version}`,
    database,
    startedAt: new Date().toISOString(),
    locks:
      /** @type {Array<{path:string, sha256:string} & Partial<ReturnType<typeof evaluate>>>} */ ([]),
    scanCompleted: false,
    passed: false,
    status: 'NOT_VERIFIED',
  };
  const scratch = mkdtempDisposableSync(join(tmpdir(), 'native-advisory-'));
  try {
    verifyRevision(sourceRoot, sourceSha);
    verifyRevision(policyRoot, policySha);
    git(policyRoot, 'diff', '--exit-code', 'HEAD', '--', '.');
    const inputs = locks.map((path) => {
      requireEvidence(
        git(sourceRoot, 'ls-tree', sourceSha, '--', path).startsWith(
          '100644 blob ',
        ),
        'Missing regular Cargo lock',
      );
      const bytes = command(sourceRoot, 'git', [
        '--no-replace-objects',
        'show',
        `${sourceSha}:${path}`,
      ]);
      const lock = { path, sha256: sha256(bytes) };
      receipt.locks.push(lock);
      return { lock, bytes, packages: inventory(bytes) };
    });
    const scanner = install(scratch.path);
    const revision = remote(scratch.path);
    requireEvidence(sha.test(revision), 'Invalid RustSec HEAD');
    receipt.revision = revision;
    for (const [index, { lock, bytes, packages }] of inputs.entries()) {
      const home = join(scratch.path, `cargo-${index}`);
      mkdirSync(home);
      const result = run(scanner, home, bytes);
      const db = join(home, 'advisory-db');
      verifyRevision(db, revision);
      requireEvidence(
        !git(db, 'status', '--porcelain'),
        'Modified RustSec checkout',
      );
      const updatedAt = git(db, 'log', '-1', '--format=%cI');
      receipt.databaseUpdatedAt = updatedAt;
      const registry = verifyRegistry(home, packages);
      Object.assign(
        lock,
        evaluate(result, packages, revision, updatedAt, registry),
      );
    }
    verifyRevision(sourceRoot, sourceSha);
    verifyRevision(policyRoot, policySha);
    git(policyRoot, 'diff', '--exit-code', 'HEAD', '--', '.');
    receipt.scanCompleted = true;
    receipt.passed = receipt.locks.every((lock) => lock.passed);
    receipt.status = receipt.passed ? 'PASS' : 'FINDINGS';
  } catch (error) {
    receipt.reason =
      error instanceof EvidenceError
        ? error.message
        : 'Native input verification or collection failed';
  } finally {
    scratch.remove();
  }
  return { ...receipt, completedAt: new Date().toISOString() };
}

if (invokedDirectly(import.meta.url)) {
  const [sourceRoot, sourceSha, policySha, output] = process.argv.slice(2);
  const receipt = auditNative({ sourceRoot, sourceSha, policySha });
  writeFileSync(output, `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(`Native advisory decision ${receipt.status}`);
  process.exitCode = receipt.passed ? 0 : receipt.scanCompleted ? 1 : 2;
}
