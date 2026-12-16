import { describe, expect, it } from 'vitest';
import { everyWay } from '../../providers/provider-catalogue';
import { filterProviderChoices } from '../providerChoiceSearch';

const WAYS = everyWay();
const textOf = ({ group, way }: (typeof WAYS)[number]) => [
  way.name,
  way.desc,
  group.service,
];
const namesOf = (choices: typeof WAYS) => choices.map(({ way }) => way.name);

describe('filterProviderChoices', () => {
  it('returns catalog order untouched for an empty query', () => {
    expect(filterProviderChoices('', WAYS, textOf)).toEqual(WAYS);
    expect(filterProviderChoices('   ', WAYS, textOf)).toEqual(WAYS);
  });

  it('drops non-matches and ranks a name prefix first', () => {
    const names = namesOf(filterProviderChoices('fire', WAYS, textOf));
    expect(names[0]).toBe('Fireworks AI');
    expect(names).not.toContain('OpenAI API');
    expect(names).not.toContain('Ollama');
    expect(names.length).toBeLessThan(WAYS.length);
  });

  it('matches fuzzily on subsequences and on descriptions', () => {
    expect(namesOf(filterProviderChoices('vrcl', WAYS, textOf))).toContain(
      'Vercel AI Gateway',
    );
    expect(namesOf(filterProviderChoices('grok', WAYS, textOf))).toContain(
      'xAI',
    );
  });

  it('finds a way by its service, so "Anthropic" lists both ways in', () => {
    const names = namesOf(filterProviderChoices('anthropic', WAYS, textOf));
    expect(names).toEqual(
      expect.arrayContaining(['Claude subscription', 'Claude API']),
    );
  });

  it('returns an empty list when nothing matches', () => {
    expect(filterProviderChoices('zzzzzz', WAYS, textOf)).toEqual([]);
  });
});
