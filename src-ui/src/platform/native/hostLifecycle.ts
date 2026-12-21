import { useEffect, useState } from 'react';
import { invokeTauri, listenTauri } from './tauriInvoke';

/**
 * A local Station's lifetime (desktop host lifecycle L3, L4; #6022), read and
 * changed through the native `desktop_lifecycle` command
 * (`src-desktop/src/host_lifecycle.rs`). The native host owns the setting,
 * the device preview, the running-turn confirmation and the hand-over. No
 * path, command line or credential crosses this boundary, and a switch never
 * connects the app to a background service by itself.
 */
export type LifecycleMode = 'app-only' | 'background';

export type LifecycleAction =
  | 'status'
  | 'enable-preview'
  | 'disable-preview'
  | 'switch-background'
  | 'switch-app-only'
  | 'stop-station'
  | 'start-station'
  | 'open-login-items';

export type LifecycleAgentState =
  | 'enabled'
  | 'requires-approval'
  | 'not-registered'
  | 'not-found'
  | 'unsupported'
  | 'failed';

/** `DesktopLifecycleView`, exactly as the native host serializes it. */
export interface DesktopLifecycleView {
  /** "Background Station preview on this device". Off by default. */
  preview: boolean;
  mode: LifecycleMode;
  backgroundOffered: boolean;
  /** Background where offered, else app-only (L4). */
  recommended: LifecycleMode;
  /** Why background is absent, with its remedy. */
  reason: string | null;
  /** The macOS background agent's state, where one applies. */
  agent: LifecycleAgentState | null;
  agentExplanation: string | null;
  /** From the server's running-turn state; null when unreadable. */
  activeTurns: number | null;
  /** An interrupted switch is waiting for recovery. */
  recovering: boolean;
  /**
   * In background mode: whether the background Station holds its home now,
   * from the registry. Null when not applicable or unreadable.
   */
  serviceRunning: boolean | null;
}

const COMMAND = 'desktop_lifecycle';
export const LIFECYCLE_EVENT = 'station://desktop-lifecycle';

const MODES = new Set(['app-only', 'background']);
const AGENTS = new Set([
  'enabled',
  'requires-approval',
  'not-registered',
  'not-found',
  'unsupported',
  'failed',
]);
const optionalString = (value: unknown) =>
  value === null || value === undefined || typeof value === 'string';

export function parseLifecycleView(
  value: unknown,
): DesktopLifecycleView | null {
  if (!value || typeof value !== 'object') return null;
  const view = value as Record<string, unknown>;
  if (
    typeof view.preview !== 'boolean' ||
    !MODES.has(view.mode as string) ||
    typeof view.backgroundOffered !== 'boolean' ||
    !MODES.has(view.recommended as string) ||
    !optionalString(view.reason) ||
    !(view.agent == null || AGENTS.has(view.agent as string)) ||
    !optionalString(view.agentExplanation) ||
    !(
      view.activeTurns == null ||
      (Number.isInteger(view.activeTurns) && (view.activeTurns as number) >= 0)
    ) ||
    typeof view.recovering !== 'boolean' ||
    !(view.serviceRunning == null || typeof view.serviceRunning === 'boolean')
  )
    return null;
  return {
    preview: view.preview,
    mode: view.mode as LifecycleMode,
    backgroundOffered: view.backgroundOffered,
    recommended: view.recommended as LifecycleMode,
    reason: (view.reason as string | null | undefined) ?? null,
    agent: (view.agent as LifecycleAgentState | null | undefined) ?? null,
    agentExplanation:
      (view.agentExplanation as string | null | undefined) ?? null,
    activeTurns: (view.activeTurns as number | null | undefined) ?? null,
    recovering: view.recovering,
    serviceRunning: (view.serviceRunning as boolean | null | undefined) ?? null,
  };
}

/**
 * Null when this app does not manage a local Station's lifetime (another
 * window, or an older shell). A switch that completes restarts the app, so
 * its answer may never arrive. A cancelled confirmation answers with the
 * unchanged view. Refusals reject with the native host's readable message,
 * including a switch whose incoming owner refused and was put back.
 */
export async function desktopLifecycle(
  action: LifecycleAction,
): Promise<DesktopLifecycleView | null> {
  const value = await invokeTauri<unknown>(COMMAND, { action });
  if (value === null || value === undefined) return null;
  const view = parseLifecycleView(value);
  if (!view)
    throw 'Station could not read how long the local Station keeps running.';
  return view;
}

/**
 * The live lifetime view: one status read, then the native event's payloads.
 * `status` only reads and emits nothing; every other native action, and a
 * hand-over that finishes on its own, emits the resulting view. An event is
 * accepted as is and never answered with another read. `null` means not
 * managed here: callers keep today's behavior and show nothing.
 */
export function useHostLifecycle(isDesktop: boolean) {
  const [view, setView] = useState<DesktopLifecycleView | null>(null);
  useEffect(() => {
    if (!isDesktop) return;
    let current = true;
    let stop: (() => void) | undefined;
    void listenTauri<unknown>(LIFECYCLE_EVENT, (payload) => {
      const next = parseLifecycleView(payload);
      if (current && next) setView(next);
    })
      .then((unlisten) => {
        if (current) stop = unlisten;
        else unlisten();
      })
      .catch(() => {});
    desktopLifecycle('status').then(
      (next) => {
        if (current) setView(next);
      },
      () => {
        if (current) setView(null);
      },
    );
    return () => {
      current = false;
      stop?.();
    };
  }, [isDesktop]);
  return { view: isDesktop ? view : null, setView };
}
