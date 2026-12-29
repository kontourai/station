/** @vitest-environment jsdom */

import { renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { BRANDING_NAME_STORAGE_KEY } from '../../lib/branding-theme';
import { useBranding } from '../useBranding';

let answer: { appName: string } | undefined;
vi.mock('@kontourai/station-sdk', () => ({
  useBrandingQuery: () => ({ data: answer, isLoading: !answer }),
}));

beforeEach(() => {
  localStorage.clear();
  answer = undefined;
});

test('a slow answer leaves the last name standing, and its own wins', () => {
  localStorage.setItem(BRANDING_NAME_STORAGE_KEY, 'Acme');
  const view = renderHook(() => useBranding());
  expect(view.result.current).toMatchObject({ appName: 'Acme', loaded: false });
  answer = { appName: 'Acme Two' };
  view.rerender();
  expect(view.result.current.appName).toBe('Acme Two');
});

test('without one it is Station', () => {
  expect(renderHook(() => useBranding()).result.current.appName).toBe(
    'Station',
  );
});
