import {
  CUSTOM_APPEARANCE_SAFE_PARAM,
  CUSTOM_APPEARANCE_SAFE_VALUE,
} from '@kontourai/station-contracts/custom-appearance';

export const CUSTOM_APPEARANCE_CACHE_KEY = 'station-custom-appearance-v1';
export const CUSTOM_APPEARANCE_SAFE_SESSION_KEY =
  'station-custom-appearance-safe';

export function shouldLoadCustomAppearanceBeforeRender(): boolean {
  try {
    return (
      new URLSearchParams(window.location.search).get(
        CUSTOM_APPEARANCE_SAFE_PARAM,
      ) === CUSTOM_APPEARANCE_SAFE_VALUE ||
      !!localStorage.getItem(CUSTOM_APPEARANCE_CACHE_KEY) ||
      sessionStorage.getItem(CUSTOM_APPEARANCE_SAFE_SESSION_KEY) === '1'
    );
  } catch {
    return false;
  }
}
