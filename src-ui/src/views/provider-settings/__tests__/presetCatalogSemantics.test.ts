import { openAICompatCatalogSemantics } from '@kontourai/station-contracts/openai-compat-catalog-semantics';
import { describe, expect, test } from 'vitest';
import { everyWay } from '../../providers/provider-catalogue';

/*
 * archive#3653 — the drift trip-wire.
 *
 * Every one of these ways reaches the same `OpenAICompatLLMProvider`, and what
 * its empty `GET /models` MEANS now comes from the endpoint, not the class.
 * Adding a named cloud service here without adding its host to
 * `ENUMERATING_OPENAI_COMPAT_HOSTS` would silently make that service's
 * revoked-entitlement `[]` non-authoritative, and the stale configured
 * selector launchable. This test is the only thing that would notice.
 */

/**
 * Ways that deliberately point at a local or operator-supplied endpoint, or at
 * a service whose model list Station has not verified as authoritative. For
 * these an empty list says nothing, which is the safe reading.
 */
const NO_CATALOGUE_STATEMENT_IDS = new Set([
  // Z.AI's list route is not one Station has confirmed enumerates what an
  // account may use, so an empty list from it is not read as "no models".
  'zai-coding-plan',
  'zai-api',
]);

const openAICompatWays = everyWay()
  .map(({ way }) => way)
  .filter(
    (way) =>
      way.setup.kind === 'connection' &&
      way.setup.type === 'openai-compat' &&
      way.setup.baseUrl,
  );

function baseUrlOf(way: (typeof openAICompatWays)[number]): string {
  return way.setup.kind === 'connection' ? (way.setup.baseUrl ?? '') : '';
}

describe('provider catalogue vs catalogue authority', () => {
  test('there are OpenAI-compatible ways to check', () => {
    expect(openAICompatWays.length).toBeGreaterThan(5);
  });

  test('every named cloud service with a known list enumerates authoritatively', () => {
    const misdeclared = openAICompatWays
      .filter((way) => !NO_CATALOGUE_STATEMENT_IDS.has(way.id))
      .filter(
        (way) => openAICompatCatalogSemantics(baseUrlOf(way)) !== 'no-models',
      )
      .map((way) => `${way.id} (${baseUrlOf(way)})`);

    expect(misdeclared).toEqual([]);
  });

  test('a service Station has not verified carries no catalogue statement', () => {
    for (const way of openAICompatWays.filter((candidate) =>
      NO_CATALOGUE_STATEMENT_IDS.has(candidate.id),
    )) {
      expect(openAICompatCatalogSemantics(baseUrlOf(way))).toBe('no-catalog');
    }
  });
});
