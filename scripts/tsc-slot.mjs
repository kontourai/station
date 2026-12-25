#!/usr/bin/env node
/**
 * `tsc`, holding a host-wide typecheck slot.
 *
 * Usage: `node scripts/tsc-slot.mjs [--compiler=<name>] <tsc arguments>` — the
 * arguments are tsc's own, unchanged. The compiler is `DEFAULT_COMPILERS`
 * unless `--compiler=` or `STATION_TYPECHECK_COMPILER` names one of
 * `COMPILERS`. Every `typecheck:*` package script runs its compiler
 * through this runner, so the slot cap in `scripts/lib/typecheck-host-slots.mjs`
 * holds for the aggregate, the pre-push hook, `ci:fast` and ad-hoc runs alike.
 *
 * On POSIX, execve replaces this process with the native compiler; the next
 * waiter reclaims its record after exit. On Windows, an owned Job binds the
 * compiler's lifetime to this slot holder and waits for settlement before
 * releasing the slot. Neither path leaves an orphan outside the cap.
 *
 * Every run checks from scratch. This runner used to add `--incremental` with
 * a build info file per project, and a warm run then passed although a cold
 * one reported an error in a file that had not changed itself. TypeScript 7.0.2
 * and tsc-ts 0.0.10 both did it, on the same two commits. A check that can hide
 * an error is worth less than the seconds it saves. A caller that passes tsc's
 * own `--incremental` still gets it.
 */
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve, toNamespacedPath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSyncBounded } from './lib/bounded-capture.mjs';
import {
  acquireHeavyCheckSlot,
  HEAVY_CHECK_HELD_ENV,
  withHeavyCheckHeld,
} from './lib/heavy-check-slots.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { execAsSlotHolder } from './lib/slot-holder-exec.mjs';
import {
  acquireTypecheckSlot,
  resolveSlotCount,
  SLOT_HELD_ENV,
} from './lib/typecheck-host-slots.mjs';

const COMPILER_ENV = 'STATION_TYPECHECK_COMPILER';

/**
 * - `tsc`: TypeScript 7, the reference compiler.
 * - `tsc-ts`: an experimental TypeScript 7 port with the same flags and faster
 *   cold checks. Diagnostics are expected to match; `tsc` is authoritative.
 * - `bun`: Bun's cold, non-incremental checker (see `bunCompiler`).
 */
export const COMPILERS = Object.freeze(['tsc', 'tsc-ts', 'bun']);

/**
 * The compiler used when neither `--compiler=<name>` nor
 * `STATION_TYPECHECK_COMPILER` selects one. Change a value here to move the
 * default. Hosted CI (`CI` set) keeps TypeScript 7, which owns the merge gate.
 * An unavailable default falls back to `tsc` silently; an explicit selection
 * that cannot run fails instead.
 */
export const DEFAULT_COMPILERS = Object.freeze({ local: 'tsc-ts', ci: 'tsc' });

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Modes that compile nothing (help, version, init, showConfig) or never
 * exit (watch). They run without a slot: a watcher holding one would pin it
 * for as long as the terminal stays open.
 */
const SLOTLESS_FLAGS = new Set([
  '--watch',
  '-w',
  '--init',
  '--help',
  '-h',
  '--all',
  '--version',
  '-v',
  '--showConfig',
]);

/** @param {string[]} args */
export function needsSlot(args) {
  return !args.some((arg) => SLOTLESS_FLAGS.has(flagName(arg)));
}

function flagName(arg) {
  return arg.split('=')[0];
}

/** The tsconfig tsc will read for these arguments, relative to `cwd`. */
export function projectConfigPath(args, cwd) {
  let project = 'tsconfig.json';
  for (let index = 0; index < args.length; index += 1) {
    const name = flagName(args[index]);
    if (name === '-p' || name === '--project') {
      project = args[index].includes('=')
        ? args[index].slice(args[index].indexOf('=') + 1)
        : (args[index + 1] ?? project);
    }
  }
  const absolute = resolve(cwd, project);
  try {
    if (statSync(absolute).isDirectory())
      return join(absolute, 'tsconfig.json');
  } catch {
    // tsc reports a missing project itself.
  }
  return absolute;
}

function describeProject(args, cwd) {
  const config = projectConfigPath(args, cwd);
  const rel = relative(REPO_ROOT, config);
  return rel && !rel.startsWith('..') ? rel.replaceAll('\\', '/') : config;
}

