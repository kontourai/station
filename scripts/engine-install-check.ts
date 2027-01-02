/**
 * Do Station's install commands still work? Vendors change their installers
 * without telling anyone, so this runs every Monday on machines that are
 * thrown away afterwards (`.github/workflows/engine-installers.yml`).
 *
 * It runs each engine's own recipe exactly as Station holds it, in a terminal
 * with the environment Station gives an installer. Then it asks through
 * Station's own code whether the program is found and answers. An engine that
 * failed gets one second try in a new home; failing twice fails the check. It
 * never starts a sign-in and never answers an installer.
 *
 * NEVER run this on a computer somebody uses: it runs vendors' installers.
 * It refuses to start unless GitHub's hosted runner says it is one.
 *
 * The output is public. Everything an installer or engine printed is reduced to
 * one short line without links, codes or paths.
 */
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invokedDirectly } from './lib/module-entry.mjs';

/** Hermes took more than eight minutes on Windows. */
const INSTALL_LIMIT_MS = 20 * 60_000;
/** Quiet for this long after something that reads like a question: it waits. */
const QUESTION_QUIET_MS = 45_000;
const windows = process.platform === 'win32';

interface Subject {
  id: string;
  program: string;
  command: string;
  /** The saved connections to ask for their sign-ins. */
  connections: { id: string; command: string; args: string[] }[];
}

/** What one try at an engine showed. */
export interface EngineTry {
  id: string;
  seconds?: number;
  /** Station's reading of what an installer printed or waits for. */
  installer?: string;
  lastLines?: string[];
  found?: boolean;
  version?: string;
  /** What came back instead of a version, shortened. */
  answered?: string;
  /**
   * Per added engine: its error, or null when it listed its sign-ins. Not
   * undefined: this result passes through JSON, which would drop it.
   */
  connections?: Record<string, string | null>;
  checkFailed?: string;
}

/**
 * Why Station could not use the engine after installing it, or undefined. An
 * installer's own bad ending is not enough: Devin's ends in a question and
 * Vibe's with an error, and both engines work. An added engine has to start and
 * list its sign-ins, which Station needs of it; Pi's does that and knows no
 * `--version`. For the others the version is the only question asked.
 */
export function whyNot(result: EngineTry): string | undefined {
  const installer = result.installer
    ? ` The installer: ${result.installer}.`
    : '';
  if (result.checkFailed) return `The check stopped: ${result.checkFailed}.`;
  if (!result.found) return `Not found after installing.${installer}`;
  const connections = Object.entries(result.connections ?? {});
  if (!result.version && connections.length === 0)
    return `Does not answer with a version, but with: ${result.answered ?? 'nothing'}.${installer}`;
  const silent = connections.filter(([, error]) => error);
  if (silent.length > 0)
    return silent
      .map(([id, error]) => `${id} does not start: ${error}`)
      .join(' ');
  return undefined;
}

const cell = (text: string) => text.replaceAll('|', '/').replaceAll('\n', ' ');

/**
 * One failing line per engine for the run and for the ticket Main: Health
 * writes from it: which engine, on which system, at which step.
 */
export function annotations(
  results: readonly EngineTry[],
  platform: string = process.platform,
): string[] {
  const system = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
  const escaped = (text: string) =>
    text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  return results.flatMap((result) => {
    const reason = whyNot(result);
    return reason
      ? [
          `::error::${escaped(`${result.id} on ${system[platform as keyof typeof system] ?? platform}: ${reason}`)}`,
        ]
      : [];
  });
}

/** The run's summary: one row per engine, failures first, guides last. */
export function summaryTable(
  results: readonly EngineTry[],
  guideOnly: readonly string[] = [],
): string {
  const rows = results
    .map((result) => ({ result, reason: whyNot(result) }))
    .sort(
      (a, b) =>
        Number(!a.reason) - Number(!b.reason) ||
        a.result.id.localeCompare(b.result.id),
    )
    .map(
      ({ result, reason }) =>
        `| ${result.id} | ${reason ? `**No.** ${cell(reason)}` : 'yes'} | ${cell(result.version ?? (result.found ? 'does not say' : ''))} | ${result.seconds ?? ''} |`,
    );
  return [
    '| Engine | Works | Version | Seconds |',
    '| --- | --- | --- | --- |',
    ...rows,
    ...guideOnly.map((id) => `| ${id} | no install command here |  |  |`),
  ].join('\n');
}

