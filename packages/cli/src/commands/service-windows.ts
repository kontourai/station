import { randomUUID } from 'node:crypto';
import { win32 } from 'node:path';
import { sleepSync } from './platform.js';
import type {
  CommandRunner,
  ServiceFs,
  ServiceInstallResult,
  ServiceLifecycleArgs,
  ServiceRegistration,
} from './service.js';
import {
  renderServiceCommand,
  type ServiceCodeLocation,
  serviceCodeLocationOf,
  serviceExecutionFiles,
} from './service-command.js';
import {
  assertWindowsPathsTrusted,
  encodePowerShellCommand,
  ensureWindowsDirectoriesTrusted,
  hardenWindowsPathsTrusted,
  windowsSystemUtilityPath,
} from './windows-path-trust.js';

interface InstallDependencies extends ServiceCodeLocation {
  fs: ServiceFs;
  lifecycle: ServiceLifecycleArgs;
  run: CommandRunner;
  sleep?: (milliseconds: number) => void;
  hardenWindowsPaths?: typeof hardenWindowsPathsTrusted;
}

const START_POLL_INTERVAL_MS = 100;
const START_POLL_ATTEMPTS = 20;
// Task Scheduler defaults to 7, a background-tier priority. 5 is in its
// interactive band and is appropriate for Station's user-facing service.
const WINDOWS_INTERACTIVE_TASK_PRIORITY = 5;
// `schtasks /Create` without settings XML leaves a task with Task Scheduler's
// defaults (#2970, measured on a Windows runner): no ExecutionTimeLimit
// element, which Get-ScheduledTask reports as PT72H, and DisallowStartIfOnBatteries
// and StopIfGoingOnBatteries both true, so on a laptop the service does not
// start on battery and is stopped when it unplugs. `PT0S` removes the time
// limit and both battery rules are turned off.
//
// The restart settings are the most Task Scheduler offers (its shortest
// interval is one minute and the count is an unsigned byte), but they do NOT
// relaunch a service that exits: a wrapper that exited 3 ran once in 100 s and
// the task went back to Ready. They cover a task the scheduler could not
// start. Relaunching an exited service is not provided by these settings.
const WINDOWS_TASK_EXECUTION_TIME_LIMIT = 'PT0S';
const WINDOWS_TASK_RESTART_COUNT = 255;
const WINDOWS_TASK_RESTART_INTERVAL = 'PT1M';
/** The settings line an install leaves behind and `service status` expects. */
export const WINDOWS_TASK_SETTINGS_EXPECTED = `Priority=${WINDOWS_INTERACTIVE_TASK_PRIORITY}, ExecutionTimeLimit=${WINDOWS_TASK_EXECUTION_TIME_LIMIT}, RestartCount=${WINDOWS_TASK_RESTART_COUNT}, RestartInterval=${WINDOWS_TASK_RESTART_INTERVAL}, DisallowStartIfOnBatteries=False, StopIfGoingOnBatteries=False`;

/**
 * PowerShell that formats a task's persisted settings in the shape of
 * WINDOWS_TASK_SETTINGS_EXPECTED. `settings` is a PowerShell expression for a
 * CIM task-settings object. Both the install read-back and the status probe
 * use it, so the two cannot disagree about what "current" means.
 */
export function windowsTaskSettingsObservation(settings: string): string {
  return `('Priority={0}, ExecutionTimeLimit={1}, RestartCount={2}, RestartInterval={3}, DisallowStartIfOnBatteries={4}, StopIfGoingOnBatteries={5}' -f [int]${settings}.Priority, [string]${settings}.ExecutionTimeLimit, [int]${settings}.RestartCount, [string]${settings}.RestartInterval, [bool]${settings}.DisallowStartIfOnBatteries, [bool]${settings}.StopIfGoingOnBatteries)`;
}

function xml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/** Quote one argument for Windows command-line parsing, not shell interpolation. */
export function quoteWindowsArgument(value: string): string {
  if ([...value].some((character) => character.charCodeAt(0) < 32)) {
    throw new Error('Windows service values cannot contain control characters');
  }
  return `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/(\\*)$/u, '$1$1')}"`;
}

function requireSuccess(
  label: string,
  result: ReturnType<CommandRunner>,
  hint = '',
): void {
  if (result.status !== 0 || result.error) {
    throw new Error(
      `${label} failed: ${result.error?.message ?? result.stderr?.trim() ?? `exit ${result.status}`}${hint}`,
    );
  }
}

/**
 * Windows lets only an administrator change a task one of them registered,
 * and its own answer ("Access is denied", in the user's language) names no
 * way out.
 */
const ADMINISTRATOR_TASK_HINT =
  '\nIf this service was installed from an administrator terminal, run this command from one too.';

