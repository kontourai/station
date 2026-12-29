import { startStartupAnimation } from './startup-animation';

const surface = globalThis.document?.querySelector<HTMLElement>(
  '#root .station-startup',
);
const root = globalThis.document?.getElementById('root');
const frame = surface ? document.createElement('dialog') : undefined;
const pending = new Map<symbol, string>();
const completionListeners = new Set<() => void>();
const FADE_MS = 150;
let mounted = false;
let visible = false;
let painted = false;
// The animation's own files did not arrive: the still mark stands in for it.
let still = false;
let elapsed = 0;
let leaving = false;
let fadeTimer: number | undefined;
let stopAnimation: (() => void) | undefined;
let recoveryObserver: MutationObserver | undefined;
let motionObserver: MutationObserver | undefined;

function finish() {
  if (!surface?.isConnected) return;
  window.clearTimeout(fadeTimer);
  stopAnimation?.();
  stopAnimation = undefined;
  frame?.close();
  frame?.remove();
  pending.clear();
  if (root) {
    root.inert = false;
    root.removeAttribute('aria-hidden');
  }
  document.removeEventListener('visibilitychange', reconsider);
  motion?.removeEventListener('change', reconsider);
  motionObserver?.disconnect();
  recoveryObserver?.disconnect();
  for (const listener of completionListeners) listener();
  completionListeners.clear();
}

const motion = surface
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : undefined;

function reconsider() {
  if (!surface?.isConnected || !mounted || pending.size > 0) return;
  if (
    still ||
    !painted ||
    !visible ||
    document.hidden ||
    motion?.matches ||
    document.documentElement.dataset.motion === 'reduce'
  ) {
    finish();
    return;
  }
  if (elapsed < 950 || leaving) return;
  leaving = true;
  surface.style.setProperty('--startup-fade', `${FADE_MS}ms`);
  surface.classList.add('station-startup--leaving');
  fadeTimer = window.setTimeout(finish, FADE_MS);
}

/** A cold launch is over once the committed tree has no startup waits. */
export function commitInitialStartup() {
  mounted = true;
  queueMicrotask(reconsider);
}

export function retainInitialStartup(message: string) {
  if (!surface?.isConnected) return;
  if (leaving) {
    window.clearTimeout(fadeTimer);
    leaving = false;
    surface.classList.remove('station-startup--leaving');
  }
  const key = Symbol();
  pending.set(key, message);
  let label = surface.querySelector('.station-startup__message');
  if (!label) {
    label = document.createElement('span');
    label.className = 'station-startup__message';
    surface.append(label);
  }
  label.textContent = message;
  surface.setAttribute('aria-label', message);
  return () => {
    pending.delete(key);
    const current = [...pending.values()].at(-1);
    if (current) {
      label.textContent = current;
      surface.setAttribute('aria-label', current);
    } else {
      label.remove();
      surface.setAttribute('aria-label', 'Station');
    }
    queueMicrotask(reconsider);
  };
}

export function allowInitialStartupAnimation() {
  visible = true;
}

let preparingStation: string | undefined;

/**
 * What the Station being prepared is doing, by name ("Connecting to Kontour"),
 * so a later preparing stage (`StartupScreen`) keeps saying which Station it
 * is preparing. Display only: it is never read to decide anything.
 */
export function rememberPreparingStation(title: string) {
  preparingStation = title;
}

export function preparingStationTitle(): string | undefined {
  return preparingStation;
}

export function initialStartupIsActive() {
  return surface?.isConnected === true;
}

/** Retain initial focus intent while the launch dialog makes the app inert. */
export function afterInitialStartup(listener: () => void) {
  completionListeners.add(listener);
  return () => {
    completionListeners.delete(listener);
  };
}

/** Recovery must never wait for branding or an animation asset. */
export function dismissInitialStartup() {
  finish();
}

if (surface && root) {
  // React replaces the root's children; the one launch presentation survives
  // those bootstrap handoffs and fades over the committed application.
  frame!.className = 'station-startup-frame';
  frame!.setAttribute('aria-label', 'Starting Station');
  frame!.append(surface);
  document.body.append(frame!);
  // Escape shows the app sooner, once there is one behind this. Browsers close
  // a dialog at the second press whatever the first was told.
  frame!.addEventListener('cancel', (event) => {
    if (mounted) finish();
    else event.preventDefault();
  });
  frame!.addEventListener('close', () => {
    if (surface.isConnected && !mounted) frame!.showModal();
  });
  frame!.showModal();
  root.inert = true;
  root.setAttribute('aria-hidden', 'true');
  const canvas = surface.querySelector<HTMLCanvasElement>('canvas');
  if (canvas) {
    stopAnimation = startStartupAnimation(canvas, {
      isVisible: () => visible && !leaving,
      onFrame(time) {
        painted = true;
        elapsed = time;
        reconsider();
      },
      // Never earlier than the app: the page behind this is still empty.
      onUnavailable() {
        still = true;
        reconsider();
      },
    });
  }
  if (!surface.isConnected) {
    stopAnimation?.();
    stopAnimation = undefined;
  } else {
    document.addEventListener('visibilitychange', reconsider);
    motion?.addEventListener('change', reconsider);
    motionObserver = new MutationObserver(reconsider);
    motionObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-motion'],
    });
    recoveryObserver = new MutationObserver(() => {
      if (root.querySelector('[role="alert"]')) finish();
    });
    recoveryObserver.observe(root, { childList: true, subtree: true });
  }
}
