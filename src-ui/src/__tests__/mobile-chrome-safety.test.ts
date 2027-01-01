import { describe, expect, it } from 'vitest';
import {
  isDockOwnedViewType,
  isMobileDockFullscreen,
} from '../components/chat-dock/mobile-chrome';

describe('mobile chat chrome has one header owner', () => {
  it('treats every maximized mobile dock as the same bottom sheet', () => {
    expect(
      isMobileDockFullscreen({
        isMobile: true,
        isDockOpen: true,
        isDockMaximized: true,
        isDockOwnedView: true,
      }),
    ).toBe(true);
    expect(
      isMobileDockFullscreen({
        isMobile: true,
        isDockOpen: false,
        isDockMaximized: true,
        isDockOwnedView: true,
      }),
    ).toBe(false);
  });

  it('keeps the toolbar for a visible layout despite stale dock maximization', () => {
    expect(
      isMobileDockFullscreen({
        isMobile: true,
        isDockOpen: true,
        isDockMaximized: true,
        isDockOwnedView: false,
      }),
    ).toBe(false);
  });
});

describe('dock-owned view classification (#2636, station#4460)', () => {
  it('layout and workspace-pane views are never dock-owned; others are', () => {
    expect(isDockOwnedViewType('layout')).toBe(false);
    expect(isDockOwnedViewType('workspace-pane')).toBe(false);
    expect(isDockOwnedViewType('home')).toBe(true);
    expect(isDockOwnedViewType('settings')).toBe(true);
    expect(isDockOwnedViewType('activity')).toBe(true);
  });
});