/** One short public line: no colours, links, codes, or paths under the home. */
export function publicLine(text: string, home = homedir()): string {
  return publicLines(text, 1, home)[0] ?? '';
}

function publicLines(text: string, count: number, home = homedir()): string[] {
  const esc = String.fromCharCode(27);
  const bell = String.fromCharCode(7);
  const lines = text
    .replaceAll(
      new RegExp(`${esc}\\][^${bell}${esc}]*(?:${bell}|${esc}\\\\)`, 'g'),
      '',
    )
    .replaceAll(new RegExp(`${esc}\\[[0-9;?]*[ -/]*[@-~]`, 'g'), '')
    .replaceAll(home, '~')
    .split(/[\r\n]+/)
    .map((line) => line.replaceAll(/\s+/g, ' ').trim())
    .filter(Boolean);
  return lines.slice(-count).map((line) =>
    line
      .replaceAll(/\b[a-z]+:\/\/\S+/gi, '<link>')
      .replaceAll(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/g, '<code>')
      .replaceAll(/[A-Za-z0-9_+/=-]{40,}/g, '<long>')
      .slice(0, 160),
  );
}

/** What to install here, and the engines without an install command here. */
async function subjects(): Promise<{
  engines: Subject[];
  guideOnly: string[];
}> {
  const { NATIVE_ENGINE_INSTALLS } = await import(
    '../src-server/providers/llm/native-engine-installs.js'
  );
  const { BUILTIN_ACP_ENGINES } = await import(
    '../src-server/providers/llm/builtin-acp-engines.js'
  );
  const { installRecipeForPlatform } = await import(
    '@kontourai/station-contracts/acp'
  );
  const found = new Map<string, Subject>();
  const guideOnly: string[] = [];
  for (const native of NATIVE_ENGINE_INSTALLS) {
    const command = installRecipeForPlatform(
      native.install,
      process.platform,
    )?.command;
    if (!command) {
      guideOnly.push(native.id);
      continue;
    }
    found.set(native.id, {
      id: native.id,
      program: native.id,
      command,
      connections: [],
    });
  }
  for (const engine of BUILTIN_ACP_ENGINES) {
    const command = installRecipeForPlatform(
      engine.install,
      process.platform,
    )?.command;
    if (!command) {
      guideOnly.push(engine.id);
      continue;
    }
    const connection = {
      id: engine.id,
      command: engine.command,
      args: engine.args ?? [],
    };
    // Two engines can share one program (both kiro-cli ones): one install.
    const same = [...found.values()].find((item) => item.command === command);
    if (same) same.connections.push(connection);
    else
      found.set(engine.id, {
        id: engine.id,
        program: engine.command,
        command,
        connections: [connection],
      });
  }
  return { engines: [...found.values()], guideOnly };
}

/** Runs one installer the way Station does, and watches it like Station cannot. */
async function runInstaller(subject: Subject) {
  const pty = await import('node-pty');
  const { resolveAugmentedPath, findCliBinaryAsync } = await import(
    '../src-server/providers/auth/cli-auth.js'
  );
  const { readNpmPrefix } = await import(
    '../src-server/providers/auth/npm-prefix.js'
  );
  const { buildInstallerEnvironment } = await import(
    '../src-server/services/engines/installer-environment.js'
  );
  const { installerShell, runnableCommand } = await import(
    '../src-server/services/engines/installer-shell.js'
  );
  const { classifyInstallFailure, endsWithQuestion } = await import(
    '../src-server/services/engines/install-failure.js'
  );
  const env = buildInstallerEnvironment({
    platform: process.platform,
    source: process.env,
    path: await resolveAugmentedPath(),
    configDirectory: join(homedir(), '.station-check', 'engine-install'),
    prefix: readNpmPrefix({
      env: process.env,
      platform: process.platform,
      home: homedir(),
      nodeExecutable: (await findCliBinaryAsync('npm')) ?? process.execPath,
    }),
  });
  const file = installerShell();
  const command = await runnableCommand(subject.command);
  if (!file || !command) throw new Error('no shell or App Installer');
  const args = windows ? ['-NoProfile', '-Command', command] : ['-c', command];
  const startedAt = Date.now();
  let output = '';
  let lastOutputAt = startedAt;
  const terminal = pty.spawn(file, args, {
    cols: 100,
    rows: 30,
    cwd: homedir(),
    env,
  });
  const ended = await new Promise<{
    exitCode: number | null;
    question?: string;
  }>((resolve) => {
    const finish = (value: { exitCode: number | null; question?: string }) => {
      clearInterval(timer);
      resolve(value);
    };
    terminal.onData((data) => {
      output = (output + data).slice(-256 * 1024);
      lastOutputAt = Date.now();
    });
    terminal.onExit(({ exitCode }) => finish({ exitCode }));
    const timer = setInterval(() => {
      const quiet = Date.now() - lastOutputAt;
      const line = publicLine(output);
      if (quiet > QUESTION_QUIET_MS && endsWithQuestion(output)) {
        terminal.kill();
        finish({ exitCode: null, question: line });
      } else if (Date.now() - startedAt > INSTALL_LIMIT_MS) {
        terminal.kill();
        finish({ exitCode: null });
      }
    }, 1_000);
  });
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  if (ended.question)
    return { seconds, installer: `waits for an answer to “${ended.question}”` };
  const failure = classifyInstallFailure({ exitCode: ended.exitCode, output });
  const endedWell = ended.exitCode === 0;
  return {
    seconds,
    endedWell,
    installer:
      endedWell && failure.kind === 'stopped'
        ? 'ended without an error'
        : [failure.kind, failure.tool].filter(Boolean).join(' '),
    lastLines: publicLines(output, 4),
  };
}

