import { describe, expect, it } from 'vitest';
import { TauriNativePlatformAdapter } from '../tauri';
import { WebNativePlatformAdapter } from '../web';
import { completeNativeCapabilityReport } from './completeNativeCapabilityReportFixture';

/**
 * archive#3677, 1 gap: nothing pinned the capability id →
 * adapter → EXACT Tauri command-name wiring, so a rename on either side
 * would have gone silently green (the component tests mock the hook, and
 * the Rust tests never see the JS command string).
 */

const BROKER_REPORT = completeNativeCapabilityReport('macos', {
  'native-consent-broker': { state: 'enabled' },
});
const NO_BROKER_REPORT = completeNativeCapabilityReport('macos', {
  'native-consent-broker': { state: 'unsupported' },
});

function adapterFor(
  report: ReturnType<typeof completeNativeCapabilityReport>,
  calls: Array<{ command: string; args?: unknown }>,
  outcome: unknown = { status: 'approved' },
) {
  return new TauriNativePlatformAdapter({
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'native_capability_report') {
        return {
          platform: report.platform,
          capabilities: report.capabilities,
        } as never;
      }
      return outcome as never;
    },
    listen: async () => () => {},
  });
}

describe('native consent broker host capability', () => {
  it('is unsupported in the web adapter, which keeps the distinct-origin consent page', async () => {
    const adapter = new WebNativePlatformAdapter();
    expect(adapter.capability('native-consent-broker').state).toBe(
      'unsupported',
    );
    await expect(adapter.reviewConsentNatively('txn-1')).resolves.toMatchObject(
      { status: 'unsupported', command: 'review-consent-natively' },
    );
  });

  it.each(['operator', 'requester-session'] as const)(
    'preserves the %s authority mode in the Rust IPC contract',
    async (authority) => {
      const calls: Array<{ command: string; args?: unknown }> = [];
      const adapter = adapterFor(BROKER_REPORT, calls);
      await adapter.getCapabilityReport();

      await expect(
        adapter.reviewConsentNatively('txn-42', authority),
      ).resolves.toEqual({
        status: 'ok',
        value: { status: 'approved' },
      });
      expect(calls).toContainEqual({
        command: 'station_native_consent_review',
        args:
          authority === 'requester-session'
            ? { requestId: 'txn-42', requesterOnly: true }
            : { requestId: 'txn-42' },
      });
    },
  );

  it('returns Android cancellation as a denial after one requester review', async () => {
    const calls: Array<{ command: string; args?: unknown }> = [];
    const adapter = adapterFor(
      completeNativeCapabilityReport('android'),
      calls,
      {
        status: 'denied',
      },
    );
    await expect(adapter.getCapabilityReport()).resolves.toMatchObject({
      status: 'ok',
      value: { platform: 'android' },
    });
    await expect(
      adapter.reviewConsentNatively('sharing-1', 'requester-session'),
    ).resolves.toEqual({ status: 'ok', value: { status: 'denied' } });
    expect(
      calls.filter(({ command }) => command !== 'native_capability_report'),
    ).toEqual([
      {
        command: 'station_native_consent_review',
        args: { requestId: 'sharing-1', requesterOnly: true },
      },
    ]);
  });

  it('does not invoke anything while the host does not report the capability', async () => {
    const calls: Array<{ command: string; args?: unknown }> = [];
    const adapter = adapterFor(NO_BROKER_REPORT, calls);
    await adapter.getCapabilityReport();

    await expect(adapter.reviewConsentNatively('txn-1')).resolves.toMatchObject(
      { status: 'unsupported', command: 'review-consent-natively' },
    );
    expect(
      calls.filter(({ command }) => command !== 'native_capability_report'),
    ).toEqual([]);
  });

  it("keeps the host's refusal code and message instead of stringifying the object", async () => {
    const adapter = new TauriNativePlatformAdapter({
      invoke: async (command) => {
        if (command === 'native_capability_report')
          return {
            platform: 'macos',
            capabilities: BROKER_REPORT.capabilities,
          } as never;
        throw {
          code: 'consent_review_in_progress',
          message: 'another approval is already open; finish it first',
        };
      },
      listen: async () => () => {},
    });
    await adapter.getCapabilityReport();

    await expect(adapter.reviewConsentNatively('txn-1')).resolves.toEqual({
      status: 'error',
      command: 'review-consent-natively',
      code: 'consent_review_in_progress',
      message: 'another approval is already open; finish it first',
    });
  });

  it('reports an error rather than a settled status when the host returns an unexpected shape', async () => {
    const calls: Array<{ command: string; args?: unknown }> = [];
    const adapter = adapterFor(BROKER_REPORT, calls, { notAStatus: true });
    await adapter.getCapabilityReport();

    await expect(adapter.reviewConsentNatively('txn-1')).resolves.toMatchObject(
      { status: 'error', command: 'review-consent-natively' },
    );
  });
});
