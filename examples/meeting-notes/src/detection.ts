import { useEffect, useState } from 'react';

const services = [
  'Google Meet',
  'Zoom',
  'Teams',
  'Slack',
  'FaceTime',
  'Webex',
  'Discord',
];
export interface Call {
  id: string;
  service: string;
}

// The companion reports hints only. A page event must never grant capture,
// trigger a provider call, or supply a URL, a meeting title or participant data.
export function useCallDetection(watch: boolean) {
  const [call, setCall] = useState<Call>();
  const [connected, setConnected] = useState(false);
  const [native, setNative] = useState(false);
  useEffect(() => {
    if (!watch) return;
    let lastId: string | undefined;
    let expiry: ReturnType<typeof setTimeout>;
    let notification: Notification | undefined;
    function clear() {
      notification?.close();
      setCall(undefined);
      lastId = undefined;
      setConnected(false);
      setNative(false);
    }
    function receive(event: Event) {
      const message = (event as CustomEvent).detail;
      if (!message || typeof message !== 'object') return;
      clearTimeout(expiry);
      expiry = setTimeout(clear, 45_000);
      setConnected(true);
      setNative(message.native === true);
      const next = message.call;
      if (!next) {
        notification?.close();
        lastId = undefined;
        setCall(undefined);
        return;
      }
      if (
        !services.includes(next.service) ||
        typeof next.id !== 'string' ||
        next.id.length > 100 ||
        lastId === next.id
      )
        return;
      lastId = next.id;
      setCall({ id: next.id, service: next.service });
      notification?.close();
      if (document.hidden && window.Notification?.permission === 'granted') {
        try {
          notification = new Notification(`${next.service} call detected`, {
            body: 'Open Meeting Notes to choose what to record.',
            tag: 'station-call',
          });
          notification.onclick = () => window.focus();
        } catch {
          /* The in-pane prompt remains available. */
        }
      }
    }
    window.addEventListener('station:meeting', receive);
    return () => {
      clearTimeout(expiry);
      window.removeEventListener('station:meeting', receive);
      window.dispatchEvent(new Event('station:meetings-off'));
      clear();
    };
  }, [watch]);
  return { call, connected, native };
}
