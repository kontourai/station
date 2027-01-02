import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../Button';
import './CompanionPane.css';

function companionAddress(apiBase: string, port: number, name: string) {
  try {
    const base = new URL(apiBase);
    if (
      base.protocol !== 'https:' ||
      base.username ||
      base.password ||
      base.pathname !== '/' ||
      base.search ||
      base.hash ||
      !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(base.hostname) ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      Number(base.port) === port
    )
      return null;
    const url = new URL('/station', base);
    url.port = String(port);
    url.searchParams.set('client_id', `${name}-station`);
    url.searchParams.set('origin', 'tauri://localhost');
    return url;
  } catch {
    return null;
  }
}

// This is a cross-origin site, outside the plugin bundle runtime. The only
// inbound message is a load acknowledgement. No shell capability goes back.
export function CompanionPane({
  apiBase,
  name,
  port,
  authorize,
}: {
  apiBase: string;
  name: string;
  port: number;
  authorize: () => boolean;
}) {
  const url = companionAddress(apiBase, port, name);
  const [state, set] = useState<'closed' | 'opening' | 'open' | 'failed'>(
    'closed',
  );
  const frame = useRef<HTMLIFrameElement>(null);
  const origin = url?.origin;
  // A WindowProxy survives navigation. Bind each reply to the latest load,
  // including when a previous document's message is still in flight.
  const currentLoad = useRef(0);
  const [loadId, setLoadId] = useState(0);
  useLayoutEffect(() => {
    if (state !== 'opening') return;
    const timeout = setTimeout(() => {
      if (!loadId || currentLoad.current === loadId) set('failed');
    }, 15000);
    return () => clearTimeout(timeout);
  }, [state, loadId]);
  useLayoutEffect(() => {
    if ((state !== 'opening' && state !== 'open') || !loadId || !origin) return;
    let missed = 0;
    function reset() {
      missed = 0;
    }
    function ready(event: MessageEvent) {
      if (
        frame.current &&
        event.source === frame.current.contentWindow &&
        event.origin === origin &&
        event.data?.type === 'station-companion-ready' &&
        event.data.loadId === loadId &&
        currentLoad.current === loadId &&
        authorize()
      ) {
        reset();
        if (state === 'opening') set('open');
      }
    }
    const check = () => {
      if (!authorize() || currentLoad.current !== loadId) return;
      frame.current?.contentWindow?.postMessage(
        { type: 'station-companion-check', loadId },
        origin,
      );
    };
    window.addEventListener('message', ready);
    if (state === 'opening') {
      check();
      return () => window.removeEventListener('message', ready);
    }
    // A navigation can paint a different site and never finish loading.
    // Hide on silence, keeping the same frame for a busy app to recover.
    document.addEventListener('visibilitychange', reset);
    const timer = setInterval(() => {
      if (document.hidden) return reset();
      if (missed >= 2) return set('opening');
      missed += 1;
      check();
    }, 1000);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', reset);
      window.removeEventListener('message', ready);
    };
  }, [state, origin, authorize, loadId]);
  if (!url)
    return (
      <p className="companion-pane-message">
        Connect to this Station over Tailscale HTTPS to open the app.
      </p>
    );
  if (!authorize())
    return (
      <p className="companion-pane-message">
        Reopen the app from your current Station.
      </p>
    );
  const showing = state === 'opening' || state === 'open';
  return (
    <section className="companion-pane">
      {showing ? (
        <>
          <div className="companion-pane-bar">
            <span>{url.host}</span>
            <Button onClick={() => set('closed')}>Close app</Button>
          </div>
          {state === 'opening' && (
            <p className="companion-pane-message" role="status">
              Connecting…
            </p>
          )}
          <iframe
            ref={frame}
            onLoad={(event) => {
              const element = event.currentTarget;
              element.hidden = true;
              const id = ++currentLoad.current;
              setLoadId(id);
              set('opening');
            }}
            title={name}
            hidden={state !== 'open'}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-same-origin allow-forms"
            src={url.href}
          />
        </>
      ) : (
        <div className="companion-pane-message">
          <strong>{name}</strong>
          <span>{url.origin}</span>
          <p>
            {state === 'failed'
              ? 'Check that the app is running and your device is on Tailscale.'
              : 'Open this private site only if you trust it. The app manages its own sign-in.'}
          </p>
          <Button
            variant="primary"
            onClick={() => {
              if (authorize()) {
                setLoadId(0);
                set('opening');
              }
            }}
          >
            {state === 'failed' ? 'Try again' : 'Open app'}
          </Button>
        </div>
      )}
    </section>
  );
}