function currentWindowsSid(run: CommandRunner): string {
  const result = run(windowsSystemUtilityPath('whoami'), [
    '/user',
    '/fo',
    'csv',
    '/nh',
  ]);
  requireSuccess('whoami', result);
  const match = result.stdout?.trim().match(/^"(?:[^"]|"")*","(S-[0-9-]+)"$/iu);
  if (!match) throw new Error('whoami returned no current Windows SID');
  return match[1];
}

function commandPath(
  lifecycle: ServiceLifecycleArgs,
  instanceId: string,
): string {
  return win32.join(lifecycle.baseDir, 'service', `station-${instanceId}.cmd`);
}

function logPath(lifecycle: ServiceLifecycleArgs, instanceId: string): string {
  return win32.join(lifecycle.baseDir, 'logs', `${instanceId}-service.log`);
}

function manifestCommandTargets(manifest: ServiceCodeLocation) {
  return serviceExecutionFiles(manifest, win32).flatMap((path) => [
    {
      kind: 'directory' as const,
      path: win32.dirname(path),
      policy: 'execution-safe' as const,
    },
    { kind: 'file' as const, path, policy: 'execution-safe' as const },
  ]);
}

/** Recheck control and command paths at the actual Task Scheduler boundary. */
export function assertWindowsServiceExecutionTrusted(
  manifest: ServiceCodeLocation & { unitPath: string },
  lifecycle: ServiceLifecycleArgs,
  run: CommandRunner,
): void {
  assertWindowsPathsTrusted(run, [
    { kind: 'directory', path: lifecycle.baseDir },
    { kind: 'directory', path: win32.join(lifecycle.baseDir, 'service') },
    { kind: 'directory', path: win32.join(lifecycle.baseDir, 'logs') },
    { kind: 'file', path: manifest.unitPath },
    ...manifestCommandTargets(manifest),
  ]);
}

function commandInterpreter(): string {
  return windowsSystemUtilityPath('cmd');
}

/**
 * cmd.exe reads `%NAME%` inside quotes too, and a command line has no way to
 * write a plain `%`. Said before anything is changed or stopped.
 */
function assertNoPercentSign(paths: readonly string[]): void {
  const path = paths.find((candidate) => candidate.includes('%'));
  if (path)
    throw new Error(
      `Windows cannot start a service from a folder with a % in its name: ${path}\nRename that folder, or choose another one for Station, and run this command again. Nothing was changed.`,
    );
}

export function renderWindowsServiceCommand(
  input: ServiceCodeLocation & {
    instanceId: string;
    lifecycle: ServiceLifecycleArgs;
  },
): string {
  const stationRoot = input.lifecycle.stationRoot ?? '';
  if (/["%\r\n]/.test(stationRoot)) {
    throw new Error('STATION_ROOT contains an unsafe Windows command value');
  }
  const command = renderServiceCommand(
    input,
    input.instanceId,
    input.lifecycle,
    win32,
  );
  const log = logPath(input.lifecycle, input.instanceId);
  return [
    '@echo off',
    `set "STATION_ROOT=${stationRoot}"`,
    // The marker launchd and systemd units set too (#2675 correction 10):
    // the server refuses in-app updates under a service manager.
    'set "STATION_SERVICE_MANAGED=1"',
    `cd /d ${quoteWindowsArgument(command.workingDirectory)} || exit /b 1`,
    `${command.argv.map(quoteWindowsArgument).join(' ')} >> ${quoteWindowsArgument(log)} 2>&1`,
    '',
  ].join('\r\n');
}

/**
 * The task as `schtasks /Create /XML` takes it: it starts when this user signs
 * in. `/SC ONLOGON` instead starts it when anybody does, and only an
 * administrator may register that, so `service install` failed with "Access is
 * denied" in an ordinary terminal.
 */
export function renderWindowsTaskXml(wrapperPath: string, sid: string): string {
  const user = xml(sid);
  // Without /s and the second pair of quotes cmd.exe drops the only one when
  // the path has an `&` in it, and ends the command there.
  const invocation = `/d /s /c "${quoteWindowsArgument(wrapperPath)}"`;
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    `<Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${user}</UserId></LogonTrigger></Triggers>`,
    `<Principals><Principal id="Author"><UserId>${user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>`,
    `<Actions Context="Author"><Exec><Command>${xml(commandInterpreter())}</Command><Arguments>${xml(invocation)}</Arguments></Exec></Actions>`,
    '</Task>',
  ].join('\r\n');
}

/**
 * A task's XML for `schtasks /Create /XML`. The byte-order mark and UTF-16 are
 * how Task Scheduler reads a path with letters outside ASCII, and what the
 * XML's first line says.
 */
