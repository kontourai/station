import { useToast } from '@kontourai/station-sdk';
import { type RefObject, useEffect, useRef, useState } from 'react';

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
    function clear() {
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
        lastId = undefined;
        setCall(undefined);
        return;
      }
      if (
        !services.includes(next.service) ||
        !next.id ||
        typeof next.id !== 'string' ||
        next.id.length > 100 ||
        lastId === next.id
      )
        return;
      lastId = next.id;
      setCall({ id: next.id, service: next.service });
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

// Keep these prompts on the watching device. Scheduling a Station feed item
// would publish the presence signal to other clients of a shared Station.
export function useCallAlerts(
  prompt: Call | undefined,
  system: boolean,
  heading: RefObject<HTMLElement | null>,
) {
  const { showToast, dismissToast } = useToast();
  const announced = useRef<string | undefined>(undefined);
  useEffect(() => {
    // The companion keeps the same ID across brief gaps in call controls.
    if (!prompt || prompt.id === announced.current) return;
    announced.current = prompt.id;
    let current = true;
    let notification: Notification | undefined;
    function open() {
      if (!current) return;
      heading.current?.scrollIntoView?.({ block: 'center' });
      heading.current?.focus();
      notification?.close();
    }
    const id = showToast({
      message: `Joined a ${prompt.service} call? Record with everyone’s permission.`,
      duration: 15000,
      action: { label: 'Open recorder', onClick: open },
    });
    if (
      system &&
      (document.hidden || !document.hasFocus()) &&
      window.Notification?.permission === 'granted'
    ) {
      try {
        notification = new Notification('Record this meeting?', {
          body: 'Open Meeting Notes in Station to choose your audio sources.',
          tag: 'station-meeting-notes',
        });
        notification.onclick = () => {
          if (!current) return;
          window.focus();
          open();
        };
      } catch {
        // Some browsers expose permission but require a service worker.
      }
    }
    return () => {
      current = false;
      dismissToast(id);
      notification?.close();
    };
  }, [prompt, system, heading, showToast, dismissToast]);
}
