import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { personKey } from './personalDraft';

/**
 * Whose unsent text it is, by the name every draft has (`personKey`). Not the
 * authority namespace, which also names the device and its rights: a text stays
 * its writer's when those change. `undefined` while nobody is confirmed.
 */
export const textOwner = (
  observation: AuthorityObservation | null | undefined,
): string | undefined => observation?.principal && personKey(observation);

/** The person whose Station it is, on any of their devices. */
export const ownsStation = (owner: string | undefined) =>
  owner?.endsWith('|person=human:local:operator') === true;
