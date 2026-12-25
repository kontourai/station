/** @vitest-environment jsdom */
import { act, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

const file = vi.hoisted(() => ({ here: false }));
vi.mock('../components/header/HeaderBreadcrumb', () => {
  if (!file.here) throw new TypeError('Failed to fetch');
  return { default: () => <a href="/agents">Agents</a> };
});
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));
vi.mock('../components/header/HeaderActions', () => ({
  HeaderActions: () => null,
}));
vi.mock('../components/header/CommandPaletteEntry', () => ({
  CommandPaletteEntry: () => null,
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ productName: 'Station' }),
}));
vi.mock('../components/header/useHeaderViewModel', () => ({
  useHeaderViewModel: () => ({
    breadcrumb: { section: 'Agents', view: { type: 'agents' } },
    goHome: vi.fn(),
  }),
}));

import { Header } from '../components/header/Header';
import { RECOVERY_WAITS_MS } from '../components/LazyBoundary';

test('a lost breadcrumb file leaves the plain name, and its link comes back by itself', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    render(<Header onNavigate={vi.fn()} />);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByText('Agents').tagName).toBe('SPAN');
    // Nothing in the header asks the person for anything.
    expect(screen.queryByRole('button', { name: /reload|retry/i })).toBeNull();

    file.here = true;
    await act(() => vi.advanceTimersByTimeAsync(RECOVERY_WAITS_MS[0] + 100));
    expect(await screen.findByRole('link', { name: 'Agents' })).toBeTruthy();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
