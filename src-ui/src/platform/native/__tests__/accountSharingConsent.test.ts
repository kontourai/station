/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  accountSharingConsentReviewMode,
  prepareAccountSharingConsentReview,
} from '../accountSharingConsent';

const host = vi.hoisted(() => ({
  native: false,
  adapter: {
    getCapabilityReport: vi.fn(async () => undefined),
    reviewConsentNatively: vi.fn(
      async (_id: string, _authority: string): Promise<unknown> => ({
        status: 'ok',
        value: { status: 'approved' },
      }),
    ),
  },
}));
vi.mock('../index', () => ({
  hasTauriRuntime: () => host.native,
  nativePlatformPromise: Promise.resolve(host.adapter),
}));
beforeEach(() => {
  host.native = false;
  vi.clearAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('opens the browser surface synchronously before showing its server-issued URL', async () => {
  const popup = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
  let activating = true;
  const open = vi.fn(() => {
    expect(activating).toBe(true);
    return popup;
  });
  vi.stubGlobal('open', open);
  expect(accountSharingConsentReviewMode()).toBe('browser');
  const surface = prepareAccountSharingConsentReview();
  activating = false;
  expect(open).toHaveBeenCalledOnce();
  expect(popup.opener).toBeNull();
  expect(open).toHaveBeenCalledWith(
    'about:blank',
    'station-analytics-requester-review',
    'popup,width=620,height=760',
  );
  await expect(
    surface?.show('txn', 'https://station.test:444/consent/txn'),
  ).resolves.toBeUndefined();
  expect(popup.location.replace).toHaveBeenCalledWith(
    'https://station.test:444/consent/txn',
  );
  surface?.close();
  expect(popup.close).toHaveBeenCalledOnce();
  expect(host.adapter.reviewConsentNatively).not.toHaveBeenCalled();
});

test('a blocked browser popup cannot start review', () => {
  vi.spyOn(window, 'open').mockReturnValue(null);
  expect(prepareAccountSharingConsentReview()).toBeNull();
  expect(host.adapter.reviewConsentNatively).not.toHaveBeenCalled();
});

test('native sharing uses the shared host adapter and requester-session authority without opening a browser', async () => {
  host.native = true;
  const open = vi.spyOn(window, 'open');
  expect(accountSharingConsentReviewMode()).toBe('native');
  const surface = prepareAccountSharingConsentReview();
  await expect(
    surface?.show('txn', 'http://station.test:3144/consent/txn'),
  ).resolves.toBe('approved');
  expect(host.adapter.getCapabilityReport).toHaveBeenCalledOnce();
  expect(host.adapter.reviewConsentNatively).toHaveBeenCalledWith(
    'txn',
    'requester-session',
  );
  expect(open).not.toHaveBeenCalled();
});

test.each([
  'consent_review_in_progress',
  'consent_review_unreachable',
  'consent_broker_refused',
  'requester_session_missing',
  'no_active_profile',
  'credential_not_observed',
  'credential_missing',
  'credential_store_unreadable',
  'request_binding_stale',
  'credential_binding_changed',
  'binding_changed',
  'origin_changed',
  'mid_authorization',
  'not_configured',
  'native_relay_direct_http_refused',
  'transport_refused',
  'transport_tls',
])('returns a refusal that preceded any decision: %s', async (code) => {
  host.native = true;
  host.adapter.reviewConsentNatively.mockResolvedValueOnce({
    status: 'error',
    code,
    message: 'host copy',
  });
  await expect(
    prepareAccountSharingConsentReview()?.show(
      'txn',
      'http://a.test/consent/txn',
    ),
  ).resolves.toEqual({ code, message: 'host copy' });
});

test('returns an app without native review as unsupported', async () => {
  host.native = true;
  host.adapter.reviewConsentNatively.mockResolvedValueOnce({
    status: 'unsupported',
    reason: 'no broker',
  });
  await expect(
    prepareAccountSharingConsentReview()?.show(
      'txn',
      'http://a.test/consent/txn',
    ),
  ).resolves.toEqual({ code: 'unsupported', message: 'no broker' });
});

test.each([
  { status: 'error', code: 'consent_decision_uncertain', message: 'timed out' },
  { status: 'error', message: 'timed out' },
  // What the host sends if a decision failure loses its own code.
  { status: 'error', code: 'internal', message: 'timed out' },
  { status: 'error', code: 'code_from_a_newer_host', message: 'timed out' },
])('rejects when a decision may have been sent: %o', async (result) => {
  host.native = true;
  host.adapter.reviewConsentNatively.mockResolvedValueOnce(result);
  await expect(
    prepareAccountSharingConsentReview()?.show(
      'txn',
      'http://a.test/consent/txn',
    ),
  ).rejects.toThrow('timed out');
});
