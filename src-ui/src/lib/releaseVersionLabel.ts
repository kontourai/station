import { hostNightlyAllocation } from '@kontourai/station-shared/release-version-order';

function nightlyParts(version: string): { date: string; build: number } | null {
  const dated = /^\d+\.\d+\.\d+-nightly\.[0-9]{8}$/.test(version);
  const allocation = hostNightlyAllocation(dated ? `${version}.0` : version);
  if (!allocation || allocation.build < 0 || allocation.build >= 100)
    return null;
  const day = Math.floor(
    (allocation.date.getTime() - Date.UTC(2020, 0, 1)) / 86_400_000,
  );
  if (day < 0) return null;
  const date = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(allocation.date);
  return { date, build: day * 100 + allocation.build };
}

/** A presentation label only; ordering and update authority still use the full version. */
export function releaseVersionLabel(version: string): string {
  const nightly = nightlyParts(version);
  return nightly
    ? `Nightly · ${nightly.date} (build ${nightly.build})`
    : version;
}

/**
 * The shortest label that still tells two releases apart in prose: a Nightly's
 * date ("Dec 8"), else the version itself. Build numbers belong in diagnostics.
 */
export function releaseVersionShortLabel(version: string): string {
  return nightlyParts(version)?.date ?? version;
}