function nativeCompiler() {
  const require = createRequire(join(REPO_ROOT, 'package.json'));
  const compilerRequire = createRequire(
    require.resolve('typescript/package.json'),
  );
  const platformPackage = compilerRequire.resolve(
    `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
  );
  return toNamespacedPath(
    join(
      dirname(platformPackage),
      'lib',
      process.platform === 'win32' ? 'tsc.exe' : 'tsc',
    ),
  );
}

/**
 * The compiler this invocation selects and the arguments left for it.
 * `--compiler=<name>` (or the older `--bun`) beats `STATION_TYPECHECK_COMPILER`,
 * which beats `DEFAULT_COMPILERS`.
 *
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ compiler: string, explicit: boolean, args: string[] }}
 */
export function selectCompiler(argv, env = process.env) {
  let selected = null;
  const args = [];
  for (const arg of argv) {
    if (arg === '--bun') selected = 'bun';
    else if (arg.startsWith('--compiler='))
      selected = arg.slice('--compiler='.length);
    else args.push(arg);
  }
  selected ??= env[COMPILER_ENV] || null;
  if (selected === null) {
    const ci = Boolean(env.CI) && env.CI !== 'false' && env.CI !== '0';
    return {
      compiler: ci ? DEFAULT_COMPILERS.ci : DEFAULT_COMPILERS.local,
      explicit: false,
      args,
    };
  }
  if (!COMPILERS.includes(selected))
    throw new Error(
      `Unknown typecheck compiler "${selected}"; expected one of: ${COMPILERS.join(', ')}.`,
    );
  return { compiler: selected, explicit: true, args };
}

/** The native tsc-ts executable, located by tsc-ts's own platform table. */
async function tscTsCompiler() {
  const require = createRequire(join(REPO_ROOT, 'package.json'));
  const manifest = require.resolve('tsc-ts/package.json');
  const { executableName, hostPlatform, packageName } = await import(
    pathToFileURL(join(dirname(manifest), 'bin', 'platforms.js')).href
  );
  const platform = hostPlatform();
  if (!platform)
    throw new Error(
      `tsc-ts has no build for ${process.platform}-${process.arch}.`,
    );
  const platformPackage = createRequire(manifest).resolve(
    `${packageName(platform)}/package.json`,
  );
  const compiler = toNamespacedPath(
    join(dirname(platformPackage), 'lib', executableName()),
  );
  // Missing or not executable (an install that dropped the mode bit) counts
  // as unavailable here, before a slot is taken, rather than failing execve.
  try {
    accessSync(compiler, constants.X_OK);
  } catch {
    throw new Error(`Compiler not found or not executable: ${compiler}`);
  }
  return compiler;
}

/**
 * What runs for these arguments. A default that cannot run here (not
 * installed, no build for this platform, or arguments Bun does not accept)
 * becomes TypeScript 7 without a message: the coverage gate reads compiler
 * stderr as diagnostics.
 */
async function planCompiler(argv, cwd) {
  const selection = selectCompiler(argv);
  const { args } = selection;
  try {
    if (selection.compiler === 'bun')
      return { args, plan: bunCompiler(args, cwd) };
    if (selection.compiler === 'tsc-ts')
      return {
        args,
        plan: { compiler: await tscTsCompiler(), args },
      };
  } catch (error) {
    if (selection.explicit) throw error;
  }
  return { args, plan: { compiler: nativeCompiler(), args } };
}

function bunCompiler(argv, cwd) {
  const args = argv.filter((arg) => arg !== '--noEmit');
  if (
    !argv.includes('--noEmit') ||
    args.length !== 2 ||
    !['-p', '--project'].includes(args[0]) ||
    args[1].startsWith('-')
  )
    throw new Error(
      'Bun diagnostics require --noEmit and an explicit -p project.',
    );
  for (let directory = cwd; ; directory = dirname(directory)) {
    const manifest = join(directory, 'package.json');
    if (
      existsSync(manifest) &&
      JSON.parse(readFileSync(manifest, 'utf8')).scripts?.check
    )
      throw new Error(
        'Bun diagnostics cannot run where a package check script shadows the checker.',
      );
    if (dirname(directory) === directory) break;
  }
  const result = spawnSyncBounded(
    process.env.STATION_BUN_EXECUTABLE || 'bun',
    [
      '-p',
      'JSON.stringify({version:Bun.version,typescript:process.versions.typescript,executable:process.execPath})',
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Bun runtime probe failed: ${result.stderr}`);
  const runtime = JSON.parse(result.stdout);
  if (runtime.version !== '1.4.3' || runtime.typescript !== '7.0.2')
    throw new Error('Bun diagnostics require Bun 1.4.3 with TypeScript 7.0.2.');
  const threads = Math.max(
    1,
    Math.min(4, Math.floor(availableParallelism() / resolveSlotCount())),
  );
  return {
    compiler: runtime.executable,
    args: [
      'check',
      '--threads',
      String(threads),
      '--all',
      '--noEmit',
      '-p',
      resolve(cwd, args[1]),
    ],
  };
}

async function main(argv = process.argv.slice(2)) {
  const cwd = process.cwd();
  const selected = await planCompiler(argv, cwd);
  argv = selected.args;
  const { plan } = selected;
  if (!existsSync(plan.compiler))
    throw new Error(`Compiler not found: ${plan.compiler}`);

  if (needsSlot(argv)) {
    const label = describeProject(argv, cwd);
    let heavy;
    let slot;
    try {
      // A compile is a heavy check too: it takes a host heavy-check slot
      // first (admitted under its ancestor's when one runs it, such as the
      // `typecheck` aggregate), then a typecheck slot. Same order everywhere.
      heavy = await acquireHeavyCheckSlot({
        label: `typecheck ${label}`,
        announceBypass: false,
      });
      if (heavy.index >= 0) {
        process.once('exit', heavy.release);
        process.env[HEAVY_CHECK_HELD_ENV] = withHeavyCheckHeld(
          process.env,
          heavy,
        )[HEAVY_CHECK_HELD_ENV];
      }
      slot = await acquireTypecheckSlot({ label });
    } catch (error) {
      process.stderr.write(`${error?.message ?? error}\n`);
      process.exitCode = 1;
      return;
    }
    process.once('exit', slot.release);
    process.env[SLOT_HELD_ENV] = `${slot.dir}#${slot.index}`;
  }
  // Keep the slot holder's PID: killing it must also kill the compiler.
  await execAsSlotHolder({
    file: plan.compiler,
    args: plan.args,
    cwd,
    label: 'typecheck',
  });
}

if (invokedDirectly(import.meta.url)) {
  await main();
}