function writeTaskDefinition(
  fs: Pick<ServiceFs, 'chmodSync' | 'writeFileSync'>,
  path: string,
  definition: string,
): void {
  fs.writeFileSync(
    path,
    Buffer.from(`\ufeff${definition.replace(/^\ufeff/u, '')}`, 'utf16le'),
    { mode: 0o600 },
  );
  fs.chmodSync(path, 0o600);
}

/**
 * The registered task's XML. `schtasks` prints it in the console's code page,
 * which loses letters outside ASCII, and a service in the home of a person
 * with one in their name would not be recognized as Station's own.
 */
function queryTaskXml(
  run: CommandRunner,
  registration: ServiceRegistration & { taskName: string },
): ReturnType<CommandRunner> {
  const queried = run(windowsSystemUtilityPath('schtasks'), [
    '/Query',
    '/TN',
    registration.taskName,
    '/XML',
  ]);
  if (queried.error || queried.status !== 0 || isAscii(registration.unitPath))
    return queried;
  const payload = Buffer.from(
    JSON.stringify({ taskName: registration.taskName }),
    'utf8',
  ).toString('base64');
  const exported = run(windowsSystemUtilityPath('powershell'), [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    encodePowerShellCommand(
      `$ErrorActionPreference = 'Stop'; $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Export-ScheduledTask -TaskName $request.taskName.TrimStart('\\') -TaskPath '\\')))`,
    ),
  ]);
  return exported.error || exported.status !== 0
    ? queried
    : {
        ...queried,
        stdout: Buffer.from(exported.stdout?.trim() ?? '', 'base64').toString(
          'utf8',
        ),
      };
}

function isAscii(value: string): boolean {
  return [...value].every((character) => character.charCodeAt(0) < 128);
}

/** Registers the task from a file only this user can write, then removes it. */
export function registerWindowsTask(
  registration: ServiceRegistration,
  dependencies: {
    fs: Pick<ServiceFs, 'chmodSync' | 'rmSync' | 'writeFileSync'>;
    hardenWindowsPaths?: typeof hardenWindowsPathsTrusted;
    run: CommandRunner;
  },
): void {
  if (!registration.taskName) {
    throw new Error('Windows task registration is missing a task name');
  }
  const { fs, run } = dependencies;
  const definition = win32.join(
    win32.dirname(registration.unitPath),
    `.${registration.taskName.replaceAll('\\', '')}.${process.pid}.${randomUUID()}.xml`,
  );
  try {
    writeTaskDefinition(
      fs,
      definition,
      renderWindowsTaskXml(registration.unitPath, currentWindowsSid(run)),
    );
    (dependencies.hardenWindowsPaths ?? hardenWindowsPathsTrusted)(run, [
      { kind: 'file', path: definition },
    ]);
    requireSuccess(
      'schtasks create',
      run(windowsSystemUtilityPath('schtasks'), [
        '/Create',
        '/TN',
        registration.taskName,
        '/XML',
        definition,
        '/F',
      ]),
      ADMINISTRATOR_TASK_HINT,
    );
  } finally {
    fs.rmSync(definition, { force: true });
  }
}

export function windowsRegistration(
  instanceId: string,
  lifecycle: ServiceLifecycleArgs,
): ServiceRegistration {
  const taskName = `\\KontourStation-${instanceId}`;
  return {
    platform: 'win32',
    taskName,
    unitPath: commandPath(lifecycle, instanceId),
  };
}

function taskIdentityMismatches(
  xmlOutput: string,
  registration: ServiceRegistration,
  sid: string,
): string[] {
  if (!registration.taskName) return ['task name'];
  const expectedCommand = xml(commandInterpreter());
  const expectedWrapper = xml(registration.unitPath);
  const expectedUser = xml(sid);
  const command = xmlOutput.match(/<Command>([\s\S]*?)<\/Command>/iu)?.[1];
  const normalizedCommand =
    command?.startsWith('"') && command.endsWith('"')
      ? command.slice(1, -1)
      : command;
  const argumentsText = xmlOutput.match(
    /<Arguments>([\s\S]*?)<\/Arguments>/iu,
  )?.[1];
  // The trigger names a user too, and in the form it was given; whose rights
  // the task has is what the principal says.
  const user = xmlOutput.match(
    /<Principal\b[^>]*>[\s\S]*?<UserId>([\s\S]*?)<\/UserId>/iu,
  )?.[1];
  const runLevelIsLimited =
    !/<RunLevel>/iu.test(xmlOutput) ||
    xmlOutput.includes('<RunLevel>LeastPrivilege</RunLevel>');
  const mismatches: string[] = [];
  if (normalizedCommand?.toLowerCase() !== expectedCommand.toLowerCase())
    mismatches.push(`command ${JSON.stringify(command ?? 'missing')}`);
  if (
    argumentsText?.toLowerCase().includes(expectedWrapper.toLowerCase()) !==
    true
  )
    mismatches.push('wrapper');
  if (user?.toLowerCase() !== expectedUser.toLowerCase())
    mismatches.push('user');
  if (!runLevelIsLimited) mismatches.push('run level');
  return mismatches;
}

