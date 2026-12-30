import type { Logger } from '../../utils/logger.js';
import type { PackageMcpAdmissionJournal } from './package-mcp-admission.js';
import { PluginInstallationConflict } from './plugin-installation-service.js';

/** The refusal itself, also inside the errors a failed rollback collected. */
function refusalIn(error: unknown): PluginInstallationConflict | undefined {
  if (error instanceof PluginInstallationConflict) return error;
  if (!(error instanceof Error)) return undefined;
  const inside = error instanceof AggregateError ? error.errors : [];
  for (const each of [...inside, error.cause]) {
    const refusal = refusalIn(each);
    if (refusal) return refusal;
  }
  return undefined;
}

/**
 * The person reads one sentence for every refused change to an app. The log
 * says which check refused it, without a name, a path or an id.
 */
export function logRefusedPluginChange(
  logger: Pick<Logger, 'warn'>,
  change: 'install' | 'update' | 'removal',
  error: unknown,
  journal: PackageMcpAdmissionJournal | undefined,
): void {
  const refusal = refusalIn(error);
  if (!refusal) return;
  logger.warn('Plugin change refused', {
    change,
    reason: refusal.reason,
    ...journal?.condition?.(),
  });
}
