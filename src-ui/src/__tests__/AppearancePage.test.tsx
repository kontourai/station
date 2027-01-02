/** @vitest-environment jsdom */

import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import { LocaleProvider } from '../i18n/LocaleContext';
import { messageFormatter, UiMessages } from '../i18n/UiMessages';
import {
  bindColorThemeToSettings,
  COLOR_THEME_ACCENT_ATTRIBUTE,
  COLOR_THEME_ATTRIBUTE,
  COLOR_THEME_FLAVOR_ATTRIBUTE,
} from '../lib/color-theme-apply';
import { COLOR_THEME_OPTIONS } from '../lib/color-themes';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { prefersReducedMotion } from '../lib/reduced-motion';
import { AppearancePage, themePreview } from '../pages/AppearancePage';

// The Custom section reads the person's server document through the Station
// connection; this suite covers the device-scope choices above it.
vi.mock('../pages/CustomAppearanceSection', () => ({
  CustomAppearanceSection: () => null,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../hooks/useAppearanceStudioEnabled', () => ({
  useAppearancePreviews: () => ({
    studioEnabled: false,
    notificationInboxEnabled: true,
  }),
}));

/**
 * The Appearance page against the REAL settings store and lane A's real
 * applier (`bindColorThemeToSettings`, the binding `main.tsx` installs), so a
 * choice is proven by the root attributes the stylesheet keys on, not by a
 * spy on a setter.
 */

const root = document.documentElement;
let unbind: () => void = () => {};

/**
 * jsdom fetches no stylesheets, so a test plays the browser's load event for
 * the family sheets the applier is waiting on (lib/color-theme-apply.ts names
 * a new family on the root only once its sheet has settled).
 */
function settleSheets(event: 'load' | 'error' = 'load') {
  act(() => {
    for (const link of document.head.querySelectorAll<HTMLLinkElement>(
      'link[rel="stylesheet"]:not([data-state])',
    ))
      link.dispatchEvent(new Event(event));
  });
}

/** Settle, then let the page's attribute observer (a microtask) re-render. */
async function settleSheetsAndObserve() {
  settleSheets();
  await act(async () => {
    await Promise.resolve();
  });
}

function seed(values: Partial<DeviceSettings>) {
  act(() => {
    deviceSettingsStore.importEnvelope({ version: 1, values });
  });
  settleSheets();
}

function renderPage() {
  return render(
    <KeyboardShortcutsProvider>
      <AppearancePage />
    </KeyboardShortcutsProvider>,
  );
}

function attributes() {
  return {
    theme: root.getAttribute(COLOR_THEME_ATTRIBUTE),
    flavor: root.getAttribute(COLOR_THEME_FLAVOR_ATTRIBUTE),
    accent: root.getAttribute(COLOR_THEME_ACCENT_ATTRIBUTE),
  };
}

const gallery = () => screen.getByRole('radiogroup', { name: 'Color theme' });

beforeEach(() => {
  deviceSettingsStore.importEnvelope({ version: 1, values: {} });
  unbind = bindColorThemeToSettings(root, deviceSettingsStore);
});

afterEach(() => {
  cleanup();
  unbind();
  deviceSettingsStore.importEnvelope({ version: 1, values: {} });
  for (const name of [
    COLOR_THEME_ATTRIBUTE,
    COLOR_THEME_FLAVOR_ATTRIBUTE,
    COLOR_THEME_ACCENT_ATTRIBUTE,
    'data-color-theme-failed',
    'data-density',
    'data-motion',
  ])
    root.removeAttribute(name);
  for (const property of ['--st-font-scale', '--st-font-ui', '--st-font-mono'])
    root.style.removeProperty(property);
  for (const link of document.head.querySelectorAll('link[rel="stylesheet"]'))
    link.remove();
});