function taskState(
  run: CommandRunner,
  taskName: string,
): {
  active: boolean | null;
  error?: string;
} {
  // schtasks emits both its field names and state values in the user's UI
  // language. Task Scheduler's PowerShell enum is stable instead: Unknown=0,
  // Disabled=1, Queued=2, Ready=3, Running=4. The task name is Base64 JSON in
  // an encoded program, never an ambiguous post--Command argument.
  const payload = Buffer.from(JSON.stringify({ taskName }), 'utf8').toString(
    'base64',
  );
  const program = `$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json; $task = Get-ScheduledTask -TaskName $request.taskName.TrimStart('\\') -TaskPath '\\'; [int]$task.State`;
  const result = run(windowsSystemUtilityPath('powershell'), [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    encodePowerShellCommand(program),
  ]);
  if (result.error || result.status !== 0) {
    return {
      active: null,
      error:
        result.error?.message ??
        result.stderr?.trim() ??
        `exit ${result.status}`,
    };
  }
  const match = result.stdout?.match(/^\s*([0-4])\s*$/u);
  if (!match)
    return { active: null, error: 'Task Scheduler status could not be parsed' };
  return { active: match[1] === '4' };
}

/**
 * `schtasks /Create` has no switch for priority, execution time limit,
 * battery rules or restart-on-failure. The ScheduledTasks module is already required for our
 * locale-independent state query, so update the registered task through that
 * supported API before Station starts it, then read every value back: a
 * setting Task Scheduler accepted but did not persist fails the install.
 */
export function applyWindowsTaskSettings(
  registration: ServiceRegistration,
  run: CommandRunner,
): void {
  if (!registration.taskName) {
    throw new Error('Windows task registration is missing a task name');
  }
  const payload = Buffer.from(
    JSON.stringify({ taskName: registration.taskName }),
    'utf8',
  ).toString('base64');
  const program = [
    "$ErrorActionPreference = 'Stop'",
    `$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json`,
    "$task = Get-ScheduledTask -TaskName $request.taskName.TrimStart('\\') -TaskPath '\\'",
    `$task.Settings.Priority = ${WINDOWS_INTERACTIVE_TASK_PRIORITY}`,
    `$task.Settings.ExecutionTimeLimit = '${WINDOWS_TASK_EXECUTION_TIME_LIMIT}'`,
    `$task.Settings.RestartCount = ${WINDOWS_TASK_RESTART_COUNT}`,
    `$task.Settings.RestartInterval = '${WINDOWS_TASK_RESTART_INTERVAL}'`,
    '$task.Settings.DisallowStartIfOnBatteries = $false',
    '$task.Settings.StopIfGoingOnBatteries = $false',
    'Set-ScheduledTask -InputObject $task | Out-Null',
    "$updated = Get-ScheduledTask -TaskName $request.taskName.TrimStart('\\') -TaskPath '\\'",
    `$observed = ${windowsTaskSettingsObservation('$updated.Settings')}`,
    `if ($observed -ne '${WINDOWS_TASK_SETTINGS_EXPECTED}') { throw "Station Task Scheduler settings did not persist: $observed" }`,
  ].join('; ');
  requireSuccess(
    'Task Scheduler settings update',
    run(windowsSystemUtilityPath('powershell'), [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodePowerShellCommand(program),
    ]),
  );
}

function verifiedTaskXml(
  registration: ServiceRegistration,
  run: CommandRunner,
): string {
  if (!registration.taskName) {
    throw new Error('Windows task registration is missing a task name');
  }
  const queried = queryTaskXml(run, {
    ...registration,
    taskName: registration.taskName,
  });
  requireSuccess('schtasks query', queried);
  const sid = currentWindowsSid(run);
  const mismatches = taskIdentityMismatches(
    queried.stdout ?? '',
    registration,
    sid,
  );
  if (mismatches.length > 0) {
    throw new Error(
      `Station task identity does not match the current user and expected command (${mismatches.join(', ')})`,
    );
  }
  return queried.stdout ?? '';
}

