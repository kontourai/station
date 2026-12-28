import { useEffect, useState } from 'react';
import { reloadStation } from '../lib/reload-station';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { Button } from './Button';

/**
 * After an update the new worker often arrives only once the page has been
 * reloaded, so the page may already run the version the worker belongs to.
 * It does when it carries every file the served page names.
 */
async function runsTheServedVersion() {
  try {
    const response = await fetch('/', { cache: 'no-store' });
    if (!response.ok) return false;
    const served = new DOMParser().parseFromString(
      await response.text(),
      'text/html',
    );
    const files = (page: Document) =>
      Array.from(
        page.querySelectorAll('script[src], link[rel="stylesheet"]'),
        (tag) => tag.getAttribute('src') ?? tag.getAttribute('href'),
      ).filter((file) => file?.startsWith('/assets/'));
    const here = new Set(files(document));
    const named = files(served);
    return named.length > 0 && named.every((file) => here.has(file));
  } catch {
    return false;
  }
}

/** Keep the offline download out of the cold launch request queue. */
export function WebOfflineShell() {
  const profile = usePlatformProfile();
  const [updateReady, setUpdateReady] = useState(false);
  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (profile.isTauri || !worker || !import.meta.env.PROD) return;
    let registration: ServiceWorkerRegistration | undefined;
    let controlled = !!worker.controller;
    const changed = () => {
      if (controlled)
        void runsTheServedVersion().then((same) => {
          if (!same) setUpdateReady(true);
        });
      controlled = true;
    };
    worker.addEventListener('controllerchange', changed);
    const register = () =>
      void worker
        .register('/sw.js', { updateViaCache: 'none' })
        .then((value) => {
          registration = value;
        })
        .catch(() => {});
    const cancel = initialStartupIsActive()
      ? afterInitialStartup(register)
      : register();
    const refresh = () => {
      if (document.visibilityState === 'visible')
        void registration?.update().catch(() => {});
    };
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancel?.();
      document.removeEventListener('visibilitychange', refresh);
      worker.removeEventListener('controllerchange', changed);
    };
  }, [profile.isTauri]);
  return (
    updateReady && (
      <aside className="offline-reading-launcher" role="status">
        <Button onClick={reloadStation}>Reload to update</Button>
      </aside>
    )
  );
}
