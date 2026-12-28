// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type AutocompleteItem,
  type AutocompleteKeyboardController,
  AutocompleteSelector,
  scrollOptionIntoView,
} from '../components/AutocompleteSelector';

afterEach(cleanup);

const rows = (...ids: string[]): AutocompleteItem[] =>
  ids.map((id) => ({ id, title: id }));

function renderSelector(
  items: AutocompleteItem[],
  resetKey: unknown = 'q',
  onSelect = vi.fn(),
) {
  const keyboardController: {
    current: AutocompleteKeyboardController | null;
  } = { current: null };
  const onActiveDescendantChange = vi.fn();
  const element = (next: AutocompleteItem[], key: unknown) => (
    <AutocompleteSelector
      items={next}
      onSelect={onSelect}
      onClose={vi.fn()}
      listboxId="commands"
      keyboardController={keyboardController}
      onActiveDescendantChange={onActiveDescendantChange}
      resetKey={key}
    />
  );
  const view = render(element(items, resetKey));
  const press = (key: Parameters<AutocompleteKeyboardController>[0]) => {
    let handled = false;
    act(() => {
      handled = keyboardController.current?.(key) ?? false;
    });
    return handled;
  };
  const activeId = () => onActiveDescendantChange.mock.lastCall?.[0];
  return {
    press,
    activeId,
    onSelect,
    rerender: (next: AutocompleteItem[], key: unknown = resetKey) =>
      view.rerender(element(next, key)),
    unmount: view.unmount,
    keyboardController,
    onActiveDescendantChange,
  };
}

describe('AutocompleteSelector', () => {
  test('takes keys only from its owning input and names the highlighted option', () => {
    const selector = renderSelector(rows('alpha', 'beta'));
    const listbox = screen.getByRole('listbox', { name: 'Suggestions' });
    expect(listbox.id).toBe('commands');
    expect(screen.getAllByRole('option').map((option) => option.id)).toEqual([
      'commands-option-0',
      'commands-option-1',
    ]);
    expect(selector.activeId()).toBe('commands-option-0');

    // A key elsewhere in the window (another control, an IME) is not the list's.
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(selector.activeId()).toBe('commands-option-0');
    expect(selector.onSelect).not.toHaveBeenCalled();

    expect(selector.press('ArrowDown')).toBe(true);
    expect(selector.activeId()).toBe('commands-option-1');
    expect(
      screen.getAllByRole('option').map((option) => option.ariaSelected),
    ).toEqual(['false', 'true']);
    // The list keeps the arrows at its ends so they never recall history.
    expect(selector.press('ArrowDown')).toBe(true);
    expect(selector.activeId()).toBe('commands-option-1');
    expect(selector.press('Tab')).toBe(true);
    expect(selector.onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'beta' }),
    );
  });

  test('keeps the highlight on its item while the list refreshes and resets it for a new query', () => {
    const selector = renderSelector(rows('alpha', 'beta', 'gamma'));
    selector.press('ArrowDown');
    expect(selector.activeId()).toBe('commands-option-1');

    // A refresh adds a row above: the highlight follows `beta` to its new row.
    selector.rerender(rows('new', 'alpha', 'beta', 'gamma'));
    expect(selector.activeId()).toBe('commands-option-2');
    selector.press('Enter');
    expect(selector.onSelect).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'beta' }),
    );

    // The highlighted item leaves the list: the first row takes over.
    selector.rerender(rows('alpha', 'gamma'));
    expect(selector.activeId()).toBe('commands-option-0');

    selector.press('ArrowDown');
    expect(selector.activeId()).toBe('commands-option-1');
    // A new query starts again from the best match.
    selector.rerender(rows('alpha', 'gamma'), 'q2');
    expect(selector.activeId()).toBe('commands-option-0');
  });

  test('skips disabled rows, refuses Enter without a row and clears its active option on unmount', () => {
    const items: AutocompleteItem[] = [
      { id: 'off', title: 'off', disabled: true },
      { id: 'on', title: 'on' },
      { id: 'off-too', title: 'off-too', disabled: true },
    ];
    const selector = renderSelector(items);
    expect(selector.activeId()).toBe('commands-option-1');
    selector.press('ArrowDown');
    selector.press('ArrowUp');
    expect(selector.activeId()).toBe('commands-option-1');

    selector.rerender([]);
    expect(screen.getByRole('listbox').textContent).toBe('No results found');
    expect(selector.activeId()).toBeUndefined();
    expect(selector.press('Enter')).toBe(false);
    expect(selector.onSelect).not.toHaveBeenCalled();

    selector.unmount();
    expect(selector.keyboardController.current).toBeNull();
  });

  test('a pointer press selects without taking focus from the input', () => {
    const selector = renderSelector(rows('alpha', 'beta'));
    const option = screen.getByRole('option', { name: 'beta' });
    // The list opened under a pointer that rests there.
    fireEvent.mouseEnter(option);
    expect(option.getAttribute('aria-selected')).toBe('false');
    fireEvent.mouseMove(option);
    expect(selector.activeId()).toBe('commands-option-1');
    const press = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    });
    option.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(selector.onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'beta' }),
    );
  });
});

describe('scrollOptionIntoView', () => {
  const box = (scrollTop: number) =>
    ({ scrollTop, clientHeight: 100 }) as HTMLElement;
  const option = (offsetTop: number) =>
    ({ offsetTop, offsetHeight: 20 }) as HTMLElement;

  test('scrolls the list just enough to show the highlighted row', () => {
    const below = box(0);
    scrollOptionIntoView(below, option(150));
    expect(below.scrollTop).toBe(70);
    const above = box(200);
    scrollOptionIntoView(above, option(40));
    expect(above.scrollTop).toBe(40);
    const visible = box(50);
    scrollOptionIntoView(visible, option(60));
    expect(visible.scrollTop).toBe(50);
    expect(() => scrollOptionIntoView(null, option(0))).not.toThrow();
  });
});
