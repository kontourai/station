// @vitest-environment jsdom

import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test } from 'vitest';
import {
  NavigationProvider,
  navigationStore,
} from '../contexts/NavigationContext';
import { useUrlSelection } from '../hooks/useUrlSelection';

function wrapper({ children }: { children: ReactNode }) {
  return <NavigationProvider>{children}</NavigationProvider>;
}

describe('useUrlSelection', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    navigationStore.navigate('/');
  });

  test('selects an agent slug from its canonical post-redirect path', () => {
    navigationStore.navigate('/agents/planner');

    const { result } = renderHook(() => useUrlSelection('/agents'), {
      wrapper,
    });

    expect(result.current.selectedId).toBe('planner');
  });

  test('selects the agent when browser history visits a retired Workflows link', () => {
    window.history.replaceState(
      {},
      '',
      '/agents/planner/workflows?source=bookmark',
    );
    window.dispatchEvent(new PopStateEvent('popstate'));

    const { result } = renderHook(() => useUrlSelection('/agents'), {
      wrapper,
    });

    expect(result.current.selectedId).toBe('planner');
    expect(window.location.pathname).toBe('/agents/planner');
    expect(window.location.search).toBe('?source=bookmark');
  });
});
