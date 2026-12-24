import type { ProjectSlugConflict } from '@kontourai/station-contracts/project';
import { StationHttpError } from '@kontourai/station-sdk';

/**
 * The server's typed refusal for a taken name: its 409 carries the contract's
 * one sentence for this draft's name. Any other 409 (a retained operation that
 * conflicts, a lost storage race) is not a statement about the name.
 */
export function takenNameRefusal(
  error: unknown,
): ProjectSlugConflict | undefined {
  // The creation route answers a taken name with the slug it found taken as
  // data. The words of the refusal are never read.
  const data =
    error instanceof StationHttpError && error.status === 409
      ? (error.data as Partial<ProjectSlugConflict> | undefined)
      : undefined;
  return data?.takenSlug
    ? {
        takenSlug: data.takenSlug,
        suggestedSlug: data.suggestedSlug ?? data.takenSlug,
      }
    : undefined;
}

/**
 * The free name that derives the free slug: "Plain" with `plain-2` taken reads
 * "Plain 3" when `plain-3` is the first free one, so offering it cannot collide
 * again.
 */
export function suggestedProjectName(
  name: string,
  conflict: ProjectSlugConflict,
): string {
  const suffix = conflict.suggestedSlug.slice(conflict.takenSlug.length + 1);
  return `${name} ${/^\d+$/.test(suffix) ? suffix : '2'}`;
}
