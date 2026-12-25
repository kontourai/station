// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { navigationStore } from '../contexts/navigation-store';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';

function Guard() {
  const { DiscardModal } = useUnsavedGuard(
    true,
    undefined,
    (view) => view?.type === 'agent-edit' && view.slug === 'writer',
  );
  return <DiscardModal />;
}

afterEach(cleanup);

test('leaving the agent with unsaved changes still asks; moving between its tabs does not', () => {
  navigationStore.navigate('/agents/writer');
  render(<Guard />);
  act(() => navigationStore.navigate('/agents/writer/instructions'));
  expect(window.location.pathname).toBe('/agents/writer/instructions');
  expect(screen.queryByRole('alertdialog')).toBeNull();

  act(() => navigationStore.navigate('/agents/reviewer/tools'));
  expect(window.location.pathname).toBe('/agents/writer/instructions');
  expect(
    screen.getByText('You have unsaved changes. Discard them?'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(window.location.pathname).toBe('/agents/reviewer/tools');
});

test('a way out that names no page follows the same rule', () => {
  function Sending({ onItsWay }: { onItsWay: boolean }) {
    const { DiscardModal } = useUnsavedGuard(true, undefined, () => onItsWay);
    return <DiscardModal />;
  }
  const left: string[] = [];
  const view = render(<Sending onItsWay />);
  act(() => navigationStore.runNavigationGuards(() => left.push('sending')));
  expect(left).toEqual(['sending']);
  view.rerender(<Sending onItsWay={false} />);
  act(() => navigationStore.runNavigationGuards(() => left.push('writing')));
  expect(left).toEqual(['sending']);
  expect(
    screen.getByText('You have unsaved changes. Discard them?'),
  ).toBeTruthy();
});
