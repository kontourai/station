import { hasTauriRuntime, nativePlatformPromise } from './index';

/** The host refused before any decision could take effect. */
export interface ReviewNotDecided {
  code?: string;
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
        if (result.status === 'unsupported') return { message: result.reason };
        // An uncoded failure is not proof that nothing was decided.
        if (!result.code || result.code === 'consent_decision_uncertain')
          throw new Error(result.message);
        return { code: result.code, message: result.message };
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
