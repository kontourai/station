# Station theming

Kontour UI owns its public base tokens, product-theme classes and primitive
styles. Use the [consumer guide](https://github.com/kontourai/ui/blob/main/docs/consumer-guide.md#explorer)
and [explorer manifest](https://github.com/kontourai/ui/blob/main/docs/explorer-manifest.json)
for that package's contract, and its installed public exports for the version
Station actually consumes. Upstream documentation is not proof of Station-wide
adoption.

At the shared package boundary, Station owns only adopter behavior: selecting
public exports and composing them with Station's domain and channel identity.
That rule does not mean every existing Station component already uses a shared
primitive; the current adoption boundary is described below.

## Current cascade

[Station's entry stylesheet](../../src-ui/src/index.css) imports local fonts and
layout/motion tokens, then the package's fonts, base tokens (`tokens.css`) and
React styles. Each part that opens later brings its own styles in its own file.
Core chrome aliases such as `--bg-primary`, `--text-primary`, `--border-primary`
and `--accent-primary` derive from `--k-*`; intermediate text/surface colors use
local mixes. Functional status colors and layout, layer and motion tokens also
remain Station-owned. New UI styles use the shared `--k-*` tokens under the
[canonical design and product-copy rules](https://github.com/kontourai/ui/blob/main/DESIGN.md).
Keep its OPEN decisions unresolved. The aliases above remain useful when
reading existing Station components; this guidance does not claim their
migration is complete.

Station does not currently select a package `theme-console`/`theme-flow`/
`theme-survey`/`theme-surface` class, and it does not load their styles
(`@kontourai/ui/themes.css`). A plugin that uses one
[brings it along](plugins.md#styles). Station consumes the base dark/light skin
and applies local adoption rules. `:root.is-dev-build` and `data-app-channel`
selectors override the brand/contrast pair and the interaction roles
(`--k-action`, `--k-action-contrast`, `--k-focus`), and select channel logo
assets. These are existing Station channel overrides, not new shared product
themes. `--accent-primary` and `--text-on-accent` read the action role. The
installed package defines the roles (equal to the shipped brand), so the
`--k-brand` fallback written beside them does not apply. The focus-visible
outline reads `--k-focus` only where something chose a focus colour: a
white-label theme that sets it for the current mode (the root then carries
`data-brand-focus`) or a Dev or Nightly build. Everywhere else it reads
`--accent-primary`, so a device accent recolours buttons, links and the focus
ring. The package always defines `--k-focus`, which is why the choice is keyed
on that marker instead of on the property being defined.
[branding-role-cascade.test.ts](../../src-ui/src/__tests__/branding-role-cascade.test.ts)
measures the resolved roles and contrast-checks every channel value in a real
browser against the rules a white-label theme must pass, including the brand
as text. The sidebar channel badge and the package `.eyebrow` paint the brand
as text, and Station's mark on its own tool calls paints it as a glyph
(`.tool-call__glyph--station` in `StationToolGlyph.css`); interactive text such as the Readiness and Trust panel links reads
the action role. Where a channel's own hue fails as text in a mode, that mode
uses a nearby shade for the brand and the roles.
[channel-text-contrast.test.tsx](../../src-ui/src/__tests__/channel-text-contrast.test.tsx)
renders those surfaces and measures each text colour against the background it
sits on, including the raised panel rows and the sidebar hover fill.
Do not copy the package's theme or primitive styles into a feature; propose a
shared value upstream when it belongs to the public design system.

## Personal preference and device startup

[startup-theme.js](../../src-ui/public/startup-theme.js) selects the saved
mode before the entry HTML paints, reading the device-settings envelope before
the legacy theme key. The mode is Light, Dark or System; System, the default
when nothing is saved, follows the device's `prefers-color-scheme` (dark when
the browser cannot say or storage is unavailable). Choosing System clears a
saved light or dark choice instead of storing a third value, so an older
client or server reads it as no choice. `data-theme` only ever carries the
resolved `light` or `dark` ([theme-mode.ts](../../src-ui/src/lib/theme-mode.ts)),
and the settings binder re-applies it when the device switches. A signed-in
person's last rendered appearance, cached in
`station-appearance-v1`, wins over both until the account answers. The script
also stamps the named color theme, requests its stylesheet and sets
`theme-color` (see [Named color themes](#named-color-themes)).
[main.tsx](../../src-ui/src/main.tsx) applies the canonical theme, accent and
cached branding before React renders, binds the color theme to the settings
store, and waits for a still-loading color-theme stylesheet before its first
render. The initial HTML and
[StartupScreen](../../src-ui/src/components/StartupScreen.tsx) share the same
startup artwork through platform and authority resolution. One launch presentation
survives React bootstrap handoffs outside the application root. The lightweight
[boot entry](../../src-ui/src/boot.ts) starts painting before it imports the full
app. An app file that did not arrive is waited for with one sentence on the
splash, which stays, with a still mark if its own image is missing. App code that
arrived and failed, or a first render deferred behind a color-theme
stylesheet whose React root cannot be created or rendered, releases animation
and provides a reload action. The initial HTML loads the splash styles, Station fonts
and the kit fonts and tokens. The full app keeps its stylesheet order so mobile
layout overrides continue to win. The
bundle budget still counts the immediately loaded app's static JS/CSS closure
through its Vite manifest, in addition to the visible boot assets. The Models
connection view and Project Settings load their own styles with their route
modules, while shared form controls remain available to the shell.
The mark begins centered,
then moves left while Fraunces reveals `tation`, using the river as the S. The
selected wordmark uses the Original spacing from the reviewed motion study.
Water falls into a track and spreads across it, then remains an indeterminate
activity signal. It does not claim a percentage. If the intro has visibly
started, a ready application finishes the mark/name reveal (950 ms of visible
animation time), then fades through to the app over 150 ms. Readiness never
waits for the water or loading activity to complete a cycle. If the app is
ready before the first animation frame, the intro is skipped.

[startup-animation.ts](../../src-ui/src/lib/startup-animation.ts) keeps the
visible intro time for the one launch presentation, so bootstrap handoffs do
not replay it. Pending
platform setup, shared-Project entry and authority observation supply their own
current stage text. Labels use the same interface font as the workspace and
fade in.
There is no timer-driven sequence of invented loading stages. Reduced motion
uses the completed static lockup and track without waiting or fading. Hidden
documents pause the intro clock. Desktop observation starts the animation only
after the native startup window is admitted; time behind the native cover does
not count. A ready hidden or covered app skips the unseen intro. Native readiness
continues to own window reveal and its Restart/Quit recovery.
Startup failures dismiss branding immediately. While the intro covers the app,
the modal top layer covers dock/dialog stacking and makes body portals inert;
the underlying root is also hidden from assistive technology. Handoff
restores access and removes the animation and observers.
The mobile detail view retains its initial Back-button focus request until
handoff restores interaction; unmounting the view cancels that request.
After launch, connecting to a Station (switching Stations) and its later
preparing stages draw the same mark, animation and stage label in React
([StationPreparingSurface](../../src-ui/src/components/StationPreparingSurface.tsx)),
titled with what the Station is doing by name, such as "Connecting to Kontour".
It plays the intro afresh for that wait; the launch presentation itself is not
recreated. Warm resume of the same document does not recreate it. Route-level
waits still use the state primitives. The imagery remains the committed Station mark, in the install's channel
colours: the host reports the channel only after the app loads, so
[startup-theme.js](../../src-ui/public/startup-theme.js) applies the mark the
install last reported before first paint (a first launch shows the stable
mark until the report arrives); this splash choice
does not finalize the broader Kontour wordmark decision.

The native OS launch surface follows OS appearance; it cannot read the
WebView's saved device preference. iOS stages a centered mark and appearance-aware
background after Tauri init; Android's channel overlay supplies a dark splash
background in night mode, plus a centered native window mark behind the
initially transparent WebView. A different OS and saved app preference can still
produce a background change at that boundary.
[ThemeToggle](../../src-ui/src/components/header/ThemeToggle.tsx) keeps it in
sync with the settings facade. After account verification, the account preference
on this Station replaces the device startup theme. Without a person, the theme
remains local. Different accounts or Stations can have different themes; Project
selection does not change it. See [account preferences](../design/settings-architecture.md#account-preferences-and-device-settings).

The [accent helper](../../src-ui/src/lib/accent-contrast.ts) applies a custom
accent together with its foreground contrast partner and hover treatment.
Use that owner rather than setting only `--accent-primary`; clearing the
preference must clear its companion overrides too. It refuses a value that is
not `#rgb`/`#rrggbb` and clears the override instead. Do not infer legibility
for every tinted background from a foreground-on-solid-accent calculation.

## Named color themes

A person can choose a named palette (Catppuccin, Rosé Pine, Gruvbox, Nord,
Tokyo Night) on top of light and dark; the default `station` sets nothing,
loads no theme stylesheet and renders as above. The
[decision record](../decisions/user-color-themes.md) owns the settings,
compatibility, pre-paint and precedence rules. The
[catalog](../../src-ui/src/lib/color-theme-catalog.ts) is the single source of
every value. After changing it, run `npm run gen:color-themes`: it regenerates
one stylesheet per family under `src-ui/public/color-themes/`, the splash
subset, the runtime index and the index in
[startup-theme.js](../../src-ui/public/startup-theme.js), and
[color-theme-artifacts.test.ts](../../src-ui/src/__tests__/color-theme-artifacts.test.ts)
fails until you do; it also fails if the startup path starts bundling the full
catalog. [color-theme-contrast.test.ts](../../src-ui/src/__tests__/color-theme-contrast.test.ts)
rates every family, flavor and accent;
[color-theme-cascade.test.ts](../../src-ui/src/__tests__/color-theme-cascade.test.ts)
measures, in Chromium, the startup path (including the appearance cache and a
slow family sheet), the live applier, every family and flavor through
`index.css`, Station's unchanged default, and the precedence against channels,
white-label branding, a custom accent and islands. A picker lists
`COLOR_THEME_OPTIONS` from [color-themes.ts](../../src-ui/src/lib/color-themes.ts)
(load it lazily: it carries the full catalog) and writes the `colorTheme`,
`colorThemeFlavor` and `colorThemeAccent` device settings.

The picker is the Appearance page (`/appearance`, opened from the command
palette and from Settings' Theme and Accent color rows): [AppearancePage](../../src-ui/src/pages/AppearancePage.tsx)
holds the System/Light/Dark mode, a gallery of every theme drawn from the catalog
swatches for the current mode, the family's dark flavors, and its named
accents (Station's own presets and custom color when Station is selected).
Choosing a family resets flavor and accent to that family's defaults, and
choosing a named accent clears a custom `accentColor`, which would otherwise
win. A different family's sheet loads first, so until the applier names it
on the root the chosen card reads "Loading…" with no tick. A sheet that fails
leaves the card reading "Not loaded" under a warning with Retry, which
applies the selection once more; rapid choices end on the last one ([AppearancePage.test.tsx](../../src-ui/src/__tests__/AppearancePage.test.tsx),
and with real delayed sheets in
[appearance-page-keyboard.test.ts](../../src-ui/src/__tests__/appearance-page-keyboard.test.ts)).
Settings keeps its Theme and Accent color rows as links to the page, so
their search terms and `highlight=` links still land.

## Density and motion

**Appearance → Layout and motion** includes Density and Motion (#4692).
Like Mode, both are saved on the device or in the signed-in person’s account
preferences, in the same file as the color theme.

- **Density.** Comfortable, the default, sets a 13px body size: `--st-body`,
  which reads the shared kit's `--k-text-sm`. Compact is the kit's 12.5px body; `--st-meta`
  stays 12px, the floor for times, counts and second lines (#4403). Compact
  also tightens the rhythm roles: row padding (`--st-row-y`), control height
  (`--st-control-h`), section gap, card padding and the page gutter.
  [tokens.css](../../src-ui/src/tokens.css) keys all of them on `data-density`
  on the root; Comfortable also applies when the attribute is absent. Only a
  rule that reads a rhythm role changes with it: today that is the shared
  Button, the chip and `StatusChip` heights (32px to 28px for a default
  button), and each screen adopts the row, card and gutter roles as it is
  redone, so most panel spacing is the same in both densities for now. Density
  changes no touch target: `--st-touch` stays 44px and the 44px coarse-pointer
  floors in [responsive UI](responsive-ui.md) are set separately.
- **Motion.** System, the default, follows the device's
  `prefers-reduced-motion`. Reduced sets `data-motion="reduce"`, which applies
  the same motion rules as the device setting. CSS transitions get zero
  duration; keyframe animations retain one near-instant iteration so they
  can settle. [`prefersReducedMotion()`](../../src-ui/src/lib/reduced-motion.ts)
  reports the preference to script-driven motion. Component stylesheets that
  key their own rules directly on the media query still follow only the device.
  The shared kit's `--k-dur*` tokens (from `@kontourai/ui` 1.21) collapse
  under both triggers as well.
  Expressive sets `data-motion="expressive"`. It is offered to everyone and,
  only while the device does not ask for reduced motion, adds the page and
  component transitions
  ([motion](../design/motion.md#expressive-component-transitions)):
  [`applyMotion`](../../src-ui/src/lib/display-preferences.ts) fetches their
  stylesheet and scripts the first time Expressive applies, every rule in it and in
  `app-shell/view-transitions.css` sits inside
  `prefers-reduced-motion: no-preference`, and
  [`prefersExpressiveMotion()`](../../src-ui/src/lib/reduced-motion.ts)
  answers script the same way. With the Notification inbox preview it also
  adds extra feedback on alerts. The setting is saved with the account. No
  choice overrides a device asking for reduced motion.

[startup-theme.js](../../src-ui/public/startup-theme.js) stamps both before
first paint, from the same envelope or account cache as the mode, and
[display-preferences.ts](../../src-ui/src/lib/display-preferences.ts), bound
with the color theme, keeps them following the settings store. Evidence:
[density-tokens.browser.test.tsx](../../src-ui/src/__tests__/density-tokens.browser.test.tsx)
measures the applied sizes and the startup stamp in Chromium;
[AppearancePage.test.tsx](../../src-ui/src/__tests__/AppearancePage.test.tsx)
and [appearance-page-keyboard.test.ts](../../src-ui/src/__tests__/appearance-page-keyboard.test.ts)
cover the controls, keyboard use, 44px hit areas and a reload; the keyboard
suite also chooses Expressive and checks that the device's reduced-motion
request turns its transitions off and back on.

## Text size and fonts

The Appearance page's Text section holds three more choices, saved on the
device only (`scope: 'device'` in the
[device-settings registry](../../packages/contracts/src/device-settings.ts)): no
account file and no server state, so an older server is unaffected.

- **Text size** is a percentage of the type scale (`textSize`, a whole number
  from 85 to 130; the page offers 90, 100, 110 and 125). Any other stored value,
  such as a hand-edited 112.4 or 400, is 100%: the registry refuses it, and
  `resolveTextSize` and the startup script apply the same rule, so the page does
  not paint one size and then settle on another. It is applied as `--st-font-scale` on
  the root, a multiplier every size role reads: `--st-meta` is
  `calc(12px * var(--st-font-scale))`, and `--st-body` reads `--k-text-sm`,
  which is the density's base size times the same multiplier. The splash and the workspace share
  the scaled `--k-text-md` in [fonts.css](../../src-ui/src/fonts.css) so the
  status message keeps its size as the app loads. [tokens.css](../../src-ui/src/tokens.css)
  scales the other kit sizes. Density and Text size
  compose: Compact at 125% is 12.5px times 1.25. `--st-field-floor` (16px,
  the size under which iOS zooms a focused field) is the one size that does
  not scale, and every phone field rule is `max(var(--st-field-floor), <role>)`,
  so a field is never under 16px at any Text size or density; the composer is
  `max(var(--st-field-floor), <chat size>)`. Spacing in `rem` and `px` does not
  scale either; only text does. A chat font size a person set in px reaches
  the message through `scaledPx`
  ([font-preferences.ts](../../src-ui/src/lib/font-preferences.ts)), so it
  scales too, and so does the Appearance studio's own body size
  ([visual-css.ts](../../src-ui/src/lib/custom-appearance/visual-css.ts)): it
  sets `--st-body` and `--k-text-md` (and the transcript) to that size times
  the Text size, and nothing else.

  The #4403 floors (labels at 12px, metadata at 11px) are the design at the
  default size. At the smallest offered step, 90%, the roles scale with it
  (labels 9.9px, meta 10.8px, body 11.7px): a smaller size is the person's own
  request, so the floors are not enforced under a chosen scale. The test that
  holds the default floors is
  [minimum-text-size.test.ts](../../src-ui/src/__tests__/minimum-text-size.test.ts).
- **Interface font** and **Code font** (`interfaceFont`, `codeFont`) are a
  preset id (`default`, a stack of fonts every device has) or `custom:` and a
  family name. Station and kit components share DM Sans for the interface and
  JetBrains Mono for code. [fonts.css](../../src-ui/src/fonts.css) defines
  both stacks through `--k-font-ui` and `--k-font-mono`. The older
  `--font-sans` and `--font-mono` names are aliases. Each stack includes a
  metric-matched local fallback to preserve line height while fonts load.
  Choosing a font sets the matching
  `--st-font-*` and `--k-font-*` properties together. Reset clears the inline
  properties and restores both defaults.
  A custom name is validated, never escaped: letters, digits, spaces
  and `. _ + -`, up to 64 characters, and it is applied inside quotes with a
  generic fallback. Anything else is the default. The terminal view draws on a
  canvas with its own font and is not affected.

[startup-theme.js](../../src-ui/public/startup-theme.js) applies all three before
first paint from the device envelope (the account appearance cache holds
account values only), the same checks as
[font-preferences.ts](../../src-ui/src/lib/font-preferences.ts), and
[bindColorThemeToSettings](../../src-ui/src/lib/color-theme-apply.ts) keeps them
following the settings store. Evidence:
[text-size-fonts.browser.test.tsx](../../src-ui/src/__tests__/text-size-fonts.browser.test.tsx)
measures computed sizes and families on a chat message, a sidebar row, a page
title and code, with Compact on and off, and runs the real startup script;
[text-size-surfaces.browser.test.tsx](../../src-ui/src/__tests__/text-size-surfaces.browser.test.tsx)
mounts the production composer, a chat message row and the shared Button at
390px across 90% and 125% with Compact, and asserts every phone field is at
least 16px;
[font-preferences.test.ts](../../src-ui/src/lib/__tests__/font-preferences.test.ts)
covers the sanitizer.

## Custom appearance

A signed-in person can add their own palette and CSS on top of everything
above, and an agent can propose one for them to preview and keep
([decision](../decisions/custom-appearance.md), [user guide](../user/appearance.md)).
The palette sets `APPEARANCE_ROLE_PROPERTIES` (the same list the color-theme
catalog reads, now owned by the contracts) and an accent per mode, as one
adopted sheet of `!important` values, so it wins over Station's tokens, a
named theme, white-label branding and a device accent for what it sets. The
CSS is an adopted sheet, parsed and walked by
[sanitize-css.ts](../../src-ui/src/lib/custom-appearance/sanitize-css.ts)
before it is adopted, and switched off while any approval or consent surface
is mounted. `main.tsx` applies the last applied copy before the first render,
after the color theme is bound. Custom CSS should select only the stable hooks
in `APPEARANCE_HOOKS`; a component that owns one of them keeps its attribute,
and its suite renders it. A component that shows a decision (a person granting
authority) calls `useDecisionSurface` with an id added to `DECISION_SURFACES`. Contrast is rated
on the palette over the theme with the CSS out of the cascade, so CSS that
sets a background without its text colour is not caught (a restyled button's
disabled label can vanish); the agent guide asks for both.
[custom-appearance.browser.test.ts](../../src-ui/src/__tests__/custom-appearance.browser.test.ts)
measures the guard, the palette over a named theme, suspension, the keep bar
against hostile CSS and the countdown in Chromium.

The [visual sheet](../../src-ui/src/lib/custom-appearance/visual-css.ts)
supports a plain workspace, a validated raster or a built-in scene.
The desktop welcome and new homes share [River valley](../../src-ui/src/components/StationLandscape.tsx).
[Beacon coast and Moonlit dunes](../../src-ui/src/components/StationScenes.tsx)
use the same sky and derive their colors from the same theme tokens. The workspace loads the artwork on demand and keeps
it hidden until the visual sheet enables it. That sheet pauses
with CSS during decisions and is omitted from palette contrast measurements.
The existing free-form CSS sandbox keeps its no-fetch policy and 50,000-character
limit. The studio editor and saved library reuse the protected preview bar;
inline chat actions additionally bind the exact proposal, Session, Station and
current request authority. Proposal references survive event spill and history
excerpts so a restored conversation can still show the exact pending card.


## White-label branding theme

A branding provider's `getTheme()` answer is applied by
[branding-theme.ts](../../src-ui/src/lib/branding-theme.ts) as inline
`--k-brand`, `--k-brand-contrast`, `--k-action`, `--k-action-contrast` and
`--k-focus` on the document element, for the current `data-theme` mode. It is
all or nothing: an unknown key, a non-hex value or a failed contrast check in
either mode keeps the defaults. The check is `validateBrandOverride` from
`@kontourai/ui/contrast`, which rates the brand as text at 4.5:1 on the page,
the panel and the raised panel; Station adds the flat-key input shape and one
stricter text-contrast rule for the action fill. Under a named color theme an
accepted override is rated again on that theme's page, panel and raised panel;
a slot group that fails there (brand and its text, action and its text, or
focus) is not written, so the theme's value shows, and the rejection is logged
with the same prefix. The rating reruns on a mode, theme or channel change.
The raised-panel check came
with `@kontourai/ui` 1.18, so an upgrade can reject a theme that was applied
before: a stored theme whose dark brand is under 4.5:1 on the dark raised panel
`#16202d` (relative luminance from about 0.2155 up to 0.2377, such as
`#9364ff`) now falls back to the defaults whole, including its light-mode
colours. The only signal is a `[branding-theme]` line in the browser console of
whoever opens the app; nothing tells the operator or the provider. A mode that
sets only the brand also gets it as its action role, because the installed
tokens define `--k-action` and would otherwise keep buttons and links on the
shipped colour. `main.tsx` applies the last validated copy from
localStorage before the first render, re-validating it, and
[BrandingThemeBridge](../../src-ui/src/components/BrandingThemeBridge.tsx)
replaces it once the branding query answers. A device accent still sets
`--accent-primary` above the theme's action role. The accepted shape and
thresholds are in [examples/custom-branding](../../examples/custom-branding/README.md).

## Highlighted code, diffs, terminals and frames

Syntax highlighting does not carry its own palette. Chat code blocks, the File
Preview and the diff viewer share one Shiki theme,
[station-syntax-theme.ts](../../src-ui/src/highlight/station-syntax-theme.ts):
github-dark's scope rules with every colour replaced by a Station variable
(`--syntax-*` for tokens and the block surface, `--diff-*` for the diff surface
and its added, removed and modified tones). Highlighted output is therefore the
same in every mode and follows a mode, accent or branding change through the
cascade without re-highlighting. The `@pierre/diffs` viewer renders in a shadow
root, which custom properties cross.

Two consumers cannot read the cascade directly. MCP App and HTML-reply frames
receive resolved token values by message and re-read on
[`observeRootTheme`/`useRootThemeVersion`](../../src-ui/src/lib/root-theme.ts),
which reports changes to `data-theme`, the `data-color-theme*` attributes,
`data-app-channel`, `data-brand-focus`, `class` and the non-geometry inline style
on `<html>`. The SDK terminal view paints a canvas and watches the same inputs
itself; both use the SDK's
[`rootThemeSignature`](../../packages/sdk/src/theme-signature.ts), so neither
re-themes on a geometry-only style write such as the keyboard inset. The terminal's colours are the `--terminal-*` variables, one set
per mode in [index.css](../../src-ui/src/index.css); the light mode has a light
terminal. Monitoring's agent and conversation accents use the `--series-*`
palette.

## Station roles

[tokens.css](../../src-ui/src/tokens.css) holds one layer between the kit's
`--k-*` tokens and the components: the Station roles, `--st-*`. Components read
roles only, and roles read the kit only, so the kit's modes, a colour theme and
the device accent recolour every screen without per-screen work. A role built
from `--k-*` colours is redeclared on every `[data-theme]` scope, because a
`var()`-derived token resolves where it is declared; sizes, rhythm and shape
are declared on `:root` only, so a nested theme scope cannot reset the person's
density.

| Group | Roles |
| --- | --- |
| Type | `--st-display` (40px, an empty-state or error glyph), `--st-hero`, `--st-title`, `--st-lead` (a panel or detail title, 18px), `--st-heading`, `--st-body`, `--st-meta`, `--st-label` (the uppercase label above a live list), `--st-prose` (chat answers and the composer), `--st-mono`, each its size at 100% times `--st-font-scale`; `--st-field-floor` (16px, never scaled); weights `--st-w-regular`, `-medium`, `-strong`; families `--font-sans` and `--font-mono` |
| Rhythm | `--st-space-page`, `--st-space-section`, `--st-space-label`, `--st-row-y`, `--st-row-x`, `--st-card-pad`, `--st-control-h`, `--st-control-h-sm`, `--st-chip-h`, `--st-touch` |
| Surfaces and text | `--st-canvas`, `--st-surface`, `--st-sunken`, `--st-hover`, `--st-selected`, `--st-line`, `--st-line-strong`, `--st-text`, `-muted`, `-faint` |
| Accent | `--st-accent`, `--st-on-accent`, `--st-accent-hover`, `--st-link`, `--st-focus-ring`: the one primary button, keyboard focus, the selected indicator and links, and nothing else |
| State | five tones, `--st-success`, `--st-warning`, `--st-danger`, `--st-info`, `--st-neutral`, each with `-ink`, `-soft` and `-line`; `--st-danger-fill` for a confirmation's confirming button |
| Shape and lift | `--st-radius-control`, `--st-radius-card`, `--st-radius-pill`; `--st-elev-1` (in the page) and `--st-elev-2` (overlays) |

The legacy aliases for the same jobs point at the roles in `index.css`:
`--success-*`, `--error-*`, `--warning-*` and `--health-*` at the five tones,
`--shadow-*` at the two elevations and `--radius-*` at the three radii. The
`--text-*` size names are retired: a stylesheet reads the type role, and
`ui-css-slop` refuses a literal size or family (below). A colour theme moves
the status names through the kit roles it already sets (`--k-positive`,
`--k-caution`, `--k-negative`, `--k-active` and the text ramp), so a rule that
still reads an old status name and a `StatusChip` resolve the same tone under
every theme. The catalog no longer writes a status value of its own. The old
names go when the last reader does; `npm run lint:component-style` already
refuses new readers. New CSS reads `--st-*`; that gate counts the old names,
and `npm run ui-css-slop:ratchet` counts literal weights, radii and shadows
(also inside a `var()` fallback and a `font` shorthand); neither count may rise.
Sizes and families are stricter, because a literal one ignores the Text size,
Interface font and Code font settings: a `px`, `rem` or viewport `font-size`, a
size keyword (`x-large`, `larger`), viewport-only math (`calc(2vw + 1vh)`;
`clamp(var(--st-hero), 4vw, …)` is fine, because a role bounds it), in a
stylesheet or inline in `.ts` and `.tsx` (style objects, CSS strings,
`el.style.*` and `setProperty`), and a `font-family` that is not a family token
(`--k-font-ui` or `--k-font-mono`; the older `--font-sans` and `--font-mono` are
accepted where they already are), fail with no baseline, and `--update` never
records one. An `em` or `%` size follows its parent's role, so it is counted in
the baseline and only shrinks. The few exceptions are exact entries, each with
its reason, in `FONT_SIZE_ALLOWED` and `INLINE_FONT_SIZE_ALLOWED` in
[ui-css-slop.mjs](../../scripts/ui-css-slop.mjs). The pane packages are held to
the same type rules.

### One role, one type

A legal token is not enough: two stylesheets can each read a legal token and
give one kind of element two sizes. Each kind of element therefore takes its
size, weight, line height and face from one owner, and a page that uses the
owner does not restate them.

| Element | Owner | Type at 100% (desktop, phone) |
| --- | --- | --- |
| Page title | `.page__title` in [page-frame.css](../../src-ui/src/components/page-frame/page-frame.css) | `--st-hero` 28px, `--st-title` 20px; strong |
| Section title | `.page-section__title` in [page-layout.css](../../src-ui/src/views/page-layout.css); the parts of Home take `--st-title` instead, since their rows read 14px | `--st-heading` 15px; strong |
| Row label, row description | `.page-row__label`, `.page-row__description` in page-layout.css | `--k-text-md` 14px medium; `--k-text-sm` 13px |
| Dialog and sheet title | `.station-dialog__title`, `.responsive-dialog-header strong` in [index.css](../../src-ui/src/index.css) | `--st-heading` 15px, 22px as a phone sheet; strong |
| Menu row | `.menu-row` in index.css | 13px, 18px in a phone sheet |
| Button | the kit's `.button`; [IconButton.css](../../src-ui/src/components/IconButton.css) for its icon variant | `--k-text-sm` 13px medium, interface face |
| Field label | `.field__label` in [control-recipes.css](../../src-ui/src/styles/control-recipes.css) | `--st-body` 13px medium, sentence case |
| Choice beside an action | [ChoiceMenu](../../src-ui/src/components/ChoiceMenu.tsx) with `appearance="action"` | Same as Button. In a labelled form, pass `fieldId` to match adjacent inputs and their 16px phone minimum. |
| Chip, tag, count | [StatusChip.css](../../src-ui/src/components/StatusChip.css), [Tag.css](../../src-ui/src/components/Tag.css), [Count.css](../../src-ui/src/components/Count.css) | `--st-meta` 12px; a count `--st-label` 11px |

`body` sets a face and no size, so an element with no size of its own, or of
an owner's, draws at the browser's 16px and a bare heading at the browser's
heading size, which no Text size reaches. A heading names its role.

`npm run ui-css-slop:ratchet` counts `owner-type-override`: a rule outside an
owner's stylesheet that sets `font-size`, `font-weight`, `line-height`,
`font-family` or `font` on the owner's element, such as
`.settings__section .page-section__title { font-size: … }`. `TYPE_OWNERS` in
[ui-css-slop.mjs](../../scripts/ui-css-slop.mjs) lists the owners. The count
starts at today's and only falls, so a new override fails; change the owner or
give it a variant. The ratchet reads stylesheets only: it does not see a size
that reaches an element by inheritance, an `em` chain, or an element with no
rule at all.

[type-roles.browser.test.tsx](../../src-ui/src/__tests__/type-roles.browser.test.tsx)
measures those. It mounts Home, a new chat, the transcript with a tool row and
Station markers, the reply composer, the chat list, the chat bar and its menu,
a dialog, a toast and a Settings page in Chromium at 390px and 1440px, reads
every visible run of text, and names each run's role. It fails on a size a
role does not draw at today (`ROLE_SIZES` gives each role's sizes and why it
has more than one), on text under 11px (9px for initials and glyphs), on a
weight outside regular, medium and strong, on the code face outside code, and
on text in a face the stylesheets do not load. The screens are production
owners in a fixture shell, so it covers those owners, not every page. Each run
writes its tables to `.kontourai/type-audit/`.

The text on a tone's soft fill (a callout's title, body and link action) is `--st-on-soft`,
the page's text pulled toward `CanvasText`. In a low-contrast theme the soft fill
darkens the page under its own text, so the plain text role fails there (Tokyo
Night day measured 4.27:1 on the warning fill).

An overlay is one surface: a menu, a popover, a dialog, a sheet or a toast
reads `--st-overlay` (the panel in a light scheme, the raised panel in a dark
one), `--st-line`, `--st-radius-card` and `--st-elev-2`. That includes every
feature-specific dialog skin, such as New Project, the automation form's host
and the request and handoff dialogs: a skin sets its own width and layout, never
its own fill, line, radius or shadow.
The phone New Chat project picker uses the same fill and line with rounded top
corners and `--st-elev-sheet`, which casts its shadow upward from the docked edge.
[menu-overlay-surface.chromium.test.tsx](../../src-ui/src/__tests__/menu-overlay-surface.chromium.test.tsx)
reads every `panelClassName` a component hands to a dialog surface and checks the
computed result in a real engine, in both themes, so a new skin that repaints
the page canvas fails there rather than in review. A menu item is 30px, and 44px
on a touch screen, with a destructive item in `--st-danger-ink`.

Button height: a button that stands alone is 32px (`--st-control-h`), a button
inside a row or a card may be the small 26px one (`--st-control-h-sm`,
`size="sm"`), and on a touch screen both have a 44px touch area.

Controls: the segmented control is a sunken track with a surface thumb (the
schedule mode tabs use it too), the switch takes `--st-accent` only when on, and
a navigation row (the sidebar, Customize and the Settings rail) is `NavRow`: 32px,
44px on a touch screen, a soft selected fill. A strip that switches views is a
tab: an underline in the accent under the current tab, no fill (`.page__tab`).
Every native `select` and `.editor-select` has no OS chrome and draws the one
caret (`select` in `index.css`), a faint V about 10 by 5 as an inline SVG in two
inks. The kit `Select` draws the same V with borders in `--st-text-faint`
(`styles/control-recipes.css`), and a `.choice-trigger` draws it as an icon, so a
form that mixes them shows one caret. Two limits are accepted: the SVG keeps the
default faint ink under a colour theme (the kit Select's caret follows the
theme), and its light ink is keyed on `:root[data-theme="light"]`. Under forced
colours the native select goes back to the system control with no drawn caret, in
both schemes. The picker chip in a composer is one line, 28px: its caption is in
the accessible name and is not drawn.

A transient toast shows one link action: the explicit actions, then navigation,
then Troubleshoot, in that order, and every one after the first is in the card's
menu. A page callout offers at most one link action; `lint:component-style`
refuses a new callout with a primary button or a second control
(`callout-action`).

The state ink is the tone pulled toward the mode's own text colour (`CanvasText`),
not toward `--k-text`: a theme whose text is only just legible on its page, such
as Tokyo Night day at 5.1:1, cannot hold 4.5:1 on a tinted chip otherwise.
[color-theme-contrast.test.ts](../../src-ui/src/__tests__/color-theme-contrast.test.ts)
rates each tone's ink on its soft fill over the page, the panel and the raised
panel, in every flavor; a `Count` is the neutral (or, for attention, warning)
ink on its soft fill, and a quiet `Count` is `--st-text-faint`, so those are
covered by the same rating and measured painted in
[Count.chromium.test.tsx](../../src-ui/src/components/__tests__/Count.chromium.test.tsx).

## Components and evidence

Shared package primitives are used in surfaces such as Trust, Readiness and
Flow views. State shows as a `StatusChip`, a kind or scope as a `Tag` and a
number as a `Count` (a pill by default, `attention` when it needs the person,
`quiet` as a plain faint numeral for a row's own count). Shell `Button` and SDK
`Button` now share the SDK's focused
`action-control` export and canonical token-based stylesheet, which has four
variants (`primary`, `secondary`, `ghost`, `danger`) in two sizes. This is a Station
contract: the published UI Button does not supply its pending and sizing API.
`Toggle`, `Dialog` and the responsive shell retain their Station owners.
Follow [responsive UI contracts](responsive-ui.md) for local dialog composition,
focus and viewport behavior; never mix the package's `.dialog` classes with
Station's `station-dialog__*` chrome.

The theme-toggle, token-cascade and contrast tests cover their named owners and
selected token combinations. They do not prove every component's computed
contrast, rendered fonts, native appearance or accessibility. Verify the changed
surface in light and dark, with its actual background, focus state, disabled
state, channel branding and any custom accent. Keep unrun platform or visual
checks explicitly NOT_VERIFIED.

## Native value pickers

The shell stylesheet gives native selects a shared token-based background,
foreground, border, spacing and disabled treatment. The root `color-scheme`
follows the selected app theme so platform option menus use the same light or
dark mode. Keep native select labels and keyboard behavior when applying
page-specific sizing.

New shell controls use a shared choice menu instead (see
[frontend patterns](../patterns/frontend.md)). Compact pickers use
`.choice-trigger`, `.choice-caret` and `ArrowDownGlyph`. In a form, give
`ChoiceMenu` a `fieldId`: its label points at the control, the value keeps the
phone field size, and the list opens at least as wide as the control.
