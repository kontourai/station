import { useEffect, useRef, useState } from 'react';
import { usePlatformProfile } from '../PlatformProfileContext';
import type * as DesktopWindow from './desktopWindow';
import './WindowsCaption.css';

type CaptionWindow = ReturnType<typeof DesktopWindow.getCaptionWindow>;

export function WindowsDesktopCaption() {
  const { isDesktop, isTauri, target } = usePlatformProfile();
  return isDesktop && isTauri && target === 'windows' ? (
    <WindowsCaption />
  ) : null;
}

export function WindowsCaption() {
  const [desktop, setDesktop] = useState<typeof DesktopWindow | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [pointer, setPointer] = useState<'idle' | 'hover' | 'pressed'>('idle');
  const maximizeButton = useRef<HTMLButtonElement>(null);
  const captionWindow = useRef<CaptionWindow | null>(null);
  const publishNativeBounds = useRef<((scaleFactor?: number) => void) | null>(
    null,
  );

  useEffect(() => {
    let stopped = false;
    let generation = 0;
    const cleanups: (() => void)[] = [];
    void import('./desktopWindow')
      .then(async (module) => {
        if (stopped) return;
        const current = module.getCaptionWindow();
        captionWindow.current = current;

        async function readState() {
          const request = ++generation;
          const [isMaximized, isFullscreen] = await Promise.all([
            current.isMaximized(),
            current.isFullscreen(),
          ]);
          if (stopped || request !== generation) return;
          setMaximized(isMaximized);
          setFullscreen(isFullscreen || Boolean(document.fullscreenElement));
        }

        const refresh = () => void readState().catch(console.error);
        const subscriptions = await Promise.allSettled([
          current.onResized(() => {
            publishNativeBounds.current?.();
            refresh();
          }),
          current.onScaleChanged(({ payload }) => {
            publishNativeBounds.current?.(payload.scaleFactor);
            refresh();
          }),
        ]);
        for (const subscription of subscriptions) {
          if (subscription.status === 'rejected') {
            console.error(subscription.reason);
          } else if (stopped) {
            subscription.value();
          } else {
            cleanups.push(subscription.value);
          }
        }
        if (stopped) return;
        document.addEventListener('fullscreenchange', refresh);
        cleanups.push(() =>
          document.removeEventListener('fullscreenchange', refresh),
        );
        await readState();

        const unlisten = await module.listenForMaximizeHitTarget((state) => {
          setPointer(state === 'activate' ? 'hover' : state);
          if (state === 'activate') {
            void current
              .toggleMaximize()
              .catch((error: unknown) => console.error(error));
          }
        });
        if (stopped) {
          unlisten();
          return;
        }
        cleanups.push(unlisten);
        setDesktop(module);
      })
      .catch((error: unknown) => console.error(error));

    return () => {
      stopped = true;
      captionWindow.current = null;
      for (const cleanup of cleanups) cleanup();
    };
  }, []);

  useEffect(() => {
    const button = maximizeButton.current;
    if (!desktop || !button || fullscreen) return;
    const publish = (scaleFactor?: number) =>
      void desktop
        .setMaximizeHitTarget(button, scaleFactor)
        .catch((error: unknown) => console.error(error));
    publishNativeBounds.current = publish;
    const refresh = () => publish();
    const observer = new ResizeObserver(refresh);
    observer.observe(button);
    window.addEventListener('resize', refresh);
    refresh();
    return () => {
      publishNativeBounds.current = null;
      observer.disconnect();
      window.removeEventListener('resize', refresh);
      void desktop
        .setMaximizeHitTarget(null)
        .catch((error: unknown) => console.error(error));
    };
  }, [desktop, fullscreen]);

  if (fullscreen) return null;
  const maximizeAction = maximized ? 'Restore' : 'Maximize';
  return (
    <>
      <div className="windows-caption-drag-strip" data-tauri-drag-region />
      <div className="windows-caption">
        <button
          type="button"
          aria-label="Minimize"
          onClick={() =>
            void captionWindow.current?.minimize().catch(console.error)
          }
        >
          <CaptionGlyph path="M3 8h10" />
        </button>
        <button
          ref={maximizeButton}
          type="button"
          aria-label={maximizeAction}
          data-native-pointer={pointer}
          onClick={() =>
            void captionWindow.current?.toggleMaximize().catch(console.error)
          }
        >
          <CaptionGlyph
            path={maximized ? 'M6 6V3h7v7h-3M3 6h7v7H3z' : 'M3 3h10v10H3z'}
          />
        </button>
        <button
          type="button"
          aria-label="Close"
          className="windows-caption__close"
          onClick={() =>
            void captionWindow.current?.close().catch(console.error)
          }
        >
          <CaptionGlyph path="m3 3 10 10m0-10L3 13" />
        </button>
      </div>
    </>
  );
}

function CaptionGlyph({ path }: { path: string }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
      <path d={path} fill="none" stroke="currentColor" />
    </svg>
  );
}