function waitForWindowsRunning(
  registration: ServiceRegistration,
  dependencies: {
    fs: ServiceFs;
    run: CommandRunner;
    sleep?: (milliseconds: number) => void;
  },
): void {
  for (let attempt = 0; attempt < START_POLL_ATTEMPTS; attempt += 1) {
    const status = windowsServiceStatus(registration, dependencies);
    if (typeof status.error === 'string') {
      throw new Error(
        `Cannot confirm Station Task Scheduler start: ${status.error}`,
      );
    }
    if (status.active === true) return;
    if (status.present !== true) {
      throw new Error('Station Task Scheduler task disappeared after start');
    }
    if (attempt < START_POLL_ATTEMPTS - 1) {
      (dependencies.sleep ?? sleepSync)(START_POLL_INTERVAL_MS);
    }
  }
  const payload = Buffer.from(
    JSON.stringify({ taskName: registration.taskName }),
    'utf8',
  ).toString('base64');
  const diagnostic = dependencies.run(windowsSystemUtilityPath('powershell'), [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    encodePowerShellCommand(
      `$ErrorActionPreference = 'Stop'; $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json; $name = $request.taskName.TrimStart('\\'); $task = Get-ScheduledTask -TaskName $name -TaskPath '\\'; $info = Get-ScheduledTaskInfo -TaskName $name -TaskPath '\\'; '{0}|{1}' -f [int]$task.Principal.LogonType, [uint32]$info.LastTaskResult`,
    ),
  ]);
  const details =
    !diagnostic.error && diagnostic.status === 0
      ? diagnostic.stdout?.trim().match(/^(\d+)\|(\d+)$/u)
      : undefined;
  const result = details
    ? ` LastTaskResult=0x${Number(details[2]).toString(16).padStart(8, '0')}.`
    : '';
  const guidance =
    details?.[1] === '3'
      ? ' This task uses an interactive user token: sign into Windows as the task owner before installing or starting the service. An SSH login alone does not create an interactive desktop session.'
      : ' Inspect the task history and Station service log for the startup failure.';
  throw new Error(
    `Station Task Scheduler task did not enter Running state within ${START_POLL_ATTEMPTS * START_POLL_INTERVAL_MS}ms.${result}${guidance}`,
  );
}

function waitForWindowsStopped(
  registration: ServiceRegistration,
  dependencies: {
    fs: ServiceFs;
    run: CommandRunner;
    sleep?: (milliseconds: number) => void;
  },
): void {
  for (let attempt = 0; attempt < START_POLL_ATTEMPTS; attempt += 1) {
    const status = windowsServiceStatus(registration, dependencies);
    if (typeof status.error === 'string') {
      throw new Error(
        `Cannot confirm Station Task Scheduler stop: ${status.error}`,
      );
    }
    if (status.present !== true) {
      throw new Error(
        'Station Task Scheduler task disappeared before replacement',
      );
    }
    if (status.active === false) return;
    if (attempt < START_POLL_ATTEMPTS - 1) {
      (dependencies.sleep ?? sleepSync)(START_POLL_INTERVAL_MS);
    }
  }
  throw new Error(
    `Station Task Scheduler task did not stop within ${START_POLL_ATTEMPTS * START_POLL_INTERVAL_MS}ms before replacement`,
  );
}

function deleteFreshWindowsTask(
  registration: ServiceRegistration,
  dependencies: {
    fs: ServiceFs;
    run: CommandRunner;
    sleep?: (milliseconds: number) => void;
  },
): void {
  if (!registration.taskName) {
    throw new Error('Windows task rollback requires a task name');
  }
  // A successful /Run does not mean the cmd wrapper has exited. Do not delete
  // a fresh registration beneath a live replacement: end it and observe the
  // scheduler state first, so no later task action can run its wrapper.
  stopWindowsTaskForRollback(registration, dependencies);
  const deleted = dependencies.run(windowsSystemUtilityPath('schtasks'), [
    '/Delete',
    '/TN',
    registration.taskName,
    '/F',
  ]);
  const after = dependencies.run(windowsSystemUtilityPath('schtasks'), [
    '/Query',
    '/TN',
    registration.taskName,
    '/XML',
  ]);
  if (after.error || after.status === null || after.status === 0) {
    throw new Error(
      `Cannot verify rollback task removal after ${deleted.error?.message ?? deleted.stderr?.trim() ?? `delete exit ${deleted.status}`}: ${after.error?.message ?? (after.status === 0 ? 'task remains registered' : 'query exited without a status')}`,
    );
  }
}

function stopWindowsTaskForRollback(
  registration: ServiceRegistration,
  dependencies: {
    fs: ServiceFs;
    run: CommandRunner;
    sleep?: (milliseconds: number) => void;
  },
): void {
  const status = windowsServiceStatus(registration, dependencies);
  if (typeof status.error !== 'string') {
    if (status.present !== true) return;
    stopWindowsService(registration, dependencies);
    waitForWindowsStopped(registration, dependencies);
    return;
  }
  // A malformed/localized state probe must not turn into a delete beneath a
  // potentially live task. /End is a best-effort containment action only;
  // without a reliable bounded state proof, fail closed before touching the
  // wrapper or registration.
  requireSuccess(
    'schtasks end',
    dependencies.run(windowsSystemUtilityPath('schtasks'), [
      '/End',
      '/TN',
      registration.taskName as string,
    ]),
  );
  throw new Error(
    `Cannot confirm Station Task Scheduler stop before rollback: ${status.error}`,
  );
}

