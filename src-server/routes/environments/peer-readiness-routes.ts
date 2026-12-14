import { Hono } from 'hono';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { PeerCredentialStore } from '../../services/peers/peer-credential-store.js';
import type { PeerReadinessService } from '../../services/peers/peer-readiness-service.js';

/** The sending Station checks its saved direct address, never a caller URL. */
export function createPeerReadinessRoutes(deps: {
  store: Pick<PeerCredentialStore, 'list'>;
  readiness: Pick<PeerReadinessService, 'checkNow'>;
  current: (request: Request) => boolean;
  preview: FeaturePreviewSelector;
}) {
  const app = new Hono();
  app.get('/readiness', async (c) => {
    c.header('Cache-Control', 'no-store');
    const refusal = () => {
      if (!deps.current(c.req.raw))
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
      return c.json({ success: false, error: 'Invalid connection check' }, 400);

    const saved = () =>
      deps.store
        .list()
        .find(
          (entry) =>
            entry.environmentId === id && String(entry.updatedAt) === updatedAt,
        );
    const changed = () =>
      c.json({ success: false, error: 'Saved connection changed' }, 409);
    const peer = saved();
    if (!peer) return changed();
    const pending = deps.readiness.checkNow(peer);
    if (!pending) {
      c.header('Retry-After', '3');
      return c.json(
        { success: false, error: 'Station is checking other connections' },
        429,
      );
    }
    const readiness = await pending;
    const revoked = refusal();
    if (revoked) return revoked;
    if (saved()?.apiBase !== peer.apiBase) return changed();
    return c.json({
      success: true,
      data: {
        environmentId: id,
        apiBase: peer.apiBase,
        updatedAt: peer.updatedAt,
        readiness,
      },
    });
  });
  return app;
}
