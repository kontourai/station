/**
 * Browser page for the hidden-tab connection fixture (#6937): the real
 * `fetchSSE` and the real release policy, over the browser's own HTTP/1.1
 * connection pool. Bundled by the fixture test, never by the app.
 *
 * Query: `task=1` adds the second stream a Task page holds. `release=0` leaves
 * the policy out, which is how Station behaved before. `early=1` starts as the
 * app does, where the rules load after the first view.
 */
import { fetchSSE } from '@kontourai/station-sdk';
import { getSseRelease } from '@kontourai/station-sdk/client';
import { startHiddenTabRules } from '../../hiddenTabRules';
import { installHiddenTabStreamRelease } from '../../hiddenTabStreams';

declare global {
  interface Window {
    received: string[];
    send(path: string): Promise<number>;
    /** Whether this tab's streams may run now. */
    connected(): boolean;
  }
}

const query = new URLSearchParams(location.search);
window.received = [];
window.connected = () => getSseRelease() !== 'all';
window.send = async (path) =>
  (await fetch(path, { method: 'POST', body: '{}' })).status;

if (query.get('early')) installHiddenTabStreamRelease();
else if (query.get('release') !== '0') startHiddenTabRules(() => false);
const open = (path: string, primary: boolean) =>
  fetchSSE(`${location.origin}${path}`, {
    primary,
    onMessage: ({ data }) => {
      window.received.push(data);
    },
  });
open('/events/main', true);
if (query.get('task')) open('/events/task', false);
