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
  useLayoutEffect(() => {
    if (state !== 'opening') return;
    const timeout = setTimeout(() => set('failed'), 15000);
    function ready(event: MessageEvent) {
      if (
        frame.current &&
        event.source === frame.current.contentWindow &&
        event.origin === origin &&
        event.data === 'station-companion-ready' &&
        authorize()
      )
        set('open');
    }
    window.addEventListener('message', ready);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener('message', ready);
    };
  }, [state, origin, authorize]);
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
              if (authorize()) set('opening');
            }}
          >
            {state === 'failed' ? 'Try again' : 'Open app'}
          </Button>
        </div>
      )}
    </section>
  );
}