export function windowsServiceStatus(
  registration: ServiceRegistration,
  dependencies: { fs: ServiceFs; run: CommandRunner },
): Record<string, boolean | string | null> {
  if (!registration.taskName) {
    return {
      active: null,
      enabled: null,
      error: 'Windows task registration is missing a task name',
      present: dependencies.fs.existsSync(registration.unitPath),
      taskName: null,
    };
  }
  const queried = queryTaskXml(dependencies.run, {
    ...registration,
    taskName: registration.taskName,
  });
  if (queried.error || queried.status === null) {
    return {
      active: null,
      enabled: null,
      error: `schtasks query failed: ${queried.error?.message ?? 'exited without a status'}`,
      present: dependencies.fs.existsSync(registration.unitPath),
      taskName: registration.taskName,
    };
  }
  if (queried.status === 1) {
    const payload = Buffer.from(
      JSON.stringify({ taskName: registration.taskName }),
      'utf8',
    ).toString('base64');
    // schtasks also exits 1 for access denied. Only a successful root-task
    // enumeration may establish absence; a failed probe remains unknown.
    const absence = dependencies.run(windowsSystemUtilityPath('powershell'), [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodePowerShellCommand(
        `$ErrorActionPreference = 'Stop'; $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json; $name = $request.taskName.TrimStart('\\'); $tasks = @(Get-ScheduledTask -TaskPath '\\' -ErrorAction Stop); if ($tasks | Where-Object { $_.TaskName -eq $name }) { throw 'Station task exists but its XML could not be read' }`,
      ),
    ]);
    if (absence.error || absence.status !== 0) {
      return {
        active: null,
        enabled: null,
        error:
          'Station Task Scheduler task absence could not be verified; inspect Task Scheduler permissions and task history',
        present: dependencies.fs.existsSync(registration.unitPath),
        taskName: registration.taskName,
      };
    }
    return {
      active: false,
      enabled: false,
      error: null,
      present: false,
      taskName: registration.taskName,
    };
  }
  if (queried.status !== 0) {
    return {
      active: null,
      enabled: null,
      error: `schtasks query failed: exit ${queried.status}`,
      present: dependencies.fs.existsSync(registration.unitPath),
      taskName: registration.taskName,
    };
  }
  let sid: string;
  try {
    sid = currentWindowsSid(dependencies.run);
  } catch (error) {
    return {
      active: null,
      enabled: null,
      error: `Cannot verify Station task owner: ${(error as Error).message}`,
      present: true,
      taskName: registration.taskName,
    };
  }
  const mismatches = taskIdentityMismatches(
    queried.stdout ?? '',
    registration,
    sid,
  );
  if (mismatches.length > 0) {
    return {
      active: null,
      enabled: null,
      error: `Station task identity does not match the current user and expected command (${mismatches.join(', ')})`,
      present: true,
      taskName: registration.taskName,
    };
  }
  const state = taskState(dependencies.run, registration.taskName);
  const enabledMatch = queried.stdout?.match(
    /<Enabled>\s*(true|false)\s*<\/Enabled>/iu,
  );
  return {
    active: state.active,
    // Task Scheduler defaults Enabled to true when the element is omitted.
    // A registered but disabled task is present but cannot be considered a
    // durable service installation.
    enabled: enabledMatch?.[1]?.toLowerCase() !== 'false',
    error: state.error ?? null,
    present: true,
    taskName: registration.taskName,
  };
}

