// @vitest-environment jsdom

import { engineId } from '@kontourai/station-contracts/agent-identity';
import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { ChildWorkIdentity } from '../ChildWorkIdentity';

const tag = () => document.querySelector('.child-work-identity__engine');

test.each([
  ["Station's Assistant on Station's engine", 'station', undefined, false],
  ["Station's Assistant on Claude", 'station', 'claude', true],
  ['an agent with the engine’s own mark', 'writer', 'claude', false],
])('%s says once what it runs on', (_name, slug, provider, shown) => {
  render(
    <ChildWorkIdentity
      provider={provider ?? 'station-agent'}
      agent={{
        name: slug,
        slug,
        ...(provider ? { engineId: engineId(provider) } : {}),
      }}
    />,
  );
  expect(Boolean(tag())).toBe(shown);
});

test('an agent with its own picture keeps the engine beside it', () => {
  render(
    <ChildWorkIdentity
      provider="claude"
      agent={{
        name: 'Writer',
        slug: 'writer',
        icon: '✍️',
        engineId: engineId('claude'),
      }}
    />,
  );
  expect(tag()).toBeTruthy();
});
