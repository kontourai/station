import {
  grantedPairingScope,
  type PairingScopeContextStore,
  pairingScopeSatisfiesHttpRoute,
  requiredPairingScope,
} from '../../security/pairing-route-scopes.js';
import {
  CONVERSATION_TITLE_MAX_CODE_POINTS,
  hasUnsafeTitleCharacters,
} from '../../services/orchestration/conversation-title.js';

const RENAME_ROUTE = {
  method: 'PATCH',
  path: '/agents/agent/conversations/conversation',
} as const;

/**
 * Whether the caller's own credential reaches the rename route, so a list can
 * say `canRename` by the same rule. The HTTP boundary still decides the
 * request itself; a caller with no pairing scope is not narrowed here.
 */
export function mayReachRenameRoute(c: PairingScopeContextStore): boolean {
  const granted = grantedPairingScope(c);
  if (granted === undefined) return true;
  const required = requiredPairingScope(RENAME_ROUTE.method, RENAME_ROUTE.path);
  return (
    required !== undefined &&
    pairingScopeSatisfiesHttpRoute(granted, required, RENAME_ROUTE)
  );
}

/**
 * The name a rename asks for: `undefined` clears it, so the automatic title
 * shows again. Refused in the words the person sees.
 */
export function requestedConversationName(
  title: string,
): { name: string | undefined } | { error: string } {
  const name = title.trim();
  if (hasUnsafeTitleCharacters(name))
    return { error: 'A chat name must be a single line of plain text.' };
  if ([...name].length > CONVERSATION_TITLE_MAX_CODE_POINTS)
    return {
      error: `A chat name can be at most ${CONVERSATION_TITLE_MAX_CODE_POINTS} characters.`,
    };
  return { name: name || undefined };
}
