# Motion grammar

> **Reading status: motion policy with recorded migration and measurement evidence.**
> Current tokens and reduced-motion behavior are in
> [tokens.css](../../src-ui/src/tokens.css); the
> [ratchet](../../scripts/motion-contract-ratchet.mjs) and
> [baseline](../../scripts/motion-contract-baseline.json) define structural
> enforcement. The latency measurement and screenshot coverage below belong
> to their recorded runs, not a fresh visual or device verification.

Station motion communicates state and spatial relationships. It is not a
decoration layer. Components consume the semantic tokens in `tokens.css`; new
hard-coded durations/easings and `transition: all` are rejected by
`motion-contract:ratchet`. Keyframe names share one document-wide namespace,
so the ratchet also rejects an animation that plays a name no stylesheet
declares (it never runs) and a name declared in two stylesheets (the last one
loaded wins everywhere). The kit's stylesheets count as declarations.
Feature keyframes carry a feature prefix (`agent-status-pulse`, not
`pulse`). The host's generic `spin` stays in `index.css` because plugin
stylesheets use it.

The three duration steps read the shared kit's tokens: `--motion-fast`,
`--motion-base` and `--motion-slow` are `--k-dur-fast`, `--k-dur` and
`--k-dur-slow`, which `@kontourai/ui` 1.21 sets to 0.12s, 0.16s and 0.24s.
`--ease-standard` and `--ease-emphasized` read the kit's matching easing
roles. Script that keeps an element mounted for its CSS exit
(`useExitTransition`) reads the live token through `motionDurationMs`
([reduced-motion.ts](../../src-ui/src/lib/reduced-motion.ts)) instead of
restating a number, so a retune in the kit reaches both.

## Categories

| Category | Contract | Typical tokens |
| --- | --- | --- |
| Feedback/state | Immediate acknowledgement without moving layout. Animate color, opacity, transform, or shadow. | `--motion-fast`, `--ease-standard` |
| Entrance/exit | Preserve where a surface came from. Animate opacity and transform; remove non-essential movement under reduced motion. Enter and exit both use `--ease-out`. The exit uses the next faster duration token. | `--motion-base` or `--motion-slow` in; the next faster token out. The status pill enters on `--motion-slow` and already left on `--motion-fast`; that leave stays. |
| Direct manipulation | Pointer/finger movement is 1:1. Do not transition the property being dragged or resized. Snap/release feedback may animate after release. | `--motion-instant` while manipulating |
| Perpetual status | Motion may indicate live work but cannot be the only status signal. Stop after one iteration under reduced motion. | `--motion-status-spin`, `--motion-status-pulse`, or `--motion-status-breathe`; `--ease-linear` for rotation |
| Status arrival | A status that appears or changes state lands with a small overshoot (the chat status pill, a lifecycle chip). One shot; transform and opacity only. | `--motion-base` or `--motion-slow`, `--ease-spring` |

Inbox rows follow the finger without a transition while swiping. After release,
the row snaps open or closed with the shared entrance/exit tokens. A row that
arrives in a list that already drew rows, including an inbox dismissal restored
with Undo, has a short opacity and position entrance
([RowArrival](../../src-ui/src/components/inbox-row/RowArrival.tsx)); a list's
first rows open with their panel, route or Home and do not replay it. Chat
history is the same: a transcript row the conversation already had
(`data-history-entry`) stays still on every surface that renders it, and only
an arriving turn enters. Revealed action icons have one bounded arrival. These effects
communicate placement, not command success. No stagger delays or repeated motion
are added, and reduced motion keeps the final row and action states visible.
Needs you stays still in Home, Inbox and the chat pill, including the pill's
**Needs approval · Review**. Working uses the same
orbit mark across surfaces, and the orbit moves wherever it is drawn: the live
chat pill, Task board, Workflow plan, Inbox and Home rows, status chips,
delegated work cards and Automation runs. A still ring with a dot reads as a
stalled spinner, so no surface draws Working at rest. Lists keep the Done mark
still: its one-shot settle plays only in the chat pill.

