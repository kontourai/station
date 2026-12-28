/**
 * How often somebody signed in or out on each paired device, since this
 * Station started.
 *
 * A device of the owner's is the owner's until somebody signs in with their
 * account there. A request notes the count as it arrives; once the count has
 * moved, whoever that request was admitted as is no longer the one at the
 * device, and everything it left open ends at its next check. Whoever is
 * there now asks again and is decided afresh.
 *
 * In memory only: what a restart forgets is what a restart closed.
 */
const moves = new Map<string, number>();

/** Call once the sign-in or sign-out holds, and before it is answered. */
export function devicePersonChanged(deviceId: string): void {
  moves.set(deviceId, devicePersonCount(deviceId) + 1);
}

export function devicePersonCount(deviceId: string): number {
  return moves.get(deviceId) ?? 0;
}

/**
 * Whether an answer signs somebody in or out in the browser that asked: it
 * hands over another value for one of the account's cookies, or takes it
 * away. Renewing a session sends the same value again and changes nobody.
 */
export function changesSignedInAccount(
  request: Request,
  response: Response,
  accountCookies: readonly string[],
): boolean {
  const split = (text: string): [string, string] => {
    const at = text.indexOf('=');
    return at < 0
      ? [text.trim(), '']
      : [text.slice(0, at).trim(), text.slice(at + 1).trim()];
  };
  const sent = new Map(
    (request.headers.get('cookie') ?? '').split(';').map(split),
  );
  return response.headers.getSetCookie().some((line) => {
    const [pair = '', ...attributes] = line.split(';');
    const [name, value] = split(pair);
    if (!accountCookies.includes(name)) return false;
    const taken = attributes.some((attribute) =>
      /^\s*max-age=(?:0|-\d+)\s*$/i.test(attribute),
    );
    return (taken ? '' : value) !== (sent.get(name) ?? '');
  });
}
