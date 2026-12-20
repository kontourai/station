/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { invokeTauri } from '../tauriInvoke';

vi.mock('../tauriInvoke', () => ({ invokeTauri: vi.fn() }));

const host = window as unknown as Record<string, unknown>;

/** A fresh module, so its last-reported value starts unknown in every test. */
async function citeMenu() {
  vi.resetModules();
  return import('../cite-menu');
}

function installNativeShell({ marker = true } = {}) {
  host.__TAURI_INTERNALS__ = {};
  if (marker) host.__STATION_NATIVE_CITE_MENU__ = 1;
}

afterEach(() => {
  delete host.__TAURI_INTERNALS__;
  delete host.__STATION_NATIVE_CITE_MENU__;
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.mocked(invokeTauri).mockReset();
  vi.mocked(invokeTauri).mockResolvedValue(undefined);
});

describe('the native Cite menu off the mobile shells', () => {
  test('a browser has no native Cite menu, sends nothing and never calls a listener', async () => {
    const cite = await citeMenu();
    expect(cite.hasNativeCiteMenu()).toBe(false);
    cite.setNativeCiteAvailable(true);
    const listener = vi.fn();
    const unsubscribe = cite.subscribeNativeCite(listener);
    window.dispatchEvent(new CustomEvent(cite.NATIVE_CITE_EVENT));
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
    expect(invokeTauri).not.toHaveBeenCalled();
  });

  test('a Tauri shell without the media-intake hook (desktop) is not a Cite host', async () => {
    installNativeShell({ marker: false });
    const cite = await citeMenu();
    expect(cite.hasNativeCiteMenu()).toBe(false);
    cite.setNativeCiteAvailable(true);
    expect(invokeTauri).not.toHaveBeenCalled();
  });

  test('the marker alone, outside a Tauri webview, is not a Cite host', async () => {
    host.__STATION_NATIVE_CITE_MENU__ = 1;
    const cite = await citeMenu();
    expect(cite.hasNativeCiteMenu()).toBe(false);
  });
});

describe('the native Cite menu on a mobile shell', () => {
  test('reports availability to the plugin command, once per change', async () => {
    installNativeShell();
    const cite = await citeMenu();
    expect(cite.hasNativeCiteMenu()).toBe(true);
    cite.setNativeCiteAvailable(true);
    cite.setNativeCiteAvailable(true);
    cite.setNativeCiteAvailable(false);
    cite.setNativeCiteAvailable(false);
    cite.setNativeCiteAvailable(true);
    expect(vi.mocked(invokeTauri).mock.calls).toEqual([
      ['plugin:station-media-intake|set_cite_available', { available: true }],
      ['plugin:station-media-intake|set_cite_available', { available: false }],
      ['plugin:station-media-intake|set_cite_available', { available: true }],
    ]);
  });

  test('a fresh page sends its first report even when it says false', async () => {
    installNativeShell();
    const cite = await citeMenu();
    cite.setNativeCiteAvailable(false);
    expect(invokeTauri).toHaveBeenCalledWith(
      'plugin:station-media-intake|set_cite_available',
      { available: false },
    );
  });

  test('a refused report is sent again rather than deduplicated', async () => {
    installNativeShell();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(invokeTauri).mockRejectedValueOnce(new Error('denied'));
    const cite = await citeMenu();
    cite.setNativeCiteAvailable(true);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    cite.setNativeCiteAvailable(true);
    expect(invokeTauri).toHaveBeenCalledTimes(2);
  });

  test('a tap reaches subscribers while the selection is still live, until they unsubscribe', async () => {
    installNativeShell();
    const cite = await citeMenu();
    const text = document.createElement('p');
    text.textContent = 'A cited passage';
    document.body.append(text);
    window.getSelection()?.selectAllChildren(text);
    const seen: string[] = [];
    const unsubscribe = cite.subscribeNativeCite(() => {
      seen.push(window.getSelection()?.toString() ?? '');
    });
    // Exactly what the Android and iOS shells evaluate on a tap.
    window.dispatchEvent(new CustomEvent('station:native-cite'));
    unsubscribe();
    window.dispatchEvent(new CustomEvent('station:native-cite'));
    expect(seen).toEqual(['A cited passage']);
    text.remove();
  });
});
