import { Hono } from 'hono';
import { requestMayBeAnAgent } from '../../security/coding-authority.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { PeerCredentialStore } from '../../services/peers/peer-credential-store.js';
import type { PeerMachineLoadService } from '../../services/peers/peer-machine-load-service.js';

/**
 * How busy a saved destination's machine is. The caller names a saved
 * connection, never an address, and the credential stays on this Station.
 * People look at this; nothing here chooses where work runs.
 */
export function createPeerMachineLoadRoutes(deps: {
  store: Pick<PeerCredentialStore, 'get'>;
  load: Pick<PeerMachineLoadService, 'read'>;
  current: (request: Request) => boolean;
  preview: FeaturePreviewSelector;
}) {
  const app = new Hono();
  app.get('/machine-load', async (c) => {
    c.header('Cache-Control', 'no-store');
    const refusal = () => {
      if (requestMayBeAnAgent(c.req.raw) || !deps.current(c.req.raw))
        return c.json({ success: false, error: 'Forbidden' }, 403);
      if (!deps.preview.select({ enabled: () => true, disabled: () => false }))
        return c.json(
          new FeaturePreviewDisabledError(
            'station-fleet-dashboard',
            'Station Fleet',
          ).refusal,
          404,
        );
    };
    const denied = refusal();
    if (denied) return denied;
    const query = new URL(c.req.url).searchParams;
    const id = query.get('environmentId');
    const updatedAt = query.get('updatedAt');
    if (!id || !updatedAt || !/^\d+$/.test(updatedAt) || query.size !== 2)
      return c.json({ success: false, error: 'Invalid connection' }, 400);
    const saved = () => {
      const peer = deps.store.get(id);
      return peer && String(peer.updatedAt) === updatedAt ? peer : undefined;
    };
    const changed = () =>
      c.json({ success: false, error: 'Saved connection changed' }, 409);
    const peer = saved();
    if (!peer) return changed();
    const data = await deps.load.read(peer);
    // The sign-in, the preview or the connection may have changed meanwhile.
    const revoked = refusal();
    if (revoked) return revoked;
    if (saved()?.credential !== peer.credential) return changed();
    return c.json({ success: true, data });
  });
  return app;
}