The Notification inbox preview uses the **Motion** choice in Appearance.
System gives alerts a short entrance, a gentle count change and a checkmark
on success. Expressive adds a spring on arrival and a single fading ring
around the checkmark. Neither mode overrides reduced motion on the device.
The gesture still follows the finger in all modes.

## When motion stays off

Something a person triggers constantly does not animate. The command palette,
a keyboard shortcut, and moving through a list stay instant. Collapsing or
expanding the sidebar snaps between its two widths; a dragged edge follows the
pointer. A sheet, toast, dialog, or first-run moment may move. If the only
reason to animate is that it looks alive, and the person will see it often,
leave it still.

## Expressive component transitions

Appearance → Layout and motion → **Motion** offers System (the default),
Reduced and Expressive to everyone. Choosing Expressive sets
`data-motion="expressive"` on the root, and the applier
([display-preferences.ts](../../src-ui/src/lib/display-preferences.ts)) fetches
one chunk ([expressive-motion.ts](../../src-ui/src/lib/expressive-motion.ts))
once: [component-motion.css](../../src-ui/src/styles/component-motion.css), the
closing copy and the page transitions. It does so on start for a person who
chose Expressive earlier, and the moment someone chooses it. No one else
downloads that chunk, and neither the entry stylesheet nor the startup scripts
carry any of it.
Every rule in it requires `data-motion="expressive"` inside
`prefers-reduced-motion: no-preference`, so a device asking for reduced motion
always wins, and Reduced, being a different Motion value, never matches.
[`prefersExpressiveMotion()`](../../src-ui/src/lib/reduced-motion.ts) answers
script the same way. Expressive also keeps the alert spring and ring described
above, which still need the Notification inbox preview.

With Expressive motion:

- Dialog, sheet and popover backdrops (`ResponsiveDialogSurface`) fade in
  under the panel's existing entrance. The command palette gets a
  `--motion-fast` fade with no travel.
- Menus and popover dialogs opened through `AnchoredMenu` fade in while
  moving 4px down into place.
  Tooltips keep their own entrance. Suggestion lists that follow typing
  (`listbox`) stay still.
- A toast slides in from the edge it leaves toward. With the Notification
  inbox preview, the alert spring takes its place.
- A closing dialog, sheet, popover, palette or menu fades out. The exit plays
  on a copy (`playExitGhost` in
  [component-motion-exit.ts](../../src-ui/src/lib/component-motion-exit.ts),
  which [component-motion.ts](../../src-ui/src/lib/component-motion.ts)
  forwards to once the chunk has loaded). The real
  surface still unmounts in the same commit, so focus return, history and
  focus-trap release happen at the same moment as under System. The
  copy is `inert`, `aria-hidden` and takes no pointer input. It drops ids,
  form names, `aria-modal` and `data-escape-owner`, cancels any entrance
  inside it, and sits below every surface of its layer. A surface reopened during the exit is interactive on
  top of it. The copy is removed when its animation ends. If the sheet did
  not animate it, the copy is removed before paint. Only fixed-position
  surfaces get a copy, so a copy never shifts layout. Surfaces with frames,
  media or canvases close without one.

