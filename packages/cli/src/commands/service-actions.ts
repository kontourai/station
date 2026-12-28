/** What `station service` does; `update-home` is the launcher's own. */
const SERVICE_ACTIONS: readonly string[] = [
  'install',
  'start',
  'status',
  'stop',
  'uninstall',
  'run',
  'recover',
  'update-home',
];

/** Before anything is asked or changed: an option alone is no action. */
export function assertServiceAction(action: string | undefined): void {
  if (!SERVICE_ACTIONS.includes(action ?? ''))
    throw new Error(
      'Usage: station service <install|start|status|stop|uninstall|run|recover> [flags]',
    );
}
