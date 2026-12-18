// Runs before first paint without loading the application module graph.
// Keep the precedence aligned with resolveBootTheme and the settings store
// (lib/appearance-cache.ts): the account appearance this device last
// rendered, then the device envelope, then the legacy theme key. With no
// saved light or dark choice the mode is System and follows the device
// (#4407; lib/theme-mode.ts).
(() => {
  const root = document.documentElement;
  const known = (value) =>
    value === 'light' || value === 'dark' || value === 'system';
  let theme = 'system';
  let saved = null;
  try {
    const prior = localStorage.getItem('theme');
    if (prior === 'light' || prior === 'dark') theme = prior;
    try {
      saved = JSON.parse(
        localStorage.getItem('station-device-settings-v1'),
      )?.values;
      if (known(saved?.theme)) theme = saved.theme;
    } catch {
      // A malformed envelope still permits the legacy theme preference.
    }
    try {
      // Account preferences never enter the envelope, so a signed-in
      // person's appearance is known here only from what was last rendered.
      // A device-sourced cache is ignored: the envelope above is its source.
      const cached = JSON.parse(localStorage.getItem('station-appearance-v1'));
      if (
        cached?.version === 1 &&
        cached.source === 'account' &&
        known(cached.theme)
      ) {
        theme = cached.theme;
        saved = cached;
      }
    } catch {
      // A malformed cache is no cache.
    }
  } catch {
    // Storage can be unavailable in a WebView; retain Station's default.
  }
  if (theme === 'system') {
    try {
      theme = window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
    } catch {
      theme = 'dark';
    }
  }
  root.dataset.theme = theme;
  // Density and motion (#4692), from the same source as the mode and resolved
  // like lib/display-preferences.ts: anything but `compact` is Comfortable,
  // unknown motion choices follow the device.
  root.dataset.density =
    saved?.density === 'compact' ? 'compact' : 'comfortable';
  if (saved?.motion === 'reduce' || saved?.motion === 'expressive')
    root.dataset.motion = saved.motion;

  // Text size and the two fonts (lib/font-preferences.ts). Per-device choices,
  // so they come from the device envelope only: the account cache never holds
  // them. Resolved exactly like that module (the startup-theme test runs both
  // over the same inputs): nothing is set for a default, a size is used only
  // when it is a whole percent from 85 to 130 (the registry's rule, so the
  // settings store agrees and nothing flashes), and a custom family is applied
  // only when it passes the same character check, so no stored value can leave
  // the quoted string.
  try {
    const device = JSON.parse(
      localStorage.getItem('station-device-settings-v1'),
    )?.values;
    const percent = device?.textSize;
    if (
      typeof percent === 'number' &&
      Number.isInteger(percent) &&
      percent >= 85 &&
      percent <= 130 &&
      percent !== 100
    )
      root.style.setProperty('--st-font-scale', String(percent / 100));
    // Built at run time: an engine without \p{...} escapes skips only the
    // custom families instead of failing the whole script.
    let family = null;
    try {
      // A regex literal with \p{...} is a SyntaxError on an engine without
      // property escapes, and that would fail this whole script (theme and
      // density too). The constructor fails only here, inside the try.
      // biome-ignore lint/complexity/useRegexLiterals: see above.
      family = new RegExp('^[\\p{L}\\p{N}][\\p{L}\\p{N} ._+-]*$', 'u');
    } catch {
      // No custom families on this engine.
    }
    const presets = {
      interface: {
        system:
          'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
        humanist: '"Segoe UI", "Trebuchet MS", Candara, Verdana, sans-serif',
        serif: 'Georgia, "Times New Roman", Times, serif',
      },
      code: {
        system:
          'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
        courier: '"Courier New", Courier, monospace',
      },
    };
    const fallback = {
      interface: 'system-ui, sans-serif',
      code: 'ui-monospace, monospace',
    };
    const applyFont = (role, value, properties) => {
      let stack = null;
      if (typeof value === 'string' && value.startsWith('custom:')) {
        const name = value.slice(7).trim().replace(/ {2,}/g, ' ');
        if (family && name.length > 0 && name.length <= 64 && family.test(name))
          stack = `"${name}", ${fallback[role]}`;
      } else if (typeof value === 'string') {
        // biome-ignore lint/suspicious/noPrototypeBuiltins: Object.hasOwn needs Chrome 93.
        if (Object.prototype.hasOwnProperty.call(presets[role], value))
          stack = presets[role][value];
      }
      if (stack !== null)
        for (const property of properties)
          root.style.setProperty(property, stack);
    };
    applyFont('interface', device?.interfaceFont, [
      '--st-font-ui',
      '--k-font-ui',
    ]);
    applyFont('code', device?.codeFont, ['--st-font-mono', '--k-font-mono']);
  } catch {
    // Without a readable envelope the default sizes and fonts apply.
  }

  // Color theme (docs/decisions/user-color-themes.md): stamp the selection the
  // generated stylesheet keys on, and its page canvas as theme-color, before
  // the stylesheets load (Station adds neither). Resolved like lib/color-theme-selection.ts
  // resolveColorThemeSelection: an unknown family is Station (no attributes),
  // an unknown flavor or accent is the family default. The setting is new, so
  // it has no prior key. The index below is generated from the catalog.
  // BEGIN GENERATED COLOR THEMES (npm run gen:color-themes; do not edit)
  const COLOR_THEMES = JSON.parse(
    '{"catppuccin":{"stylesheet":"/color-themes/catppuccin.css?v=9e587789","light":{"id":"latte","background":"#e6e9ef"},"dark":[{"id":"frappe","background":"#292c3c"},{"id":"macchiato","background":"#1e2030"},{"id":"mocha","background":"#181825"}],"defaultDarkFlavor":"mocha","accents":["rosewater","flamingo","pink","mauve","red","maroon","peach","yellow","green","teal","sky","sapphire","blue","lavender"],"defaultAccent":"mauve"},"rose-pine":{"stylesheet":"/color-themes/rose-pine.css?v=aa86908f","light":{"id":"dawn","background":"#faf4ed"},"dark":[{"id":"main","background":"#191724"},{"id":"moon","background":"#232136"}],"defaultDarkFlavor":"main","accents":["love","gold","rose","pine","foam","iris"],"defaultAccent":"iris"},"gruvbox":{"stylesheet":"/color-themes/gruvbox.css?v=0efbc202","light":{"id":"light","background":"#f2e5bc"},"dark":[{"id":"dark","background":"#1d2021"}],"defaultDarkFlavor":"dark","accents":["red","green","yellow","blue","purple","aqua","orange"],"defaultAccent":"orange"},"nord":{"stylesheet":"/color-themes/nord.css?v=897ff593","light":{"id":"snow-storm","background":"#e5e9f0"},"dark":[{"id":"polar-night","background":"#2e3440"}],"defaultDarkFlavor":"polar-night","accents":["frost","teal","blue","deep-blue","red","orange","yellow","green","purple"],"defaultAccent":"frost"},"tokyo-night":{"stylesheet":"/color-themes/tokyo-night.css?v=cbda371d","light":{"id":"day","background":"#d0d5e3"},"dark":[{"id":"night","background":"#16161e"},{"id":"storm","background":"#1f2335"}],"defaultDarkFlavor":"night","accents":["blue","cyan","teal","green","yellow","orange","red","magenta","purple"],"defaultAccent":"blue"}}',
  );
  // END GENERATED COLOR THEMES
  try {
    // Object.hasOwn is newer than the oldest supported Android WebView
    // (minSdk 24 can run a WebView before Chrome 93).
    const own = (object, key) =>
      // biome-ignore lint/suspicious/noPrototypeBuiltins: Object.hasOwn needs Chrome 93.
      Object.prototype.hasOwnProperty.call(object, key);
    const family = own(COLOR_THEMES, saved?.colorTheme)
      ? COLOR_THEMES[saved.colorTheme]
      : null;
    if (family) {
      const dark =
        family.dark.find((entry) => entry.id === saved.colorThemeFlavor) ||
        family.dark.find((entry) => entry.id === family.defaultDarkFlavor);
      const flavor = dark.id;
      const accent = family.accents.includes(saved.colorThemeAccent)
        ? saved.colorThemeAccent
        : family.defaultAccent;
      root.dataset.colorTheme = saved.colorTheme;
      root.dataset.colorThemeFlavor = flavor;
      root.dataset.colorThemeAccent = accent;
      // The family's own sheet, so default users never download any theme.
      // A script-inserted sheet does not block rendering: the splash paints
      // from the startup subset meanwhile, and main.tsx waits for this one
      // (lib/color-theme-apply.ts whenColorThemeStylesheetSettled) before the
      // app's first render. Its state attribute lets that wait tell a sheet
      // that already loaded or failed from one still loading.
      const sheet = document.createElement('link');
      sheet.rel = 'stylesheet';
      sheet.id = 'station-color-theme';
      sheet.href = family.stylesheet;
      sheet.dataset.colorThemeFamily = saved.colorTheme;
      sheet.onload = () => {
        sheet.dataset.state = 'loaded';
      };
      sheet.onerror = () => {
        sheet.dataset.state = 'failed';
      };
      document.head.append(sheet);
      // Only a named theme tints browser chrome; Station adds no meta, so a
      // default page is unchanged.
      const meta = document.createElement('meta');
      meta.name = 'theme-color';
      meta.setAttribute('data-color-theme-meta', '');
      meta.content =
        theme === 'light' ? family.light.background : dark.background;
      document.head.append(meta);
    }
  } catch {
    // Without a readable selection Station's own colours are the default.
  }

  // The splash mark is per channel, but the native host reports the channel
  // only after the app module graph loads. Each install has its own WebView
  // storage, so the identity this install last reported (written by
  // PlatformProfileContext) picks the mark before first paint. A first
  // launch has none yet and shows the stable mark until the report arrives.
  try {
    const mark = localStorage.getItem('station-startup-mark');
    if (mark === 'dev' || mark === 'nightly') root.dataset.startupMark = mark;
  } catch {
    // Without storage the stable mark is the honest default.
  }
})();
