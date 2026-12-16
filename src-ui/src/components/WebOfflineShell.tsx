import { useEffect, useState } from 'react';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { Button } from './Button';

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
      if (controlled) setUpdateReady(true);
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
        <Button onClick={() => window.location.reload()}>
          Reload to update
        </Button>
      </aside>
    )
  );
}
