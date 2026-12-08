import { hasConfigurableEngineProgram } from '@kontourai/station-contracts/connection';
import type { Context } from 'hono';
import { managedEngineBinaryPath } from '../../security/managed-engine-limits.js';
import { connectionEnvChangesExecution } from '../../services/connections/connection-env.js';
import { connectionBinaryPath } from '../../services/connections/engine-program.js';
import { refuseUngrantedCommandChoice } from '../working-directory-authority.js';

export function engineLaunchWriteRefusal(
  c: Context,
  engine: string,
  incoming: Record<string, unknown> | undefined,
  current: Record<string, unknown> | undefined,
): Response | undefined {
  const submittedPath = incoming?.binaryPath;
  const currentPath = current?.binaryPath;
  const path = connectionBinaryPath(submittedPath);
  if (
    submittedPath !== undefined &&
    (!hasConfigurableEngineProgram(engine) || path === undefined)
  )
    return c.json(
      {
        success: false,
        error:
          'Enter the full path to the program, like /usr/local/bin/claude.',
        persisted: false,
      },
      400,
    );

  const pathChanged =
    path !== (connectionBinaryPath(currentPath) ?? currentPath);
  if (pathChanged && managedEngineBinaryPath(engine) !== undefined)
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
