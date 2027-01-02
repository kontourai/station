import type {
  AccountSharingChoice,
  AccountSharingSettingView,
} from '@kontourai/station-contracts/local-accounts';

const SHARING_REVIEW_PREFIX = 'station.sharing-review';

function sharingReviewKey(apiBase: string, namespace: string) {
  return JSON.stringify([SHARING_REVIEW_PREFIX, apiBase, namespace]);
}

// The native requester session dies with the app. Save only the proposed
// setting, never a review URL, request ID or permission to send a decision.
export function rememberSharingReview(
  apiBase: string,
  namespace: string,
  choice: AccountSharingChoice,
  expiresAt: number,
) {
  const key = sharingReviewKey(apiBase, namespace);
  const value = JSON.stringify({ choice, expiresAt });
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
  return () => {
    try {
      if (localStorage.getItem(key) === value) localStorage.removeItem(key);
    } catch {
      // A storage failure cannot change the result of the system dialog.
    }
  };
}

export function takeInterruptedSharingDraft(
  apiBase: string,
  namespace: string,
  view: AccountSharingSettingView,
): AccountSharingChoice | undefined {
  const key = sharingReviewKey(apiBase, namespace);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    localStorage.removeItem(key);
    const { choice, expiresAt } = JSON.parse(raw);
    if (
      typeof expiresAt !== 'number' ||
      expiresAt <= Date.now() ||
      view.source !== 'setting' ||
      view.pending?.ready ||
      view.storedUnreadable
    )
      return;
    if (choice.enabled === false) return { enabled: false };
    if (
      choice.enabled === true &&
      view.origins.some(
        (option) =>
          !option.unavailable && option.origin === choice.publicOrigin,
      )
    )
      return { enabled: true, publicOrigin: choice.publicOrigin };
  } catch {
    // Recovery is optional on devices that block local storage.
  }
}
