/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { InboxEmpty } from '../InboxEmpty';

afterEach(cleanup);

test('an unfiltered empty list says "No chats yet", with no second line and no period', () => {
  const { container } = render(
    <InboxEmpty filtered={false} onShowAll={vi.fn()} />,
  );
  expect(screen.getByText('No chats yet')).toBeTruthy();
  expect(container.querySelector('.empty__description')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

test('a filtered empty list says the filter hid it and shows all again', () => {
  const onShowAll = vi.fn();
  render(<InboxEmpty filtered onShowAll={onShowAll} />);
  expect(screen.getByText('Nothing matches this filter')).toBeTruthy();
  expect(screen.queryByText('No chats yet')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  expect(onShowAll).toHaveBeenCalledOnce();
});