async function afterInstall(subject: Subject): Promise<Partial<EngineTry>> {
  const { findCliBinaryAsync, recaptureLoginShellPath, runCliCommand } =
    await import('../src-server/providers/auth/cli-auth.js');
  await recaptureLoginShellPath(undefined, { fresh: true });
  const binary = await findCliBinaryAsync(subject.program);
  if (!binary) return { found: false };
  const answer = await runCliCommand(
    binary,
    ['--version'],
    undefined,
    undefined,
    { timeoutMs: 60_000, killSignal: 'SIGKILL' },
  );
  const version = publicLines(
    answer?.stdout.trim() || answer?.stderr.trim() || '',
    100,
  )[0];
  return {
    found: true,
    ...(version ? { version } : { answered: withoutVersion(answer) }),
    ...(subject.connections.length > 0
      ? { connections: await startEngines(subject) }
      : {}),
  };
}

/** What came back when an engine printed nothing it could be asked by. */
export function withoutVersion(
  answer: { code: number | null; timedOut?: true } | null,
): string {
  if (!answer) return 'it could not be started';
  if (answer.timedOut) return 'no end within a minute';
  return `no text, exit code ${answer.code}`;
}

/** Starts each added engine as Station does to list its sign-ins, and stops. */
async function startEngines(subject: Subject) {
  const { EngineSignInService } = await import(
    '../src-server/services/acp/engine-sign-in.js'
  );
  const refuse = async () => {
    throw new Error('this check starts no sign-in');
  };
  const service = new EngineSignInService({
    terminal: { open: refuse, close: async () => undefined },
  });
  const connections: Record<string, string | null> = {};
  for (const connection of subject.connections) {
    const config = { ...connection, name: connection.id, enabled: true };
    await service.refreshMethods(config);
    const { error } = service.methodsView(config);
    connections[connection.id] = error ? publicLine(error) : null;
  }
  service.dispose();
  return connections;
}

const RESULT = 'STATION-CHECK ';

async function checkSubject(subject: Subject): Promise<EngineTry> {
  const { endedWell, ...install } = await runInstaller(subject);
  const after: Partial<EngineTry> = await afterInstall(subject).catch(
    (error: unknown) => ({
      checkFailed: publicLine(
        error instanceof Error ? error.message : 'unknown',
      ),
    }),
  );
  return tryOf(subject.id, { ...install, ...after }, endedWell);
}

/**
 * `curl … | bash` ends well even when curl got nothing, so a good ending counts
 * only together with the program. Then what the installer printed says nothing.
 */
export function tryOf(
  id: string,
  { installer, lastLines, ...rest }: Omit<EngineTry, 'id'>,
  endedWell = false,
): EngineTry {
  return endedWell && rest.found
    ? { id, ...rest }
    : { id, ...rest, installer, lastLines };
}

async function one(id: string) {
  const subject = (await subjects()).engines.find((item) => item.id === id);
  if (!subject) throw new Error(`unknown engine ${id}`);
  console.log(`${RESULT}${JSON.stringify(await checkSubject(subject))}`);
  process.exit(0);
}

