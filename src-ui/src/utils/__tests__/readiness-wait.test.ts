import { expect, test } from 'vitest';
import { stillAnswering } from '../readiness-wait';

const connection = {
  id: 'codex',
  name: 'Codex',
  kind: 'agent',
  type: 'codex',
  enabled: true,
  status: 'ready',
  runtimeCatalog: { source: 'live', models: [] },
};
const asked = (patch: object) =>
  stillAnswering([{ ...connection, ...patch }]).map(({ noAnswer }) => noAnswer);

test.each([
  ['answered with an empty list', {}, []],
  ['ready, its models not told yet', { runtimeCatalog: undefined }, [false]],
  ['being checked', { status: 'degraded', readiness: 'checking' }, [false]],
  ['silent', { status: 'degraded', readiness: 'no-answer' }, [true]],
  [
    'turned off',
    { enabled: false, status: 'disabled', runtimeCatalog: undefined },
    [],
  ],
  [
    'a connected command, whose models come another way',
    { type: 'acp', runtimeCatalog: undefined },
    [],
  ],
  [
    'a provider that answered without a list',
    { kind: 'model', type: 'ollama', runtimeCatalog: undefined },
    [],
  ],
])('an engine or provider that is %s', (_, patch, expected) => {
  expect(asked(patch)).toEqual(expected);
});
