/**
 * What the access gate itself asked for. The connect screen also asks once
 * whether this Station has accounts (`InvitedSignIn`), which spends no attempt
 * and decides nothing about this browser.
 */
export function accessRequests(fetchMock: {
  mock: { calls: unknown[][] };
}): string[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter(
      (url) => new URL(url, location.origin).pathname !== '/api/account-auth',
    );
}