The kit's `Tooltip` and `Popover` (from `@kontourai/ui/react`, and Station
markup that reuses the kit's `.tooltip` class) have animated by default since
`@kontourai/ui` 1.21, under every Motion value. Their timing reads the
kit's `--k-dur*` tokens, which collapse under the device setting and
`data-motion="reduce"`. Two Station tooltips that are shown for as long as
they exist (the toolbar connection tip and the coding workbench's rail tip)
set `translate: none`, so the kit's hidden-state offset does not move them.

These stay instant even under Expressive. The chat dock, Inbox panel, tool
call groups and list rows already animate under System. Tabs and segmented
controls still switch in one frame. A sliding indicator needs a measured
thumb element in every caller, and a crossfade makes two options look
selected mid-fade. Disclosure content would only fade while its siblings
still jump. Skeleton swaps have no shared owner to hook.
[component-motion.browser.test.tsx](../../src-ui/src/__tests__/component-motion.browser.test.tsx)
covers System, Expressive, Expressive with device reduced motion, and
Reduced. It checks entrances, exits, focus return, hit testing through the
copy and a reopen mid-exit.

## Easing

`--ease-out` is the kit curve `--k-ease`. Enter and exit both use it.
`ease-in` delays the frames someone is watching, so the ratchet rejects that
timing keyword and `var(--ease-in)`, in any ASCII case and with CSS escapes
decoded, with no ceiling. A longer identifier, including `ease-in-out`, is
not that keyword. A quoted string is not that keyword, and a comma
inside it does not hide a later one. A fallback argument is still a
use. A custom property in another case is not that token.
Declaring an `--ease-in` token does not make a use of it legal.

A hover rule that translates or scales is wrapped in
`@media (hover: hover) and (pointer: fine)`, so a tap cannot leave the
control moved. Color and background hovers are not movement and may stay;
the scroll-to-bottom button's hover is one of those. It fades and scales in
as it appears and out as it leaves, on the fast duration token, so Reduced
motion shows and removes it at once.

## Property contract

Prefer compositor-friendly `transform` and `opacity`. Color, border-color,
box-shadow, and background-color are allowed for bounded state feedback.
Do not animate layout properties per frame (`width`, `height`, positional
insets, margin, padding) during direct manipulation. Never use
`transition: all`.

A shell's first layout correction is where it starts, not a resize. The chat
dock mounts at the height it was given and corrects to the level it rests on
(a phone's Half, measured against the viewport). While Chat's chunk is still
loading (`.chat-pane-loading` inside the dock panel), `index.css` turns the
dock's height transition off, so that correction applies in one frame
instead of growing the dock in front of the reader. Later resizes animate as
before. With the Chat workspace preview on (App marks the shell
`data-chat-workspace`), the dock bar's title cluster also holds the 44px
minimum of the Chat workspace header that arrives with the chunk, so the bar
does not grow when Chat loads (#5771). Without the preview that header does
not render and the title is not held. Until Chat's code arrives the region
bar shows its own controls, and its Expand button takes the 28px height of
the icon buttons beside it (44px at touch widths), so swapping them for
Chat's does not change the header's height or move the open dock below it.
[ChatDockLoadingHeight.test.tsx](../../src-ui/src/app-shell/__tests__/ChatDockLoadingHeight.test.tsx)
compares the collapsed dock's loading and settled heights under the preview.
The phone reopen case in
[boot-stability.spec.ts](../../tests/boot-stability.spec.ts) bounds the
layout shift of the dock, its chat workspace, the transcript and the composer,
and a desktop case delays Chat's code to bound the dock's shift when the
region bar's controls are replaced.

The global `prefers-reduced-motion: reduce` rule makes state changes effectively
instant, disables repeated animation, and preserves the final visible status.
A component exception must explain why motion is essential and include a local
test.

That global rule sets `transition-duration` to `0ms`. A near-zero duration
would still make the browser start and track each transition. Keyframe
animations keep one `0.01ms` iteration so they can settle. The rule does not
reset delays: components with an animation or transition delay must also
remove it under reduced motion so the final state is visible immediately.

A person can also choose **Reduced** under Appearance → Layout and motion → Motion
(#4692). It sets `data-motion="reduce"` on the root, which applies the same
global rule from [tokens.css](../../src-ui/src/tokens.css), and
`prefersReducedMotion()` returns true for script-driven motion. A component's
own `@media (prefers-reduced-motion: reduce)` block still follows only the
device; its durations are collapsed by the global rule either way, but a delay
it removes must also be removed under `:root[data-motion="reduce"]` (the list
stagger in `SplitPaneLayout.css` does both). Timing set inline in a component's
`style` is invisible to the ratchet, so transitions live in stylesheets. See
[theming](../guides/theming.md#density-and-motion).

## Migration and ratchet

The app shell, page navigation, Schedule surfaces, transient notifications,
chat, and (station#753) every remaining legacy surface now consume the shared
grammar. A migrated file has no ceiling, so a new literal duration or easing
fails the ratchet immediately. `scripts/motion-contract-baseline.json` records
two exceptions in `VoicePill.css`. The `.voice-pill--listening` and
`.voice-pill__ring` transitions use `0.08s` because the microphone adapter
publishes `--audio-scale` and `--audio-glow` on every frame. The shorter duration
smooths the signal between frames. At 150ms, the `--motion-fast` value then (120ms now), the transition kept restarting
before completing. `VoicePill.motion-exception.test.ts` pins both values.

Inbox and bell completion share the Undo hold in `undoable-actions.tsx`.
The hold lives in the completion controller.

## Route entrance

One entrance, declared once, at the `AppViewContent` seam
(`src-ui/src/app-shell/route-transition.css`). It replaces `.page`'s private
`page-fade-in`, which two things were wrong with: it animated an 8 px slide and
never touched opacity despite its name, so every route popped in at full
opacity; and the eight split-pane routes are not `.page` descendants, so they
had no page-level entrance at all. A second, DIFFERENT `page-fade-in` keyframe
was declared globally in `editor-layout.css`, so stylesheet load order silently
decided which of the two every `.page` in the app used; that one is now
`editor-enter`.

A route's pending state is the suspended route outlet itself
(`RouteViewBoundary`'s Suspense fallback publishes it, and only while it is
mounted), which the sidebar renders on the row the user clicked. Measured on
the audited build: a cold route chunk takes ~1.4 s to arrive, during which the
outlet already shows a skeleton but the nav said nothing. The sidebar warms
the Automations, Customize and Settings code in idle time after the first view
paints, and a row warms its own destination on pointer or focus
([route-preload](../../src-ui/src/app-shell/route-preload.ts)), so a warmed
first visit commits the page without the placeholder. The chat's code follows
them ([chat-preload](../../src-ui/src/app-shell/chat-preload.ts)), so a message
started during an outage has a chat to wait in.

### Expressive page transitions

Under Expressive motion (`data-motion="expressive"`), while the device allows
motion, a hop to a different
page surface — the same `routeSurfaceIdentity` change that replays the
entrance — runs a view transition instead
([route-view-transition](../../src-ui/src/app-shell/route-view-transition.ts),
[view-transitions.css](../../src-ui/src/app-shell/view-transitions.css)). Only
the route outlet is captured: the departing page leaves on `--motion-fast` and
the arriving one enters on `--motion-base`, each an 8px opacity-and-slide that
Back mirrors. The root is not captured, so the sidebar, toolbar and banners stay
live and still and take presses during the animation; a second hop skips the
first instead of queueing behind it. The dock regions are captured and shown
without animation, because a captured outlet otherwise paints above them.

It is a manual `document.startViewTransition`, not React's `<ViewTransition>`:
React animates only `startTransition` updates, which keep an already-revealed
Suspense boundary on screen, so a cold chunk would hold the departing page with
no skeleton and no pending route. Instead the navigation store holds its
notification and App's location read for the one frame the browser needs to
capture the outgoing page, then applies them together in one synchronous
render; until then App renders from the pathname being left, so a region
change made by the same press (Home placing itself in `main`) cannot put the
arriving page into the outgoing snapshot. A cold page cross-fades to its skeleton; the page that later replaces
the skeleton enters through the ordinary entrance, and a page that arrives
inside the transition skips it. A replaced entry (a redirect), a same-surface
change, an open phone drawer, a hidden document and a browser without the API
navigate without a transition. Under System or Reduced nothing is held.
The held state and the transition itself are
[route-view-transition-start.ts](../../src-ui/src/app-shell/route-view-transition-start.ts),
in the Expressive chunk; until it has loaded, every route change applies at
once.

The screenshot bucket exercises reduced motion on desktop navigation,
Schedule loading and modal states, a notification, and the mobile chat dock at
390x844. Those captures also assert the computed motion contract before writing
the visual evidence.
