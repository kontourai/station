/**
 * @vitest-environment jsdom
 */

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const setDeviceSetting = vi.fn();
let stored: {
  projectSidebarWidth: number | null;
};

vi.mock('../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => stored,
  useDeviceSettingsActions: () => ({ setDeviceSetting }),
}));

import { usePanelWidthSetting } from '../usePanelWidthSetting';

beforeEach(() => {
  setDeviceSetting.mockClear();
  stored = { projectSidebarWidth: null };
});

describe('usePanelWidthSetting', () => {
  test('with nothing saved the default applies and no width is pinned', () => {
    const { result } = renderHook(() => usePanelWidthSetting(216));
    expect(result.current.width).toBeNull();
    expect(result.current.size).toBe(216);
  });

  test('a saved width is applied', () => {
    stored = { projectSidebarWidth: 300 };
    const sidebar = renderHook(() => usePanelWidthSetting(216));
    expect(sidebar.result.current.width).toBe(300);
  });

  test('a drag shows its live width without writing the device setting', () => {
    const { result } = renderHook(() => usePanelWidthSetting(216));
    act(() => result.current.onResize(250));
    act(() => result.current.onResize(262));
    expect(result.current.width).toBe(262);
    expect(setDeviceSetting).not.toHaveBeenCalled();
  });

  test('committing writes one rounded value to the sidebar setting and ends the live width', () => {
    const { result } = renderHook(() => usePanelWidthSetting(216));
    act(() => result.current.onResize(401.4));
    act(() => result.current.onCommit(401.4));
    expect(setDeviceSetting).toHaveBeenCalledTimes(1);
    expect(setDeviceSetting).toHaveBeenCalledWith('projectSidebarWidth', 401);
    // The live width is released; the store (not a stale local) is the truth.
    expect(result.current.width).toBeNull();
  });

  test('committing the default clears the setting, so a window-relative default keeps following the window', () => {
    stored = { projectSidebarWidth: 300 };
    const { result } = renderHook(() => usePanelWidthSetting(216));
    act(() => result.current.onCommit(216));
    expect(setDeviceSetting).toHaveBeenCalledWith('projectSidebarWidth', null);
  });
});