describe('Appearance page', () => {
  test('changes the language on this device without enabling Developer tools', async () => {
    const view = render(
      <LocaleProvider>
        <KeyboardShortcutsProvider>
          <AppearancePage />
        </KeyboardShortcutsProvider>
      </LocaleProvider>,
    );
    const picker = screen.getByRole('button', { name: 'Language, English' });
    expect(deviceSettingsStore.get('developerToolsEnabled')).toBe(false);
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    const option = await screen.findByRole('menuitemradio', {
      name: 'العربية',
    });
    expect(option.lang).toBe('ar');
    fireEvent.click(option);
    expect(deviceSettingsStore.get('experimentalLanguage')).toBe('ar');
    const arabic = await screen.findByRole('button', {
      name: 'اللغة, العربية',
    });
    expect(document.documentElement.dir).toBe('rtl');
    fireEvent.click(arabic);
    fireEvent.click(
      await screen.findByRole('menuitemradio', { name: 'English' }),
    );
    expect(document.documentElement.dir).toBe('ltr');
    expect(
      screen.getByRole('button', { name: 'Language, English' }),
    ).toBeTruthy();
    view.unmount();
  });

  test.each(['accent', 'text', 'motion'])(
    'Settings opens the %s control with keyboard focus',
    (section) => {
      const previous = window.location.href;
      try {
        window.history.replaceState({}, '', `/appearance?section=${section}`);
        renderPage();
        const target = document.getElementById(`appearance-${section}`);
        expect(target?.contains(document.activeElement)).toBe(true);
        expect(document.activeElement?.matches('button, input:checked')).toBe(
          true,
        );
      } finally {
        window.history.replaceState({}, '', previous);
      }
    },
  );

  test('translated option labels keep their settings values', () => {
    const words = messageFormatter((source) => `[${source}]`, false);
    render(
      <UiMessages.Provider value={words}>
        <KeyboardShortcutsProvider>
          <AppearancePage />
        </KeyboardShortcutsProvider>
      </UiMessages.Provider>,
    );
    for (const [label, value] of [
      ['Light', 'light'],
      ['Compact', 'compact'],
      ['Reduced', 'reduce'],
      ['Wide', 'wide'],
    ]) {
      const button = screen.getByRole('radio', { name: `[${label}]` });
      expect(button.getAttribute('value')).toBe(value);
      fireEvent.click(button);
      expect((button as HTMLInputElement).checked).toBe(true);
    }
    expect(deviceSettingsStore.getSnapshot().theme).toBe('light');
  });

  test('lists every catalog theme as one radio group, Station selected by default', () => {
    renderPage();
    const radios = within(gallery()).getAllByRole('radio');
    expect(radios.map((radio) => radio.closest('label')?.textContent)).toEqual(
      COLOR_THEME_OPTIONS.map(
        (option) =>
          // Name then the flavor shown in the current (dark) mode.
          `${option.label}${themePreview(option, 'dark', deviceSettingsStore.getSnapshot()).flavorLabel ?? 'Default'}`,
      ),
    );
    // Native radios sharing one name: the browser gives the group one tab
    // stop and arrow-key movement (exercised for real in
    // appearance-page-keyboard.test.ts).
    expect(
      new Set(radios.map((radio) => (radio as HTMLInputElement).name)).size,
    ).toBe(1);
    expect(
      radios.filter((radio) => (radio as HTMLInputElement).checked),
    ).toHaveLength(1);
    expect(screen.getByRole('radio', { name: /^Station/ })).toHaveProperty(
      'checked',
      true,
    );
    expect(attributes()).toEqual({ theme: null, flavor: null, accent: null });
  });

  test('choosing a family applies it at the root with its default flavor and accent', () => {
    seed({ colorThemeFlavor: 'frappe', colorThemeAccent: 'pink' });
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /^Catppuccin/ }));
    settleSheets();

    const settings = deviceSettingsStore.getSnapshot();
    expect(settings.colorTheme).toBe('catppuccin');
    // Stale per-family ids are cleared, so the family's defaults are in force.
    expect(settings.colorThemeFlavor).toBeNull();
    expect(settings.colorThemeAccent).toBeNull();
    expect(attributes()).toEqual({
      theme: 'catppuccin',
      flavor: 'mocha',
      accent: 'mauve',
    });
  });

  test('a dark flavor choice reaches the root and the copy names the light flavor', () => {
    seed({ colorTheme: 'catppuccin' });
    renderPage();
    const flavors = screen.getByRole('radiogroup', { name: 'Dark flavor' });
    expect(
      within(flavors)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['Frappé', 'Macchiato', 'Mocha']);
    expect(
      screen.getByText('Used in dark mode. Light mode uses Latte.'),
    ).toBeTruthy();

    fireEvent.click(within(flavors).getByRole('radio', { name: 'Frappé' }));
    expect(deviceSettingsStore.getSnapshot().colorThemeFlavor).toBe('frappe');
    expect(attributes().flavor).toBe('frappe');
  });

  test.each(['gruvbox', 'nord'] as const)(
    '%s has one dark flavor, so there is no flavor choice',
    (id) => {
      seed({ colorTheme: id });
      renderPage();
      expect(
        screen.queryByRole('radiogroup', { name: 'Dark flavor' }),
      ).toBeNull();
    },
  );

  test('a named accent applies at the root', () => {
    seed({ colorTheme: 'catppuccin' });
    renderPage();
    const accents = screen.getByRole('radiogroup', { name: 'Accent' });
    // Every named accent is a labelled choice, not a bare colour.
    expect(within(accents).getAllByRole('radio')).toHaveLength(14);
    fireEvent.click(within(accents).getByRole('radio', { name: 'Peach' }));
    expect(deviceSettingsStore.getSnapshot().colorThemeAccent).toBe('peach');
    expect(attributes().accent).toBe('peach');
    // The choice is named in text, not only shown as a ring around a colour.
    expect(
      screen.getByText('Buttons, links and focus. Peach is selected.'),
    ).toBeTruthy();
  });

  test('density and answer width show distinct previews while keeping every radio named', () => {
    renderPage();
    for (const [group, choices] of [
      ['Density', ['Comfortable', 'Compact']],
      ['Answer width', ['Narrow', 'Wide', 'Full']],
    ] as const) {
      const controls = within(screen.getByRole('radiogroup', { name: group }));
      const sketches = choices.map((name) => {
        const radio = controls.getByRole('radio', { name });
        const preview = radio
          .closest('label')
          ?.querySelector('svg[aria-hidden="true"]');
        expect(preview).toBeTruthy();
        return preview?.innerHTML;
      });
      expect(new Set(sketches).size).toBe(choices.length);
    }
  });

  test('Density defaults to Comfortable, and Compact applies at the root and survives a reload (#4692)', () => {
    const view = renderPage();
    const density = screen.getByRole('radiogroup', { name: 'Density' });
    const radio = (name: string) =>
      within(screen.getByRole('radiogroup', { name: 'Density' })).getByRole(
        'radio',
        { name },
      ) as HTMLInputElement;
    expect(
      within(density)
        .getAllByRole('radio')
        .map((input) => input.closest('label')?.textContent),
    ).toEqual(['Comfortable', 'Compact']);
    expect(radio('Comfortable').checked).toBe(true);
    expect(deviceSettingsStore.getSnapshot().density).toBe('comfortable');
    expect(root.getAttribute('data-density')).toBe('comfortable');

    fireEvent.click(radio('Compact'));
    expect(deviceSettingsStore.getSnapshot().density).toBe('compact');
    expect(root.getAttribute('data-density')).toBe('compact');
    expect(radio('Compact').checked).toBe(true);
    // Saved where theme is saved: the device envelope (or the account when a
    // person is signed in), not page state.
    expect(
      JSON.parse(localStorage.getItem('station-device-settings-v1')!).values
        .density,
    ).toBe('compact');

    // A reload reads it back from storage.
    view.unmount();
    root.removeAttribute('data-density');
    act(() => deviceSettingsStore.reloadFromStorage());
    renderPage();
    expect(root.getAttribute('data-density')).toBe('compact');
    expect(radio('Compact').checked).toBe(true);

    fireEvent.click(radio('Comfortable'));
    expect(root.getAttribute('data-density')).toBe('comfortable');
  });

  test('Motion Reduced marks the root and reduces script-driven motion; System clears it (#4692)', () => {
    renderPage();
    const motion = screen.getByRole('radiogroup', { name: 'Motion' });
    const radio = (name: string) =>
      within(motion).getByRole('radio', { name }) as HTMLInputElement;
    expect(radio('System').checked).toBe(true);
    expect(root.hasAttribute('data-motion')).toBe(false);
    expect(prefersReducedMotion()).toBe(false);

    fireEvent.click(radio('Expressive'));
    expect(deviceSettingsStore.getSnapshot().motion).toBe('expressive');
    expect(root.getAttribute('data-motion')).toBe('expressive');
    expect(prefersReducedMotion()).toBe(false);

    fireEvent.click(radio('Reduced'));
    expect(deviceSettingsStore.getSnapshot().motion).toBe('reduce');
    expect(root.getAttribute('data-motion')).toBe('reduce');
    expect(prefersReducedMotion()).toBe(true);

    fireEvent.click(radio('System'));
    expect(root.hasAttribute('data-motion')).toBe(false);
    expect(prefersReducedMotion()).toBe(false);
  });

  test('Text size scales at the root, resets, and survives a reload, saved on this device only', () => {
    const view = renderPage();
    const group = () => screen.getByRole('radiogroup', { name: 'Text size' });
    const radio = (name: string) =>
      within(group()).getByRole('radio', { name }) as HTMLInputElement;
    const scale = () => root.style.getPropertyValue('--st-font-scale');
    expect(
      within(group())
        .getAllByRole('radio')
        .map((input) => input.closest('label')?.textContent),
    ).toEqual(['90%', '100%', '110%', '125%']);
    expect(radio('100%').checked).toBe(true);
    expect(scale()).toBe('');
    // Nothing to reset at the default.
    expect(
      screen.queryByRole('button', { name: 'Reset text size' }),
    ).toBeNull();

    fireEvent.click(radio('125%'));
    expect(deviceSettingsStore.getSnapshot().textSize).toBe(125);
    expect(scale()).toBe('1.25');
    expect(radio('125%').checked).toBe(true);
    // The device envelope, which is what the startup script reads.
    expect(
      JSON.parse(localStorage.getItem('station-device-settings-v1')!).values
        .textSize,
    ).toBe(125);

    fireEvent.click(radio('90%'));
    expect(scale()).toBe('0.9');

    // A reload reads it back from storage.
    view.unmount();
    root.style.removeProperty('--st-font-scale');
    act(() => deviceSettingsStore.reloadFromStorage());
    renderPage();
    expect(scale()).toBe('0.9');
    expect(radio('90%').checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Reset text size' }));
    expect(deviceSettingsStore.getSnapshot().textSize).toBe(100);
    expect(scale()).toBe('');
    expect(radio('100%').checked).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Reset text size' }),
    ).toBeNull();
  });

  test('a hand-edited Text size the registry refuses is 100% on the page and the root, as at startup', () => {
    renderPage();
    for (const bad of [112.4, 400, 84, 131, '125', null]) {
      localStorage.setItem(
        'station-device-settings-v1',
        JSON.stringify({ version: 1, values: { textSize: bad } }),
      );
      act(() => deviceSettingsStore.reloadFromStorage());
      // The store keeps what was written; every reader resolves it with
      // resolveTextSize, which is the rule public/startup-theme.js applies
      // before React (font-preferences.test.ts runs both over these inputs).
      expect(root.style.getPropertyValue('--st-font-scale'), String(bad)).toBe(
        '',
      );
      expect(
        (screen.getByRole('radio', { name: '100%' }) as HTMLInputElement)
          .checked,
        String(bad),
      ).toBe(true);
    }
  });

  test('Interface font applies a preset, takes a custom name only when it passes the check, and resets', async () => {
    renderPage();
    const family = () => root.style.getPropertyValue('--st-font-ui');
    const select = () =>
      screen.getByRole('combobox', {
        name: 'Interface font',
      }) as HTMLSelectElement;
    expect(select().value).toBe('default');
    expect([...select().options].map((option) => option.textContent)).toEqual([
      'Station',
      'System',
      'Humanist',
      'Serif',
      'Custom…',
    ]);
    expect(family()).toBe('');

    fireEvent.change(select(), { target: { value: 'serif' } });
    expect(deviceSettingsStore.getSnapshot().interfaceFont).toBe('serif');
    expect(family()).toMatch(/^Georgia/);

    // Custom opens a field; nothing changes until a name is committed.
    fireEvent.change(select(), { target: { value: 'custom' } });
    const field = () =>
      screen.getByRole('textbox', {
        name: 'Interface font family name',
      }) as HTMLInputElement;
    expect(family()).toMatch(/^Georgia/);
    // Choosing Custom… puts the cursor in the new field.
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(field());
    // The select still names the font in force until a valid name is applied.
    expect(select().value).toBe('serif');
    // Leaving the field empty closes it and changes nothing.
    fireEvent.blur(field());
    expect(
      screen.queryByRole('textbox', { name: 'Interface font family name' }),
    ).toBeNull();
    expect(select().value).toBe('serif');
    expect(family()).toMatch(/^Georgia/);
    fireEvent.change(select(), { target: { value: 'custom' } });
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.change(field(), { target: { value: 'Fira Code' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(deviceSettingsStore.getSnapshot().interfaceFont).toBe(
      'custom:Fira Code',
    );
    expect(family()).toBe('"Fira Code", system-ui, sans-serif');
    expect(field().value).toBe('Fira Code');
    expect(select().value).toBe('custom');

    // A name that could leave its quotes is not saved, and the page says what
    // is accepted.
    fireEvent.change(field(), {
      target: { value: 'x"; } body { display: none' },
    });
    expect(screen.getByRole('alert').textContent).toContain('letters, numbers');
    fireEvent.keyDown(field(), { key: 'Enter' });
    fireEvent.blur(field());
    expect(deviceSettingsStore.getSnapshot().interfaceFont).toBe(
      'custom:Fira Code',
    );
    expect(family()).toBe('"Fira Code", system-ui, sans-serif');
    // Escape drops the draft and shows the saved name again.
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field().value).toBe('Fira Code');
    expect(screen.queryByRole('alert')).toBeNull();

    // A valid name commits when the field loses focus too.
    fireEvent.change(field(), { target: { value: 'Source Sans 3' } });
    fireEvent.blur(field());
    expect(family()).toBe('"Source Sans 3", system-ui, sans-serif');

    fireEvent.click(
      screen.getByRole('button', { name: 'Reset interface font' }),
    );
    expect(deviceSettingsStore.getSnapshot().interfaceFont).toBe('default');
    expect(family()).toBe('');
    expect(select().value).toBe('default');
    expect(
      screen.queryByRole('textbox', { name: 'Interface font family name' }),
    ).toBeNull();
  });

  test('Code font is chosen independently of the interface font', () => {
    renderPage();
    fireEvent.change(screen.getByRole('combobox', { name: 'Code font' }), {
      target: { value: 'system' },
    });
    expect(deviceSettingsStore.getSnapshot().codeFont).toBe('system');
    expect(root.style.getPropertyValue('--st-font-mono')).toMatch(
      /^ui-monospace/,
    );
    expect(root.style.getPropertyValue('--st-font-ui')).toBe('');
    expect(deviceSettingsStore.getSnapshot().interfaceFont).toBe('default');
  });

  // A custom hex `accentColor` wins over a theme's accent (lane A's
  // precedence), so a named accent that left it in place would change nothing
  // on screen while the page showed it selected.
  test('choosing a named accent clears a custom accent, and the copy says so first', () => {
    seed({ colorTheme: 'catppuccin', accentColor: '#22c55e' });
    renderPage();
    expect(
      screen.getByText(
        'Your custom accent #22c55e is in use on every theme. Choosing an accent here replaces it.',
      ),
    ).toBeTruthy();
    const accents = screen.getByRole('radiogroup', { name: 'Accent' });
    // Nothing named is in force while the custom accent is.
    expect(
      within(accents)
        .getAllByRole('radio')
        .filter((radio) => (radio as HTMLInputElement).checked),
    ).toHaveLength(0);

    fireEvent.click(within(accents).getByRole('radio', { name: 'Mauve' }));

    const settings = deviceSettingsStore.getSnapshot();
    expect(settings.accentColor).toBeNull();
    expect(settings.colorThemeAccent).toBe('mauve');
    expect(attributes().accent).toBe('mauve');
    expect(
      within(accents).getByRole('radio', { name: 'Mauve' }),
    ).toHaveProperty('checked', true);
    expect(screen.queryByText(/Your custom accent/)).toBeNull();
  });

  test('Station accent presets announce selection, switching and restoration of the default', () => {
    renderPage();
    expect(screen.queryByRole('radiogroup', { name: 'Accent' })).toBeNull();
    expect(screen.getByLabelText('Custom accent color')).toBeTruthy();
    const pink = screen.getByRole('button', { name: 'Accent color #ec4899' });
    const green = screen.getByRole('button', { name: 'Accent color #22c55e' });
    expect(pink.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pink);
    expect(deviceSettingsStore.getSnapshot().accentColor).toBe('#ec4899');
    expect(screen.getAllByRole('button', { pressed: true })).toEqual([pink]);

    fireEvent.click(green);
    expect(deviceSettingsStore.getSnapshot().accentColor).toBe('#22c55e');
    expect(pink.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getAllByRole('button', { pressed: true })).toEqual([green]);

    fireEvent.click(screen.getByRole('button', { name: 'Use default' }));
    expect(deviceSettingsStore.getSnapshot().accentColor).toBeNull();
    expect(green.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { pressed: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use default' })).toBeNull();
  });

  test('the mode control writes the same theme setting and the previews follow it', () => {
    seed({ colorTheme: 'catppuccin' });
    renderPage();
    const mode = screen.getByRole('radiogroup', { name: 'Mode' });
    // #4407: no saved mode is System, which follows the device (dark here:
    // jsdom's device states no preference).
    expect(
      within(mode)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent),
    ).toEqual(['System', 'Light', 'Dark']);
    expect(within(mode).getByRole('radio', { name: 'System' })).toHaveProperty(
      'checked',
      true,
    );
    expect(screen.getByText('Previews show dark mode.')).toBeTruthy();

    fireEvent.click(within(mode).getByRole('radio', { name: 'Light' }));
    expect(deviceSettingsStore.getSnapshot().theme).toBe('light');
    expect(screen.getByText('Previews show light mode.')).toBeTruthy();
    // The selected card now shows Catppuccin's light flavor.
    expect(
      screen.getByRole('radio', { name: /^Catppuccin/ }).closest('label')
        ?.textContent,
    ).toBe('CatppuccinLatte');
    // The dark flavor stays what it was; light mode does not touch it.
    expect(attributes().flavor).toBe('mocha');
  });

  test('#4407: System follows the device, live, and choosing it clears a saved mode', () => {
    const listeners = new Set<() => void>();
    let prefersLight = true;
    const query = {
      get matches() {
        return prefersLight;
      },
      media: '(prefers-color-scheme: light)',
      addEventListener: (_type: string, listener: () => void) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        listeners.delete(listener),
    };
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (media: string) =>
        media === query.media
          ? query
          : {
              matches: false,
              media,
              addEventListener() {},
              removeEventListener() {},
            },
    });
    try {
      // The binder installed in beforeEach read no device preference; this
      // one is what main.tsx installs on a device that has one.
      unbind();
      unbind = bindColorThemeToSettings(root, deviceSettingsStore);
      seed({ theme: 'dark' });
      renderPage();
      const mode = screen.getByRole('radiogroup', { name: 'Mode' });
      expect(root.getAttribute('data-theme')).toBe('dark');

      fireEvent.click(within(mode).getByRole('radio', { name: 'System' }));
      expect(deviceSettingsStore.getSnapshot().theme).toBe('system');
      expect(root.getAttribute('data-theme')).toBe('light');
      expect(screen.getByText('Previews show light mode.')).toBeTruthy();

      // The device switches to dark: the page follows without a reload.
      act(() => {
        prefersLight = false;
        for (const listener of listeners) listener();
      });
      expect(root.getAttribute('data-theme')).toBe('dark');
      expect(screen.getByText('Previews show dark mode.')).toBeTruthy();

      // An explicit choice stops following the device.
      fireEvent.click(within(mode).getByRole('radio', { name: 'Light' }));
      act(() => {
        prefersLight = false;
        for (const listener of listeners) listener();
      });
      expect(root.getAttribute('data-theme')).toBe('light');
    } finally {
      if (original) Object.defineProperty(window, 'matchMedia', original);
      else Reflect.deleteProperty(window, 'matchMedia');
    }
  });
});

