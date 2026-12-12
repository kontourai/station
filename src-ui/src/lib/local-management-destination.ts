/** Only the three browser destinations issued by the installed tray and CLI. */
export function localManagementDestination(): string | undefined {
  const { pathname, search } = window.location;
  const query = new URLSearchParams(search);
  if (query.get('stationTarget') !== 'local') return;
  if (pathname === '/station' || pathname === '/station/devices')
    return pathname;
  if (
    pathname === '/settings' &&
    query.get('view') === 'system' &&
    query.get('highlight') === 'core-app-updates'
  )
    return '/settings?view=system&highlight=core-app-updates';
}
