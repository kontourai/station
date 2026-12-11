/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { ErrorState } from '../components/ErrorState';

/**
 * Render pin for the published error primitive (station#4201 step 1).
 *
 * `ErrorState` moved here FROM `src-ui/src/components/state/ErrorState.tsx`,
 * which now re-exports it — the move must not change a byte of what any
 * consumer renders. The class names below are load-bearing twice over: the
 * shell's `ErrorState.css` targets `error-state__icon`, and downstream
 * styling/tests key on the `error-state` root. A rename here would restyle
 * every consumer silently, so this test pins the exact classes, the alert
 * role, and the warning glyph's path (the shell icon set's `WarningGlyph`,
 * inlined — see the component docblock).
 */
describe('ErrorState (published primitive)', () => {
  test('pins the rendered contract: root class, alert role, icon class, glyph', () => {
    const { container } = render(<ErrorState title="Couldn't load" />);

    const root = container.querySelector('.error-state');
    expect(root).toBeTruthy();
    expect(root?.getAttribute('role')).toBe('alert');

    const icon = container.querySelector('.error-state__icon');
    expect(icon).toBeTruthy();
    expect(icon?.getAttribute('aria-hidden')).toBe('true');

    // The exact warning-triangle path the shell's icon set draws.
    expect(icon?.querySelector('svg path')?.getAttribute('d')).toBe(
      'M8 2 14 13H2L8 2Zm0 4v3.5m0 2h.01',
    );
  });

  test('renders label, description and a live action slot', () => {
    const onRetry = vi.fn();
    render(
      <ErrorState
        title="Something went wrong"
        description="Try again in a moment."
        action={
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        }
      />,
    );

    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test('appends the caller className to the pinned root class', () => {
    const { container } = render(
      <ErrorState title="Not found" className="board-error" />,
    );
    expect(container.querySelector('.error-state.board-error')).toBeTruthy();
  });
});

describe('ErrorState retry', () => {
  test('onRetry renders the one ghost Retry', () => {
    const onRetry = vi.fn();
    render(<ErrorState title="Couldn't load projects" onRetry={onRetry} />);
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry.className).toContain('button--ghost');
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test('while retrying the button keeps its place and name but cannot be pressed', () => {
    const onRetry = vi.fn();
    render(<ErrorState title="x" onRetry={onRetry} retrying />);
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry.hasAttribute('disabled')).toBe(true);
    expect(retry.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(retry);
    expect(onRetry).not.toHaveBeenCalled();
  });

  test('uses a caller label only while a retry is pending', () => {
    const onRetry = vi.fn();
    const props = {
      title: "Couldn't load projects",
      onRetry,
      retryingLabel: 'Checking projects',
    };
    const { rerender } = render(<ErrorState {...props} retrying />);
    const pending = screen.getByRole('button', { name: 'Checking projects' });
    expect(pending.hasAttribute('disabled')).toBe(true);
    rerender(<ErrorState {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  test('an explicit action takes precedence over Retry', () => {
    render(
      <ErrorState
        title="x"
        onRetry={vi.fn()}
        action={<button type="button">Reconnect</button>}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });

  test('mark="glyph" asks the host stylesheet for the bare mark', () => {
    const { container } = render(
      <ErrorState title="Couldn't load" mark="glyph" />,
    );
    expect(
      container.querySelector('.empty')?.classList.contains('empty--glyph'),
    ).toBe(true);
    const plain = render(<ErrorState title="Couldn't load" />);
    expect(plain.container.querySelector('.empty--glyph')).toBeNull();
  });
});