// One choice is one write: one store notification on this device and, signed
// in, one account PATCH carrying every key of the choice. Per-key writes would
// publish half a choice (a family with the previous family's accent) and send
// several requests that can land in a different order.
describe('a choice is one write', () => {
  test('signed out: a family and a named accent each notify the store once', () => {
    seed({ colorTheme: 'catppuccin', accentColor: '#22c55e' });
    renderPage();
    let notifications = 0;
    const unsubscribe = deviceSettingsStore.subscribe(() => {
      notifications += 1;
    });
    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Accent' })).getByRole(
        'radio',
        { name: 'Peach' },
      ),
    );
    expect(notifications).toBe(1);
    notifications = 0;
    fireEvent.click(screen.getByRole('radio', { name: /^Nord/ }));
    expect(notifications).toBe(1);
    unsubscribe();
  });

  test('signed in: a family and a named accent each send one account patch with all their keys', () => {
    seed({});
    const patches: Record<string, unknown>[] = [];
    let unbindAccount: () => void = () => {};
    act(() => {
      unbindAccount = deviceSettingsStore.bindAccountPreferences(
        { colorTheme: 'catppuccin', accentColor: '#22c55e' },
        (patch) => patches.push({ ...patch }),
      );
    });
    try {
      renderPage();
      fireEvent.click(
        within(screen.getByRole('radiogroup', { name: 'Accent' })).getByRole(
          'radio',
          { name: 'Peach' },
        ),
      );
      expect(patches).toEqual([
        { colorThemeAccent: 'peach', accentColor: null },
      ]);
      patches.length = 0;
      fireEvent.click(screen.getByRole('radio', { name: /^Nord/ }));
      expect(patches).toEqual([
        { colorTheme: 'nord', colorThemeFlavor: null, colorThemeAccent: null },
      ]);
    } finally {
      act(() => unbindAccount());
    }
  });
});

