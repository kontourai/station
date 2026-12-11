import type { SettingsCatalogEntry } from '../views/settings/settings-catalog-types';
import { PREFERENCE_SYNONYMS } from './preference-synonyms';

function words(value: string) {
  return (
    value
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? []
  );
}

const synonymGroups = PREFERENCE_SYNONYMS.map((group) => group.map(words));

function queryWords(query: string) {
  const tokens = words(query.toLowerCase().replaceAll('pop-up', 'popup'));
  const terms: string[][][] = [];
  for (let start = 0; start < tokens.length; ) {
    let length = 1;
    const group = synonymGroups.find((group) =>
      group.some((phrase) => {
        if (!phrase.every((word, offset) => tokens[start + offset] === word))
          return false;
        length = phrase.length;
        return true;
      }),
    );
    terms.push(group ?? [[tokens[start]]]);
    start += length;
  }
  return terms;
}

function preferenceScore(
  query: ReturnType<typeof queryWords>,
  fields: readonly string[][],
) {
  let score = 0;
  for (const alternatives of query) {
    const index = fields.findIndex((field) =>
      alternatives.some((phrase) =>
        field.some((_, start) =>
          phrase.every((prefix, offset) =>
            field[start + offset]?.startsWith(prefix),
          ),
        ),
      ),
    );
    if (index === -1) return 0;
    score += fields.length - index;
  }
  return score;
}

export function searchPreferences(
  query: string,
  entries: readonly SettingsCatalogEntry[],
  context: (entry: SettingsCatalogEntry) => string[],
  sectionTitle?: (entry: SettingsCatalogEntry) => string,
) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  if (!sectionTitle) {
    return entries.filter((entry) => {
      return [
        entry.title,
        entry.help,
        ...(entry.keywords ?? []),
        ...(entry.searchKeywords ?? []),
        ...(entry.synonyms ?? []),
        ...(entry.configKeys ?? []),
        ...context(entry),
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
  }
  const tokens = queryWords(query);
  if (!tokens.length) return [];
  return entries
    .map((entry) => ({
      entry,
      score: preferenceScore(tokens, [
        words(entry.title),
        [
          ...(entry.keywords ?? []),
          ...(entry.searchKeywords ?? []),
          ...(entry.synonyms ?? []),
        ].flatMap(words),
        [
          entry.help ?? '',
          sectionTitle(entry),
          ...(entry.configKeys ?? []),
          ...context(entry),
        ].flatMap(words),
      ]),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ entry }) => entry);
}