/** A home of its own per engine, so one installer never helps the next. */
function freshHome(): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), 'engine-home-'));
  if (windows) {
    const roaming = join(home, 'AppData', 'Roaming');
    const local = join(home, 'AppData', 'Local');
    const temp = join(local, 'Temp');
    for (const dir of [roaming, temp]) mkdirSync(dir, { recursive: true });
    return {
      USERPROFILE: home,
      APPDATA: roaming,
      LOCALAPPDATA: local,
      TEMP: temp,
      TMP: temp,
    };
  }
  for (const name of ['.bashrc', '.profile'])
    if (existsSync(join('/etc/skel', name)))
      copyFileSync(join('/etc/skel', name), join(home, name));
  // As on a normal computer: npm's folder is in the home, the person's npm
  // knows it, and their shell and Station have it on the search path.
  const npm = join(home, '.npm-global');
  mkdirSync(join(npm, 'bin'), { recursive: true });
  writeFileSync(join(home, '.npmrc'), `prefix=${npm}\n`);
  const line = `\nexport PATH="${join(npm, 'bin')}:$PATH"\n`;
  for (const name of ['.bashrc', '.profile'])
    appendFileSync(join(home, name), line);
  return {
    HOME: home,
    SHELL: '/bin/bash',
    PATH: `${join(npm, 'bin')}:${process.env.PATH ?? ''}`,
  };
}

/**
 * What GitHub's runner tells its jobs, above all the files through which a
 * program could change later steps. No vendor's program gets to see it.
 */
export function withoutRunner(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !/^(?:GITHUB|ACTIONS|RUNNER)_/i.test(name),
    ),
  );
}

/** This machine's own npm settings would win over those of the new home. */
function withoutNpmSettings(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !/^npm_config_(?:prefix|userconfig|globalconfig)$/i.test(name),
    ),
  );
}

/** Checks one engine in a process and a home of its own. */
function inFreshHome(id: string): Promise<EngineTry> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(import.meta.url), '--one', id],
      {
        env: { ...withoutNpmSettings(), ...freshHome() },
        // Never pass on what an engine printed by itself: only the result line.
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: INSTALL_LIMIT_MS + 5 * 60_000,
        killSignal: 'SIGKILL',
        windowsHide: true,
      },
    );
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      output += data;
    });
    // `exit`, not `close`: a program left behind may keep the pipe open.
    child.on('exit', (code) =>
      setTimeout(() => {
        const line = output.split('\n').find((text) => text.startsWith(RESULT));
        resolve(
          line
            ? JSON.parse(line.slice(RESULT.length))
            : { id, checkFailed: `no result (exit ${code})` },
        );
      }, 500),
    );
  });
}

/** Every engine once, four at a time. */
async function round(engines: readonly Subject[]): Promise<EngineTry[]> {
  const queue = [...engines];
  const results: EngineTry[] = [];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const result = await inFreshHome(next.id);
      results.push(result);
      console.log(JSON.stringify(result, null, 1));
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  return results;
}

async function all() {
  const { engines, guideOnly } = await subjects();
  const first = await round(engines);
  const failed = new Set(first.filter(whyNot).map((result) => result.id));
  // A vendor's site may be down for a moment: that must not count.
  const second = await round(engines.filter(({ id }) => failed.has(id)));
  const results = [...first.filter(({ id }) => !failed.has(id)), ...second];
  const table = `## Engine installs on ${process.platform}\n\n${summaryTable(results, guideOnly)}\n`;
  console.log(table);
  for (const line of annotations(results)) console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, table);
  return results.length > 0 && !results.some(whyNot);
}

if (invokedDirectly(import.meta.url)) {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
  )
    throw new Error(
      'This runs vendors’ installers. It only starts on a GitHub-hosted runner.',
    );
  const args = process.argv.slice(2);
  if (args[0] === '--one') {
    // From here on only vendors' programs are started. Names go one by one:
    // Windows reads them in any case only from the real environment.
    const kept = withoutRunner(process.env);
    for (const name of Object.keys(process.env))
      if (!(name in kept)) delete process.env[name];
    await one(args[1] ?? '');
  }
  // Programs an installer left behind must not keep the check open.
  else process.exit((await all()) ? 0 : 1);
}
