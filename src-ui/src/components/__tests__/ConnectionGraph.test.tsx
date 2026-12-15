/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ConnectionGraph } from '../ConnectionGraph';

test('a refreshed graph drops expanded links and keeps the current Station available', () => {
  const open = vi.fn();
  const center = {
    key: 'local',
    icon: null,
    name: 'Studio',
    detail: 'Connected',
    open,
  };
  const links = Array.from({ length: 9 }, (_, i) => ({
    ...center,
    key: String(i),
    name: `Host ${i + 1}`,
  }));
  const graph = render(
    <ConnectionGraph label="Stations" center={center} links={links} />,
  );
  expect(screen.queryByText('Host 9')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show more (1)' }));
  expect(screen.getByText('Host 9')).toBeTruthy();
  graph.rerender(
    <ConnectionGraph label="Stations" center={center} links={[]} />,
  );
  expect(screen.queryByRole('list')).toBeNull();
  expect(screen.getByText('Nothing else to show.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Studio/ }));
  expect(open).toHaveBeenCalledTimes(1);
});