function restoreWindowsReplacement(
  registration: ServiceRegistration,
  prior: { taskXml: string | null; wasActive: boolean; wrapper: string | null },
  dependencies: {
    fs: ServiceFs;
    hardenWindowsPaths?: typeof hardenWindowsPathsTrusted;
    run: CommandRunner;
    sleep?: (milliseconds: number) => void;
  },
): void {
  if (!registration.taskName) {
    throw new Error('Windows task rollback requires a task name');
  }
  if (prior.taskXml === null) {
    deleteFreshWindowsTask(registration, dependencies);
    dependencies.fs.rmSync(registration.unitPath, { force: true });
    return;
  }
  if (prior.wrapper === null) {
    throw new Error('rollback cannot restore a task without its wrapper');
  }
  // /Create /F can replace a registration while the replacement cmd wrapper
  // is still executing. Stop that exact task before restoring the prior
  // wrapper and XML, otherwise a live replacement can observe rewritten files.
  stopWindowsTaskForRollback(registration, dependencies);
  const rollbackXmlPath = win32.join(
    win32.dirname(registration.unitPath),
    `.${registration.taskName.replaceAll('\\', '')}.${process.pid}.${randomUUID()}.rollback.xml`,
  );
  dependencies.fs.writeFileSync(registration.unitPath, prior.wrapper, {
    mode: 0o600,
  });
  dependencies.fs.chmodSync(registration.unitPath, 0o600);
  (dependencies.hardenWindowsPaths ?? hardenWindowsPathsTrusted)(
    dependencies.run,
    [{ kind: 'file', path: registration.unitPath }],
  );
  // A refused replacement left the task as it was. Whoever may not replace it
  // may not put it back either, but may start it again.
  const registered = queryTaskXml(dependencies.run, {
    ...registration,
    taskName: registration.taskName,
  });
  const unchanged =
    registered.status === 0 && registered.stdout === prior.taskXml;
  try {
    if (!unchanged) {
      writeTaskDefinition(dependencies.fs, rollbackXmlPath, prior.taskXml);
      requireSuccess(
        'schtasks restore',
        dependencies.run(windowsSystemUtilityPath('schtasks'), [
          '/Create',
          '/TN',
          registration.taskName,
          '/XML',
          rollbackXmlPath,
          '/F',
        ]),
      );
    }
    let restored = windowsServiceStatus(registration, dependencies);
    if (typeof restored.error === 'string') throw new Error(restored.error);
    if (prior.wasActive) {
      startWindowsService(registration, dependencies);
      restored = windowsServiceStatus(registration, dependencies);
      if (restored.active !== true) {
        throw new Error('restored task did not return to Running state');
      }
    } else if (restored.active === true) {
      stopWindowsService(registration, dependencies);
      waitForWindowsStopped(registration, dependencies);
      restored = windowsServiceStatus(registration, dependencies);
    }
    if (restored.active !== prior.wasActive) {
      throw new Error(
        `restored task state ${String(restored.active)} did not match prior state ${String(prior.wasActive)}`,
      );
    }
  } finally {
    dependencies.fs.rmSync(rollbackXmlPath, { force: true });
  }
}

export function installWindowsService(
  instanceId: string,
  dependencies: InstallDependencies,
): ServiceInstallResult {
  const { fs, lifecycle, run } = dependencies;
  const location = serviceCodeLocationOf(dependencies);
  const hardenPaths =
    dependencies.hardenWindowsPaths ?? hardenWindowsPathsTrusted;
  const registration = windowsRegistration(instanceId, lifecycle);
  const taskName = registration.taskName as string;
  const wrapperPath = registration.unitPath;
  const log = logPath(lifecycle, instanceId);
  const serviceDir = win32.dirname(wrapperPath);
  const logDir = win32.dirname(log);
  const command = renderServiceCommand(location, instanceId, lifecycle, win32);
  // Only looked at for a `%`. The folder is complete: `resolveServiceCodeLocation`
  // takes it from the real path of the code.
  assertNoPercentSign([
    lifecycle.stationRoot ?? '',
    lifecycle.baseDir,
    command.workingDirectory,
    ...command.argv,
  ]);
  ensureWindowsDirectoriesTrusted(run, [lifecycle.baseDir, serviceDir, logDir]);
  assertWindowsPathsTrusted(run, manifestCommandTargets(location));
  const existing = windowsServiceStatus(registration, { fs, run });
  if (typeof existing.error === 'string') {
    throw new Error(
      `Cannot reinstall Station Task Scheduler service while backend status is unknown: ${existing.error}`,
    );
  }
  const priorWrapper =
    existing.present === true && fs.existsSync(wrapperPath)
      ? fs.readFileSync(wrapperPath, 'utf8')
      : null;
  const priorTaskXml =
    existing.present === true ? verifiedTaskXml(registration, run) : null;
  const prior = {
    taskXml: priorTaskXml,
    wasActive: existing.active === true,
    wrapper: priorWrapper,
  };
  const rollback = () =>
    restoreWindowsReplacement(registration, prior, {
      fs,
      hardenWindowsPaths: hardenPaths,
      run,
    });
  try {
    if (prior.wasActive) {
      // `/Create /F` may replace the registration while its old wrapper is
      // still executing. End and observe that exact task first; otherwise the
      // replacement can report healthy through the prior Station generation.
      stopWindowsService(registration, { fs, run });
      waitForWindowsStopped(registration, {
        fs,
        run,
        sleep: dependencies.sleep,
      });
    }
    fs.mkdirSync(logDir, { mode: 0o700, recursive: true });
    fs.mkdirSync(serviceDir, { mode: 0o700, recursive: true });
    const content = renderWindowsServiceCommand({
      ...location,
      instanceId,
      lifecycle,
    });
    fs.writeFileSync(wrapperPath, content, { mode: 0o600 });
    fs.chmodSync(wrapperPath, 0o600);
    fs.writeFileSync(log, '', { mode: 0o600, flag: 'a' });
    fs.chmodSync(log, 0o600);
    hardenPaths(run, [
      { kind: 'file', path: wrapperPath },
      { kind: 'file', path: log },
    ]);
    // This is immediately before registration: the scheduler must never be
    // handed a wrapper or command path whose ACL changed after preparation.
    assertWindowsServiceExecutionTrusted(
      { ...location, unitPath: wrapperPath },
      lifecycle,
      run,
    );
    registerWindowsTask(registration, {
      fs,
      hardenWindowsPaths: hardenPaths,
      run,
    });
    applyWindowsTaskSettings(registration, run);
    // Task registration can take long enough for a writable command path to
    // change. Recheck the full control/execution boundary immediately before
    // asking Task Scheduler to execute the wrapper.
    assertWindowsServiceExecutionTrusted(
      { ...location, unitPath: wrapperPath },
      lifecycle,
      run,
    );
    startWindowsService(registration, {
      fs,
      run,
      sleep: dependencies.sleep,
    });
  } catch (error) {
    try {
      rollback();
    } catch (rollbackError) {
      throw new Error(
        `Task Scheduler replacement failed (${(error as Error).message}); rollback failed (${(rollbackError as Error).message})`,
      );
    }
    throw error;
  }
  return {
    host: lifecycle.host ?? '127.0.0.1',
    installedAt: '',
    instanceId,
    ...location,
    platform: 'win32',
    serverPort: lifecycle.serverPort,
    taskName,
    uiPort: lifecycle.uiPort,
    unitPath: wrapperPath,
    rollback,
  };
}

