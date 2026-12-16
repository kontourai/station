/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { useAccountPreview } from '../../../hooks/useAccountPreview';
import { useDeveloperFeatures } from '../../../hooks/useDeveloperFeatures';
import { useInboxRowActionsPreview } from '../../../hooks/useInboxRowActionsPreview';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { DeveloperFeatures } from '../DeveloperFeatures';

const previewKeys = [
  'experimentalFlowEnabled',
  'experimentalAccountEnabled',
  'experimentalReadinessEnabled',
  'experimentalTrustEnabled',
  'experimentalSheetGesturesEnabled',
  'experimentalInboxRowActionsEnabled',
] as const;
beforeEach(() =>
  deviceSettingsStore.resetMany(['developerToolsEnabled', ...previewKeys]),
);
afterEach(() => {
  cleanup();
  deviceSettingsStore.resetMany(['developerToolsEnabled', ...previewKeys]);
});

function PreviewStatus() {
  const features = useDeveloperFeatures();
  const account = useAccountPreview();
  const inboxRowActions = useInboxRowActionsPreview();
  return (
    <output>
      {Object.entries({ ...features, inboxRowActions, account })
        .filter(([, enabled]) => enabled)
        .map(([name]) => name)
        .join(',') || 'none'}
    </output>
  );
}

test('Developer tools reveals off-by-default independent opt-ins; disabling it withdraws previews without erasing choices', () => {
  render(
    <>
      <DeveloperFeatures />
      <PreviewStatus />
    </>,
  );
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('none');
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  expect(screen.getByRole('status').textContent).toBe('none');
  const flow = screen.getByRole('switch', { name: 'Flow delivery preview' });
  const readiness = screen.getByRole('switch', {
    name: 'Veritas readiness preview',
  });
  const trust = screen.getByRole('switch', { name: 'Trust preview' });
  const sheetGestures = screen.getByRole('switch', {
    name: 'Swipe actions preview',
  });
  const inboxRowActions = screen.getByRole('switch', {
    name: 'Inbox row actions preview',
  });
  for (const toggle of [flow, readiness, trust, sheetGestures, inboxRowActions])
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(flow);
  expect(screen.getByRole('status').textContent).toBe('flow');
  expect(deviceSettingsStore.get('experimentalFlowEnabled')).toBe(true);
  expect(readiness.getAttribute('aria-checked')).toBe('false');
  expect(trust.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(readiness);
  expect(screen.getByRole('status').textContent).toBe('flow,readiness');
  fireEvent.click(trust);
  expect(screen.getByRole('status').textContent).toBe('flow,readiness,trust');
  fireEvent.click(sheetGestures);
  expect(screen.getByRole('status').textContent).toBe(
    'flow,readiness,trust,sheetGestures',
  );
  fireEvent.click(inboxRowActions);
  expect(screen.getByRole('status').textContent).toBe(
    'flow,readiness,trust,sheetGestures,inboxRowActions',
  );
  const account = screen.getByRole('switch', {
    name: 'Account and usage preview',
  });
  expect(account.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(account);
  expect(screen.getByRole('status').textContent).toContain(
    'inboxRowActions,account',
  );
  act(() => deviceSettingsStore.set('developerToolsEnabled', false));
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('none');
  for (const key of previewKeys)
    expect(deviceSettingsStore.get(key)).toBe(true);
});
