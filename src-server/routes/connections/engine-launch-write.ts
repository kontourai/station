import { hasConfigurableEngineProgram } from '@kontourai/station-contracts/connection';
import type { Context } from 'hono';
import { managedEngineBinaryPathLocked } from '../../security/managed-engine-limits.js';
import { connectionEnvChangesExecution } from '../../services/connections/connection-env.js';
import { connectionBinaryPath } from '../../services/connections/engine-program.js';
import { refuseUngrantedCommandChoice } from '../working-directory-authority.js';

const PROGRAM_PATH_HELP =
  'Enter the full path to the program, like /usr/local/bin/claude.';
const PROGRAM_PATH_HELP_WINDOWS =
  'Enter the full path to the program, like C:\\Users\\you\\AppData\\Roaming\\npm\\claude.exe.';

/**
 * Whether a write to an engine's launch settings may go ahead. A value sent
 * back unchanged always passes; a changed program, or a code-affecting
 * environment change, needs permission to run commands.
 */
export function engineLaunchWriteRefusal(
  c: Context,
  engine: string,
  incoming: Record<string, unknown> | undefined,
  current: Record<string, unknown> | undefined,
): Response | undefined {
  const submittedPath = incoming?.binaryPath;
  const currentPath = current?.binaryPath;
  const path = connectionBinaryPath(submittedPath);
  const savedPath = connectionBinaryPath(currentPath);
  // A value the client read back and sent again is not a change, even when it
  // is one Station would refuse as a new choice: an invalid saved path reads
  // back as '' (`mergeRuntimeConfig`), and one engine's bad path must not stop
  // writes to the others.
  const unchanged =
    submittedPath === currentPath ||
    (path !== undefined && path === savedPath) ||
    (submittedPath === '' &&
      currentPath !== undefined &&
      savedPath === undefined);

  if (
    !unchanged &&
    submittedPath !== undefined &&
    (!hasConfigurableEngineProgram(engine) || path === undefined)
  )
    return c.json(
      {
        success: false,
        error:
          process.platform === 'win32'
            ? PROGRAM_PATH_HELP_WINDOWS
            : PROGRAM_PATH_HELP,
        persisted: false,
      },
      400,
    );

  const pathChanged = !unchanged;
  // Only a locked pin owns the program. An unlocked one fills what the user
  // left unset, so the user's own choice still saves.
  if (pathChanged && managedEngineBinaryPathLocked(engine) !== undefined)
    return c.json(
      {
        success: false,
        code: 'managed_setting_locked',
        key: 'binaryPath',
        error: 'Your organization sets the program for this engine.',
        persisted: false,
      },
      403,
    );

  if (pathChanged || connectionEnvChangesExecution(incoming, current))
    return refuseUngrantedCommandChoice(c);
}
