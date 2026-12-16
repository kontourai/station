/** Installation reports are separate from anonymous daily counts and Full. */
export const INSTALLATION_PROTOCOL = 'station-installation/v1';
export const INSTALLATION_POPULATIONS = [
  'external',
  'internal',
  'test',
] as const;
export type InstallationPopulation = (typeof INSTALLATION_POPULATIONS)[number];
export interface InstallationReport {
  protocol: typeof INSTALLATION_PROTOCOL;
  code: string;
  eventId: string;
  day: string;
  enrollment: boolean;
  population: InstallationPopulation;
  channel: 'stable' | 'nightly';
  platform: 'darwin' | 'linux' | 'win32';
  version: string;
  completed: number;
  failed: number;
  aborted: number;
}
export interface InstallationStatus {
  available: boolean;
  active: boolean;
  enrolled: boolean;
  population?: InstallationPopulation;
  pending: number;
  expired: number;
  history: Pick<
    InstallationReport,
    'day' | 'completed' | 'failed' | 'aborted' | 'version'
  >[];
}
export function validInstallationReport(
  value: unknown,
  now: number,
): value is InstallationReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const day =
    typeof r.day === 'string' ? Date.parse(`${r.day}T00:00:00Z`) : NaN;
  const today = Math.floor(now / 86400000) * 86400000;
  return (
    Object.keys(r).length === 12 &&
    r.protocol === INSTALLATION_PROTOCOL &&
    typeof r.code === 'string' &&
    /^[a-f0-9]{64}$/.test(r.code) &&
    typeof r.eventId === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      r.eventId,
    ) &&
    day < today &&
    day >= today - 7 * 86400000 &&
    new Date(day).toISOString().slice(0, 10) === r.day &&
    typeof r.enrollment === 'boolean' &&
    INSTALLATION_POPULATIONS.some((p) => r.population === p) &&
    (r.channel === 'stable' || r.channel === 'nightly') &&
    (r.platform === 'darwin' ||
      r.platform === 'linux' ||
      r.platform === 'win32') &&
    typeof r.version === 'string' &&
    /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(r.version) &&
    [r.completed, r.failed, r.aborted].every(
      (n) =>
        typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 65535,
    ) &&
    (r.enrollment || Boolean(r.completed || r.failed || r.aborted))
  );
}
