import {
  type ConfigurableProgramEngine,
  engineProgramCommand,
  hasConfigurableEngineProgram,
  sanitizeConnectionBinaryPath,
} from '@kontourai/station-contracts/connection';
import { managedEnginePin } from '../../security/managed-engine-limits.js';
import { expandTilde } from '../../utils/paths.js';

export function connectionBinaryPath(value: unknown): string | undefined {
  return sanitizeConnectionBinaryPath(
    value,
    process.platform === 'win32' ? 'win32' : 'posix',
  );
}

/**
 * A program path saved by hand that is no longer valid reads back as `''`, and
 * a client sends it back with the rest of the engine's settings. That is not a
 * new choice, and dropping it would turn an engine that refuses to start into
 * one that quietly starts a different program. Keep the saved value when the
 * submitted one is that value or its `''` projection; any other value goes
 * through as sanitized.
 */
export function keepUnchangedInvalidProgram(
  engine: string,
  sanitized: Record<string, unknown>,
  submitted: Record<string, unknown> | undefined,
  saved: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const before = saved?.binaryPath;
  if (
    !hasConfigurableEngineProgram(engine) ||
    before === undefined ||
    connectionBinaryPath(before) !== undefined
  )
    return sanitized;
  const echoed = submitted?.binaryPath;
  return echoed === before || echoed === ''
    ? { ...sanitized, binaryPath: before }
    : sanitized;
}

export interface EngineProgram {
  command: string;
  source: 'managed' | 'connection' | 'auto';
}

export function engineProgramPrerequisite(program: EngineProgram): {
  binaryPath?: string;
  programSource: EngineProgram['source'];
} {
  return {
    ...(program.source === 'auto' ? {} : { binaryPath: program.command }),
    programSource: program.source,
  };
}

/**
 * The program an engine starts: a locked organization pin, else the
 * connection's own path, else an unlocked pin (which only fills what the
 * connection left unset), else automatic lookup by name.
 */
export function resolveEngineProgram(
  engine: ConfigurableProgramEngine,
  config: { binaryPath?: unknown } | undefined,
): EngineProgram {
  const pin = managedEnginePin(engine);
  const pinned = pin?.binaryPath;
  if (pinned !== undefined && pin?.locked === true)
    return { command: pinned, source: 'managed' };
  if (config?.binaryPath !== undefined) {
    const path = connectionBinaryPath(config.binaryPath);
    const command = path && connectionBinaryPath(expandTilde(path));
    // An invalid saved choice still blocks automatic lookup.
    return { command: command ?? '', source: 'connection' };
  }
  if (pinned !== undefined) return { command: pinned, source: 'managed' };
  return { command: engineProgramCommand(engine), source: 'auto' };
}

export const ENGINE_PROGRAM_UNAVAILABLE =
  'The program set for this engine could not run. Change the program path in Customize › Engines.';

export function engineProgramForLaunch(
  program: EngineProgram,
  findBinary: (command: string) => string | null,
): string {
  if (program.source === 'managed') return program.command;
  const found = program.command && findBinary(program.command);
  if (found) return found;
  if (program.source === 'connection')
    throw new Error(ENGINE_PROGRAM_UNAVAILABLE);
  return program.command;
}
