/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import {
  AnsweredByMarker,
  ModelChangeMarker,
} from '../../components/chat/TranscriptChangeMarker';
import { modelIdentityLabel } from '../../utils/modelCapabilities';
import { ModelNameContext } from '../ModelNameContext';

afterEach(cleanup);

const models = [{ id: 'claude-opus-5', name: 'Shop Opus' }];
const change = { from: 'claude-opus-5', to: 'scripted-long' };

test("a chat's lines use its provider's own name, and the readable id for a model it does not offer", () => {
  render(
    <ModelNameContext.Provider value={(id) => modelIdentityLabel(id, models)}>
      <ModelChangeMarker change={change} />
      <AnsweredByMarker change={change} />
    </ModelNameContext.Provider>,
  );
  expect(screen.getByText(/Model: Shop Opus/).textContent).toContain(
    'Scripted Long',
  );
  expect(
    screen.getByText('Asked for Shop Opus, Scripted Long answered'),
  ).toBeTruthy();
});

test('without a list the id is still readable', () => {
  render(<AnsweredByMarker change={change} />);
  expect(
    screen.getByText('Asked for Claude Opus 5, Scripted Long answered'),
  ).toBeTruthy();
});
