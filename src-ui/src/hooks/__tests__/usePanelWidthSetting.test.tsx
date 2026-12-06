/**
 * @vitest-environment jsdom
 */

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const setDeviceSetting = vi.fn();
let stored: {
  projectSidebarWidth: number | null;
  chatInboxWidth: number | null;
};

vi.mock('../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => stored,
  useDeviceSettingsActions: () => ({ setDeviceSetting }),
}));

import { usePanelWidthSetting } from '../usePanelWidthSetting';

beforeEach(() => {
  setDeviceSetting.mockClear();
  stored = { projectSidebarWidth: null, chatInboxWidth: null };
});

describe('usePanelWidthSetting', () => {
  test('with nothing saved the default applies and no width is pinned', () => {
    const { result } = renderHook(() =>
      usePanelWidthSetting('projectSidebarWidth', 216),
    );
    expect(result.current.width).toBeNull();
    expect(result.current.size).toBe(216);
  });

  test('a saved width is the applied width, per key', () => {
    stored = { projectSidebarWidth: 300, chatInboxWidth: 410 };
    const sidebar = renderHook(() =>
      usePanelWidthSetting('projectSidebarWidth', 216),
    );
    const inbox = renderHook(() => usePanelWidthSetting('chatInboxWidth', 345));
    expect(sidebar.result.current.width).toBe(300);
    expect(inbox.result.current.width).toBe(410);
  });

  test('a drag shows its live width without writing the device setting', () => {
    const { result } = renderHook(() =>
      usePanelWidthSetting('projectSidebarWidth', 216),
    );
    act(() => result.current.onResize(250));
    act(() => result.current.onResize(262));
    expect(result.current.width).toBe(262);
    expect(setDeviceSetting).not.toHaveBeenCalled();
  });

  test('committing writes one rounded value to that panel’s own key and ends the live width', () => {
    const { result } = renderHook(() =>
      usePanelWidthSetting('chatInboxWidth', 345),
    );
    act(() => result.current.onResize(401.4));
    act(() => result.current.onCommit(401.4));
    expect(setDeviceSetting).toHaveBeenCalledTimes(1);
    expect(setDeviceSetting).toHaveBeenCalledWith('chatInboxWidth', 401);
    // The live width is released; the store (not a stale local) is the truth.
    expect(result.current.width).toBeNull();
  });

  test('committing the default clears the setting, so a window-relative default keeps following the window', () => {
    stored = { projectSidebarWidth: 300, chatInboxWidth: null };
    const { result } = renderHook(() =>
      usePanelWidthSetting('projectSidebarWidth', 216),
    );
    act(() => result.current.onCommit(216));
    expect(setDeviceSetting).toHaveBeenCalledWith('projectSidebarWidth', null);
  });
});