export function uninstallWindowsService(
  registration: ServiceRegistration,
  dependencies: { fs: ServiceFs; run: CommandRunner },
): void {
  if (!registration.taskName) {
    throw new Error('Windows service uninstall requires a task name');
  }
  const before = windowsServiceStatus(registration, dependencies);
  if (typeof before.error === 'string') {
    throw new Error(
      `Cannot uninstall Station Task Scheduler service while backend status is unknown: ${before.error}`,
    );
  }
  if (before.present === true) {
    if (before.active === true) {
      requireSuccess(
        'schtasks end',
        dependencies.run(windowsSystemUtilityPath('schtasks'), [
          '/End',
          '/TN',
          registration.taskName,
        ]),
        ADMINISTRATOR_TASK_HINT,
      );
    }
    requireSuccess(
      'schtasks delete',
      dependencies.run(windowsSystemUtilityPath('schtasks'), [
        '/Delete',
        '/TN',
        registration.taskName,
        '/F',
      ]),
      ADMINISTRATOR_TASK_HINT,
    );
  }
  const after = windowsServiceStatus(registration, dependencies);
  if (after.present === true || typeof after.error === 'string') {
    throw new Error(
      `Failed to uninstall Station Task Scheduler service; ${after.error ?? 'task remains registered'}`,
    );
  }
  dependencies.fs.rmSync(registration.unitPath, { force: true });
}

export function startWindowsService(
  registration: ServiceRegistration,
  dependencies: {
    fs: ServiceFs;
    run: CommandRunner;
    sleep?: (milliseconds: number) => void;
  },
): void {
  const before = windowsServiceStatus(registration, dependencies);
  if (
    !registration.taskName ||
    before.present !== true ||
    typeof before.error === 'string'
  ) {
    throw new Error(
      `Cannot start Station Task Scheduler service while backend status is unknown: ${before.error ?? 'task is absent'}`,
    );
  }
  requireSuccess(
    'schtasks run',
    dependencies.run(windowsSystemUtilityPath('schtasks'), [
      '/Run',
      '/TN',
      registration.taskName,
    ]),
  );
  waitForWindowsRunning(registration, dependencies);
}

export function stopWindowsService(
  registration: ServiceRegistration,
  dependencies: { fs: ServiceFs; run: CommandRunner },
): void {
  const before = windowsServiceStatus(registration, dependencies);
  if (!registration.taskName || typeof before.error === 'string') {
    throw new Error(
      `Cannot stop Station Task Scheduler service while backend status is unknown: ${before.error ?? 'task name is missing'}`,
    );
  }
  if (before.active !== true) return;
  requireSuccess(
    'schtasks end',
    dependencies.run(windowsSystemUtilityPath('schtasks'), [
      '/End',
      '/TN',
      registration.taskName,
    ]),
    ADMINISTRATOR_TASK_HINT,
  );
}
