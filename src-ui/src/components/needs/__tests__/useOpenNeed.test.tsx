/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { HomeLaneItem } from '../../../views/home/home-lane-model';
import type { Need } from '../needs-model';
import { useOpenNeed } from '../useOpenNeed';

const calls = vi.hoisted(() => ({
  navigate: vi.fn(),
  open: vi.fn(),
  showUnsent: vi.fn(),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: calls.navigate }),
}));
vi.mock('../../../utils/attentionOpen', () => ({
  navigateToAttentionTarget: calls.open,
}));
vi.mock('../../../lib/showUnsent', () => ({ showUnsent: calls.showUnsent }));

const need = (extra: Partial<Need> & Pick<Need, 'target'>): Need => ({
  key: 'n',
  kind: 'failed',
  title: 'Forty rolls please',
  place: 'Web',
  action: 'Open chat',
  ...extra,
});
const quiet = { id: 'quiet' } as HomeLaneItem;

beforeEach(() => vi.clearAllMocks());

test('each press on a "Not sent" row opens its chat and shows the message there', () => {
  const openWork = vi.fn();
  const open = renderHook(() => useOpenNeed(openWork)).result.current;

  open(need({ target: { chat: 'unknown' }, unsentIn: 'unknown' }));
  expect(calls.open).toHaveBeenCalledTimes(1);
  expect(calls.showUnsent.mock.calls).toEqual([['unknown']]);

  open(need({ target: { work: quiet }, unsentIn: 'quiet' }));
  open(need({ target: { work: quiet }, unsentIn: 'quiet' }));
  expect(openWork.mock.calls).toEqual([[quiet], [quiet]]);
  expect(calls.showUnsent.mock.calls).toEqual([
    ['unknown'],
    ['quiet'],
    ['quiet'],
  ]);
});

test('a row without such a message, or one the Inbox unfolds, asks for none', () => {
  const openWork = vi.fn();
  const open = renderHook(() => useOpenNeed(openWork)).result.current;
  open(need({ target: { work: quiet } }));
  open(need({ target: { inbox: true }, unsentIn: 'quiet' }));
  expect(openWork).toHaveBeenCalledTimes(1);
  expect(calls.navigate).toHaveBeenCalledTimes(1);
  expect(calls.showUnsent).not.toHaveBeenCalled();
});