describe('the ⌘H hint', () => {
  function stubMedia(matching: (query: string) => boolean) {
    window.matchMedia = ((query: string) => ({
      matches: matching(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }
  const original = window.matchMedia;
  afterEach(() => {
    window.matchMedia = original;
  });
  const hint = () => document.querySelector('.appearance__hint');

  test('shows with a fine pointer at a desktop width', () => {
    stubMedia(() => false);
    renderPage();
    expect(hint()?.textContent).toMatch(/switches modes\.$/);
    // #5899: the chord is the shared keycap, not plain text.
    expect(hint()?.querySelector('kbd.keycap')?.textContent).toMatch(
      /^(⌘H|Ctrl\+H)$/,
    );
  });

  test.each([
    ['a touch screen', (q: string) => q === '(pointer: coarse)'],
    ['the phone breakpoint', (q: string) => q.includes('max-width: 768px')],
  ])('is hidden on %s, which has no ⌘H to press', (_label, matching) => {
    stubMedia(matching);
    renderPage();
    expect(hint()).toBeNull();
    // The control itself is still there.
    expect(screen.getByRole('radiogroup', { name: 'Mode' })).toBeTruthy();
  });
});

describe('Appearance page while a theme sheet loads', () => {
  const card = (name: RegExp) =>
    screen.getByRole('radio', { name }).closest('label')!;

  // The choice is recorded at once, but the colours change only when the
  // family's sheet arrives. The card must not claim, with its tick, a look
  // that is not on screen yet.
  test('a chosen family reads as loading, not applied, until its sheet settles', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /^Catppuccin/ }));

    expect(attributes().theme).toBeNull();
    expect(card(/^Catppuccin/).classList.contains('is-loading')).toBe(true);
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinLoading…');
    expect(
      card(/^Catppuccin/).querySelector('.appearance-theme__check'),
    ).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Loading Catppuccin.');

    await settleSheetsAndObserve();
    expect(attributes().theme).toBe('catppuccin');
    expect(card(/^Catppuccin/).classList.contains('is-loading')).toBe(false);
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinMocha');
    expect(
      card(/^Catppuccin/).querySelector('.appearance-theme__check'),
    ).not.toBeNull();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  // The applier drops a sheet that failed and leaves the previous look in
  // force (lib/color-theme-apply.ts). A card waiting on the root to name the
  // theme would then wait forever; it has to say the theme did not load and
  // offer to ask again.
  test('a sheet that fails says so, offers a retry, and the retry applies it', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /^Catppuccin/ }));
    settleSheets('error');
    await settleSheetsAndObserve();

    expect(attributes().theme).toBeNull();
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinNot loaded');
    expect(card(/^Catppuccin/).classList.contains('is-loading')).toBe(false);
    expect(
      card(/^Catppuccin/).querySelector('.appearance-theme__check'),
    ).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(
      "Couldn't load Catppuccin.",
    );
    const notice = screen.getByRole('region', { name: 'Theme not loaded' });
    expect(notice.textContent).toContain("Couldn't load Catppuccin.");
    expect(notice.textContent).toContain(
      'The colors you had stay until it loads.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinLoading…');
    expect(
      screen.queryByRole('region', { name: 'Theme not loaded' }),
    ).toBeNull();

    await settleSheetsAndObserve();
    expect(attributes().theme).toBe('catppuccin');
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinMocha');
    expect(
      screen.queryByRole('region', { name: 'Theme not loaded' }),
    ).toBeNull();
  });

  // The applier's failure contract (lib/color-theme-apply.ts):
  // `data-color-theme-failed` names the family whose latest sheet failed, and
  // is absent while a new request for it is in flight. The card follows it:
  // failed when marked, loading while a retry is on its way, and back to the
  // ordinary state once the theme applies.
  test("the failed state follows the applier's failure marker through retries and a new choice", async () => {
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /^Catppuccin/ }));
    settleSheets('error');
    await settleSheetsAndObserve();
    expect(root.getAttribute('data-color-theme-failed')).toBe('catppuccin');
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinNot loaded');

    // A retry that fails again goes back to failed, not to Loading forever.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(root.getAttribute('data-color-theme-failed')).toBeNull();
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinLoading…');
    settleSheets('error');
    await settleSheetsAndObserve();
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinNot loaded');

    // Choosing another family clears the marker and its failure.
    fireEvent.click(screen.getByRole('radio', { name: /^Nord/ }));
    await settleSheetsAndObserve();
    expect(root.getAttribute('data-color-theme-failed')).toBeNull();
    expect(attributes().theme).toBe('nord');
    expect(
      screen.queryByRole('region', { name: 'Theme not loaded' }),
    ).toBeNull();
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinMocha');
  });

  // A failed theme must stay "Not loaded" through re-applies that do not
  // change the selection — a mode toggle, a save of an unrelated setting —
  // rather than flicker to "Loading…" as each one asks for the sheet again.
  test('a mode toggle and a background save after a failure keep the card on "Not loaded"', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /^Catppuccin/ }));
    settleSheets('error');
    await settleSheetsAndObserve();
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinNot loaded');
    const sheetsInHead = () =>
      document.head.querySelectorAll('link[rel="stylesheet"]').length;
    const before = sheetsInHead();

    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Mode' })).getByRole(
        'radio',
        { name: 'Light' },
      ),
    );
    await act(async () => {
      deviceSettingsStore.set('chatFontSize', 17);
      await Promise.resolve();
    });

    expect(deviceSettingsStore.getSnapshot().theme).toBe('light');
    expect(sheetsInHead()).toBe(before);
    expect(root.getAttribute('data-color-theme-failed')).toBe('catppuccin');
    expect(card(/^Catppuccin/).textContent).toBe('CatppuccinNot loaded');
    expect(
      screen.getByRole('region', { name: 'Theme not loaded' }),
    ).toBeTruthy();
  });

  test('rapid choices end on the last one, whichever sheet settles first', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: /^Catppuccin/ }));
    const first = document.head.querySelector<HTMLLinkElement>(
      'link[rel="stylesheet"]:not([data-state])',
    )!;
    fireEvent.click(screen.getByRole('radio', { name: /^Nord/ }));
    // The superseded sheet arriving late must not win.
    act(() => {
      first.dispatchEvent(new Event('load'));
    });
    expect(attributes().theme).not.toBe('catppuccin');
    await settleSheetsAndObserve();
    expect(attributes()).toEqual({
      theme: 'nord',
      flavor: 'polar-night',
      accent: expect.any(String),
    });
    expect(card(/^Nord/).classList.contains('is-loading')).toBe(false);

    // And back to Station before a family's sheet arrives leaves no theme.
    fireEvent.click(screen.getByRole('radio', { name: /^Tokyo Night/ }));
    fireEvent.click(screen.getByRole('radio', { name: /^Station/ }));
    settleSheets();
    expect(attributes()).toEqual({ theme: null, flavor: null, accent: null });
    expect(
      document.head.querySelectorAll('link[rel="stylesheet"]'),
    ).toHaveLength(0);
  });
});

