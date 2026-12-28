/**
 * The `station environment access <action>` verbs, once.
 *
 * `--help`, the usage error and the parser each used to keep their own list, and
 * the help one fell behind: it omitted the device verbs the usage error and the
 * parser accepted. All three read this list, so a verb the parser accepts is a
 * verb help names.
 */
export const ENVIRONMENT_ACCESS_ACTIONS: ReadonlyArray<{
  action: string;
  usage: string;
  /** Handled on this machine's own Station; `request` pairs with a remote host. */
  local: boolean;
}> = [
  {
    action: 'request',
    usage:
      'station environment access request --api-base=<host-url> [--station=<name>] [--device-name=<name>] [--timeout=<seconds>] [--force]',
    local: false,
  },
  {
    action: 'list',
    usage:
      'station environment access list [--api-base=<loopback-url>|--station=<name>]',
    local: true,
  },
  {
    action: 'approve',
    usage:
      'station environment access approve <request-id> [--number=<six digits> --force] [--scope=<scope,…>] [--my-device|--bind-person|--bind-account|--personal-device] [--api-base=<loopback-url>|--station=<name>]',
    local: true,
  },
  {
    action: 'deny',
    usage:
      'station environment access deny [<request-id-or-offer-id>|--latest] [--force] [--api-base=<loopback-url>|--station=<name>]',
    local: true,
  },
  {
    action: 'devices',
    usage:
      'station environment access devices [--json] [--api-base=<url>|--station=<name>]',
    local: true,
  },
  {
    action: 'scope',
    usage:
      'station environment access scope <device-id|id-prefix|name> (--add=<scope,…>|--remove=<scope,…>|--set=<scope,…>) [--dry-run] [--api-base=<url>|--station=<name>]',
    local: true,
  },
  {
    action: 'scopes',
    usage: 'station environment access scopes [--json]',
    local: true,
  },
  {
    action: 'revoke',
    usage:
      'station environment access revoke <device-id|id-prefix|name> [--force] [--api-base=<url>|--station=<name>]',
    local: true,
  },
  {
    action: 'remove',
    usage:
      'station environment access remove <device-id|id-prefix|name> [--force] [--api-base=<url>|--station=<name>]',
    local: true,
  },
];

/**
 * Which handler owns `station environment access <action>`: the requester-side
 * pairing (`request`) or this Station's own device administration. The parser
 * dispatches through this, so a verb the list names always reaches a handler
 * and a verb it does not name reaches neither.
 */
export function environmentAccessRoute(
  action: string | undefined,
): 'pairing' | 'local' | undefined {
  const entry = ENVIRONMENT_ACCESS_ACTIONS.find(
    (candidate) => candidate.action === action,
  );
  if (!entry) return undefined;
  return entry.local ? 'local' : 'pairing';
}
