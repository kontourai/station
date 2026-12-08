import {
  type ConfigurableProgramEngine,
  engineProgramCommand,
  sanitizeConnectionBinaryPath,
} from '@kontourai/station-contracts/connection';
import { managedEngineBinaryPath } from '../../security/managed-engine-limits.js';
import { expandTilde } from '../../utils/paths.js';

export function connectionBinaryPath(value: unknown): string | undefined {
  return sanitizeConnectionBinaryPath(
    value,
    process.platform === 'win32' ? 'win32' : 'posix',
  );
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

export function resolveEngineProgram(
  engine: ConfigurableProgramEngine,
  config: { binaryPath?: unknown } | undefined,
): EngineProgram {
  const pinned = managedEngineBinaryPath(engine);
  if (pinned !== undefined) return { command: pinned, source: 'managed' };
  if (config?.binaryPath !== undefined) {
    const path = connectionBinaryPath(config.binaryPath);
    const command = path && connectionBinaryPath(expandTilde(path));
    // An invalid saved choice still blocks automatic lookup.
    return { command: command ?? '', source: 'connection' };
  }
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