describe('themePreview', () => {
  const catppuccin = COLOR_THEME_OPTIONS.find((o) => o.id === 'catppuccin')!;
  const station = COLOR_THEME_OPTIONS.find((o) => o.id === 'station')!;
  const base = deviceSettingsStore.getSnapshot();

  test('the selected family shows its chosen flavor and accent', () => {
    const preview = themePreview(catppuccin, 'dark', {
      ...base,
      colorTheme: 'catppuccin',
      colorThemeFlavor: 'frappe',
      colorThemeAccent: 'peach',
    });
    const frappe = catppuccin.flavors.find((f) => f.id === 'frappe')!;
    expect(preview.flavorLabel).toBe('Frappé');
    expect(preview.swatch.background).toBe(frappe.swatch.background);
    expect(preview.swatch.accent).toBe(
      catppuccin.accents.find((a) => a.id === 'peach')!.swatches.frappe,
    );
  });

  test('an unselected family shows its defaults, whatever accent is custom', () => {
    const preview = themePreview(catppuccin, 'light', {
      ...base,
      colorTheme: 'station',
      accentColor: '#22c55e',
    });
    expect(preview.flavorLabel).toBe('Latte');
    expect(preview.swatch).toEqual(catppuccin.preview.light);
  });

  test('the selected card shows a custom accent, because it wins on screen', () => {
    expect(
      themePreview(station, 'dark', { ...base, accentColor: '#22c55e' }).swatch
        .accent,
    ).toBe('#22c55e');
    expect(
      themePreview(catppuccin, 'dark', {
        ...base,
        colorTheme: 'catppuccin',
        accentColor: '#22c55e',
      }).swatch.accent,
    ).toBe('#22c55e');
  });
});
