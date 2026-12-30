import { isStationNativeShellOrigin } from '@kontourai/station-shared/native-shell-origin';

type ShareUiOriginDecision =
  | { verified: true; origin: string }
  | { verified: false; explanation: string };

const UNSHAREABLE_ORIGIN_EXPLANATION =
  'Sharing is unavailable from this app address. Open Station from a reachable HTTP(S) address before sharing.';

/**
 * The one UI-origin trust decision for answer-share links. This verifies only
 * that the address is a network HTTP(S) origin; it deliberately does not infer
 * a backend, public, LAN, tailnet, or otherwise advertised origin.
 */
export function deriveShareUiOrigin(origin: string): ShareUiOriginDecision {
  if (isStationNativeShellOrigin(origin)) {
    return {
      verified: false,
      explanation: UNSHAREABLE_ORIGIN_EXPLANATION,
    };
  }
  try {
    const parsed = new URL(origin);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.origin === origin
    ) {
      return { verified: true, origin };
    }
  } catch {
    // The same fail-closed explanation covers opaque and malformed origins.
  }
  return {
    verified: false,
    explanation: UNSHAREABLE_ORIGIN_EXPLANATION,
  };
}

/** Only canonical paths for items that can be reopened on this Station. */
export function rowLinkUrl(path: string | null) {
  if (!path || path.endsWith('/.') || path.endsWith('/..')) return null;
  const ui = deriveShareUiOrigin(window.location.origin);
  return ui.verified ? ui.origin + path : null;
}
