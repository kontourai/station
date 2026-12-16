/**
 * @vitest-environment jsdom
 */

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { navigate, showSurface } = vi.hoisted(() => ({
  navigate: vi.fn(),
  showSurface: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));
vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({ navigate });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});
// #928 C2a: `goHome` reveals the Home surface through the region command
// hook, which needs a `RegionModelProvider` this hook-level harness does not
// mount. `HeaderHomeSurface.test.tsx` asserts the reveal itself.
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
}));

vi.mock('../hooks/useAccountPreview', () => ({
  useAccountPreview: vi.fn(() => false),
}));

import { useHeaderViewModel } from '../components/header/useHeaderViewModel';
import { useAccountPreview } from '../hooks/useAccountPreview';

/**
 * #1523: the header holds both meanings of "go to `/`". `goHome` is Home BY
 * NAME (the Home surface); the profile toggle's return is a dismissal — back
 * to `/` and whatever occupies `main` — and must not route through the
 * surface reveal, or a user who had Activity in `main` loses it on the way
 * out of their profile.
 */
describe('useHeaderViewModel home producers', () => {
  beforeEach(() => {
    navigate.mockClear();
    showSurface.mockClear();
  });

  test('the Profile breadcrumb follows the account preview and keeps its destination', () => {
    const { result, rerender } = renderHook(() =>
      useHeaderViewModel({
        currentView: { type: 'profile' },
        onNavigate: vi.fn(),
      }),
    );
    expect(result.current.breadcrumb?.section).toBe('Profile');
    vi.mocked(useAccountPreview).mockReturnValueOnce(true);
    rerender();
    expect(result.current.breadcrumb).toEqual({
      section: 'My account',
      sectionRoot: { type: 'profile' },
    });
  });

  test('goHome reveals the Home surface and does not navigate itself', () => {
    const { result } = renderHook(() =>
      useHeaderViewModel({
        currentView: { type: 'profile' },
        onNavigate: vi.fn(),
      }),
    );

    act(() => result.current.goHome());

    expect(showSurface).toHaveBeenCalledWith('home');
    expect(navigate).not.toHaveBeenCalled();
  });

  test('the profile toggle returns to the outlet, whatever occupies main, and NOT to the Home surface', () => {
    const onNavigate = vi.fn();
    const { result } = renderHook(() =>
      useHeaderViewModel({
        currentView: { type: 'profile' },
        onNavigate,
      }),
    );

    act(() => result.current.openProfile());

    expect(navigate).toHaveBeenCalledWith('/');
    expect(showSurface).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test('the profile toggle opens the profile from any other view', () => {
    const onNavigate = vi.fn();
    const { result } = renderHook(() =>
      useHeaderViewModel({
        currentView: { type: 'settings' },
        onNavigate,
      }),
    );

    act(() => result.current.openProfile());

    expect(onNavigate).toHaveBeenCalledWith({ type: 'profile' });
    expect(navigate).not.toHaveBeenCalled();
    expect(showSurface).not.toHaveBeenCalled();
  });
});
