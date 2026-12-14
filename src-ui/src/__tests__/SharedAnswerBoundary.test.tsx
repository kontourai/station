/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SharedAnswerBoundary } from '../views/share/SharedAnswerBoundary';
import { reloadSharePage } from '../views/share/share-token';

vi.mock('../views/share/share-token', () => ({ reloadSharePage: vi.fn() }));

/**
 * archive#1423 — the share page sits above the app shell,
 * so nothing else catches a throw or a failed chunk fetch. Both used to
 * white-screen indistinguishably, which makes an honest message impossible.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(reloadSharePage).mockClear();
});

function Boom(): never {
  throw new Error('render exploded');
}

describe('SharedAnswerBoundary', () => {
  it('renders the standalone answer when its import resolves', async () => {
    render(
      <SharedAnswerBoundary
        load={async () => ({ default: () => <p>The shared answer.</p> })}
      />,
    );
    expect(await screen.findByText('The shared answer.')).toBeTruthy();
  });

  it('recovers a render failure through the token-preserving reload', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<SharedAnswerBoundary load={async () => ({ default: Boom })} />);
    expect((await screen.findByRole('alert')).textContent).toContain(
      'This shared answer could not be displayed',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reloadSharePage).toHaveBeenCalledOnce();
  });

  it('names the wait while the answer chunk is loading', () => {
    const { container } = render(
      <SharedAnswerBoundary load={() => new Promise<never>(() => {})} />,
    );
    expect(screen.getByLabelText('Loading the shared answer')).toBeTruthy();
    expect(container.querySelectorAll('.skeleton').length).toBeGreaterThan(0);
  });

  it('offers recovery when the chunk fails without claiming the link expired', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <SharedAnswerBoundary
        load={async () => {
          throw new Error('Failed to fetch dynamically imported module');
        }}
      />,
    );
    expect(
      await screen.findByText('This shared answer could not be displayed'),
    ).toBeTruthy();
    expect(screen.queryByText(/expired|revoked/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reloadSharePage).toHaveBeenCalledOnce();
  });
});
