import { hasTauriRuntime, nativePlatformPromise } from './index';

/** Host codes that prove no decision took effect. Any other needs a recheck. */
const NOT_DECIDED_CODES = [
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
  // The pinned local listener; a sent decision reports its own code instead.
  'transport_refused',
  'transport_tls',
] as const;

export interface ReviewNotDecided {
  code: (typeof NOT_DECIDED_CODES)[number] | 'unsupported';
  message: string;
}

interface RequesterReviewSurface {
  /** Rejects only when a decision may have been sent without a clear answer. */
  show(
    requestId: string,
    reviewUrl: string,
  ): Promise<string | ReviewNotDecided | undefined>;
  close(): void;
}

export function accountSharingConsentReviewMode(): 'native' | 'browser' {
  return hasTauriRuntime() ? 'native' : 'browser';
}

/** Browser activation is synchronous; native requester authority stays host-held. */
export function prepareAccountSharingConsentReview(): RequesterReviewSurface | null {
  if (hasTauriRuntime()) {
    return {
      async show(requestId) {
        const adapter = await nativePlatformPromise;
        await adapter.getCapabilityReport();
        const result = await adapter.reviewConsentNatively(
          requestId,
          'requester-session',
        );
        if (result.status === 'ok') return result.value.status;
        if (result.status === 'unsupported')
          return { code: 'unsupported', message: result.reason };
        const code = NOT_DECIDED_CODES.find((known) => known === result.code);
        if (!code) throw new Error(result.message);
        return { code, message: result.message };
      },
      close() {},
    };
  }
  const popup = window.open(
    'about:blank',
    'station-analytics-requester-review',
    'popup,width=620,height=760',
  );
  if (!popup) return null;
  try {
    popup.opener = null;
  } catch {
    popup.close();
    return null;
  }
  return {
    async show(_requestId, reviewUrl) {
      popup.location.replace(reviewUrl);
      return undefined;
    },
    close() {
      popup.close();
    },
  };
}
