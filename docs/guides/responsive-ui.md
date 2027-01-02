# Responsive UI contracts

New Station surfaces should reuse the shared layout and interaction owners
below. These are contributor requirements and current implementation boundaries,
not a claim that every existing screen has passed a phone or accessibility
journey. The inventories record both covered cases and remaining adoption work.

## Shared package and Station responsibilities

Kontour UI owns its public `--k-*` tokens, product themes and primitive contracts.
Consult the [consumer guide](https://github.com/kontourai/ui/blob/main/docs/consumer-guide.md)
and [explorer manifest](https://github.com/kontourai/ui/blob/main/docs/explorer-manifest.json).
Use the installed package's public exports when implementing against Station's
pinned dependency; upstream `main` can describe a different version.

At that public package boundary, Station owns only adopter behavior. Shared
tokens and primitive accessibility contracts stay with Kontour UI; the local
shell responsibilities and remaining adoption work below stay with Station.

Station composes those tokens and selected primitives with its own shell,
navigation, responsive geometry and domain behavior. Adoption is partial:
Station's [Dialog](../../src-ui/src/components/Dialog.tsx) and
[ResponsiveDialogSurface](../../src-ui/src/components/ResponsiveDialogSurface.tsx)
are local owners, not aliases for the package's native-dialog primitive. Do not
copy package CSS or accessibility implementations into a feature. Extend the
owning primitive when it needs shared behavior; keep Station-specific routing,
history and viewport integration at the Station boundary. See [theming](theming.md)
for the actual token cascade and channel overrides.

### Stylesheet loading ownership

[Header](../../src-ui/src/components/header/Header.tsx) loads
[control-surfaces.css](../../src-ui/src/components/control-surfaces.css) for
shared shell controls, Station menus, composer controls, transcript actions,
Inbox Details and Snooze popovers, and coarse-pointer touch targets. Non-chat
dock regions need these styles before a conversation opens. Control families
keep their base rules, variants, states and responsive overrides together in
original source order; moving only a media override ahead of its deferred base
can remove phone touch floors when the base loads. The six shared responsive
conditions remain counted against the existing aggregate ceiling.
[chat.css](../../src-ui/src/components/chat/chat.css) retains transcript content,
message Details, tool and source-quote styling; do not import it into the eager
Header just to style shared controls. Rules only a transcript draws (Scroll to
bottom, the streaming row, the transcript's notices and its tool activity rows)
live at the top of chat.css rather than in the entry CSS, so they load with the
conversation.
Conversation consumers import both sheets explicitly. Browser fixtures that
mount these consumers must compose the same owners, while cold non-chat
fixtures must work before conversation styles load. The
[cold-region browser test](../../src-ui/src/__tests__/region-tabs-narrow.browser.test.tsx)
checks touch-target size and geometry across that late load; it does not prove
full-application navigation or physical-device behavior.
The [cold Inbox browser test](../../src-ui/src/__tests__/inbox-swipe.browser.test.tsx)
loads eager sheets before component styles and checks opaque popovers and stable
Details geometry after conversation styles arrive. Preserve cascade order when
composing fixtures: identical rules alone do not establish identical layout.

## Dialogs and sheets

Use `Dialog` for standard Station dialog chrome: labelled title, close action,
scrollable body and footer. It composes `ResponsiveDialogSurface`. Use the lower
level component for a surface with custom chrome; that consumer must supply its
own overlay positioning/background and panel colors. The shared markers do not
by themselves produce a complete visual dialog.

Name the dialog with its title. Put identifying context such as the selected
Agent and model in `subtitle` so the original spelling stays readable. Let
long identifiers wrap. The uppercase `eyebrow` prop is for legacy callers
only. The [dialog check](../../src-ui/src/__tests__/dialog-eyebrow-ratchet.test.ts)
rejects new uses.

On a phone, `Dialog` defaults to a bottom sheet that leaves a gap above the
panel. Pane-host text prompts use that sheet. File rename and independent review
use the `modal-overlay` and `modal-dialog` classes to stay inset and centered.
That placement uses shared visual-viewport containment and a scrollable
body. If a file or pane-host prompt fails to load, its dialog
offers Retry and Cancel. Escape also cancels, and dismissal returns focus to
the invoking control when it is still present.

The [modal-family ceiling](../../scripts/state-primitives-baseline.json) is
two. New Chat and New Project still use modal class families. Text prompts
and independent review use `Dialog`.
Add machine, Import skills and Editor add also use its shared body classes.

Use `startFull` on a dismissible `Dialog` whose phone form should open at full
height with its footer visible. Its body scrolls within the docked sheet.
[Initial Full height stylesheet](../../src-ui/src/components/ResponsiveDialogSurface.css).

The `Dialog` body is a keyboard stop only while its content overflows it, so a
short confirmation tabs through its own controls and a long body can still be
scrolled from the keyboard. It follows the content as it changes, including a
child that grows by its own state while the capped box keeps its size.

`ResponsiveDialogSurface` currently owns:

- a portal to `document.body`, avoiding the dock's stacking context;
- Visual Viewport height/offset variables and mobile containment styles;
- initial focus (`panel` by default; `desktop` or `always` only when justified),
  Tab-boundary handling and return-focus restoration;
- Escape and backdrop-pointer dismissal when `dismissible` permits it;
- dialog-history registration when a history host is present and
  `historyMode="entry"` applies;
- the `responsive-surface-overlay` and `responsive-surface-panel` markers, and
  `data-sheet` on the overlay while it presents as a phone sheet (the
  `useIsMobile` query), so a consumer styles its sheet without a page-local
  media query. A consumer that wants the plain bottom sheet adds
  `responsive-sheet` to its overlay class (`index.css`): docked to the bottom
  edge, edge to edge inside the side safe areas, with a rounded top. It keeps
  its own scrim, height cap, border, bottom safe-area inset and content, and
  does not restate the geometry;
- an overlay context, linked to the surface it was opened from, so a menu
  inside it can take a layer above it (see [Action rows](#action-rows)).
- the phone-sheet drag handle (see [Sheet drag handle](#sheet-drag-handle)).

Keep `initialFocusPolicy` stable while resizing. Switching between a dialog
and a sheet preserves the selected control. Change the policy when a new
step needs a different focus target. For example, device approval uses
`always` for number entry and `panel` when a mismatch replaces the form.
Closing still returns focus to the original opener when it remains available.

When a loading dialog gives way to its contents, the replacement inherits
the opener if focus fell back to the page body. An explicit return target or
another focused control takes precedence. Escape during loading returns focus
to the opener and leaves no saved target for a later opening.

Compact composer popovers may opt into `preserveComposerFocus`. If a pointer
press leaves the draft textarea focused, the surface opens without moving focus
and Escape dismisses it from the draft. A keyboard-focused trigger opens the
modal surface with its usual focus management.

A surface that owns focus on close can set `restoreFocusOnClose={false}`.
A caller can also turn it off while the dialog is open, which leaves focus where
it is: New Project does this when Create succeeds, so the new page takes focus.
Open chat uses this to return focus to its opener on dismissal and move focus
to the selected chat's composer when it becomes ready.

A consumer may keep its content mounted with `open={false}` to preserve a
pending decision. The closed surface is hidden, is not a `dialog` (no role, no
modal claim, `inert`), and releases dialog history and focus; reopening reuses
the same node and captures a new return-focus target. The approval sheet uses
this lifecycle so dismissal cannot reset an in-flight answer.

Give the surface an accessible name. Do not add a second document Escape
listener, backdrop handler, focus trap or mount-time input focus.

A dialog, a confirmation or a phone sheet opens through `Dialog` or
`ResponsiveDialogSurface`, never a hand-built overlay: the command launcher, the
delegation dialog, the share picker, the layout
picker, the request and learning-source inspectors and the Active work phone
sheet all do. Their scrim, panel and header come from `Dialog`; a sheet that
owns its own header (Active work) adds `responsive-sheet` to its overlay class.
The SDK picker and authentication confirmation render the SDK's
[`PackageDialog`](../../packages/sdk/src/components/PackageDialog.tsx).
The pre-shell [Station manager](../../packages/connect/src/react/ConnectionManagerModalContent.tsx)
renders its separate frame for Connect-specific headings and actions. These two
panels declare the accessible dialog role and name. Both use the
[shared package lifecycle](../../packages/shared/src/dialog-surface.ts) and
[stylesheet](../../packages/shared/src/dialog-surface.css) for backdrop behavior,
visual viewport sizing and keyboard containment. The Session picker uses the SDK
search field and results list. Its message counts inherit the selected row's
text color.

The packages share the layer stack, tab stops and return-focus walk with
Station's shell through [return-focus.ts](../../packages/shared/src/return-focus.ts).
Escape closes the innermost layer first. A package backdrop also checks that
its layer is on top before dismissing. A menu that opens with a package dialog
registers its portal before the dialog makes the background inert.
A popover or menu
closes on Escape through `useMenuFocus`, and a key a nearer surface marked
handled is not closed twice. The desktop bell and Help are non-modal popovers:
Tab past the last item closes them and focus moves to the next element in page
order, never to `body`; the phone bell sheet stays modal and keeps its Tab trap.
When the whole return chain is gone, focus falls to the page's `main` landmark.
A shared button keeps its focus while its write is pending
([SDK contract](../reference/sdk.md#button)). A native control that is disabled
while it holds focus, or any control removed then, would leave focus on `body`, where
the surface's Escape and Tab handlers never run, so the panel takes focus and
the feature may then move it somewhere better, as a taken schedule name moves it
to the Name field.
`return-focus.ts` is safe to call with no DOM. Package stylesheets take their stacking
from the `--layer-*` tokens, with a literal fallback for a host that lacks them
(`layer-tokens.test.ts` scans the SDK too). On a phone,
automatic input focus should follow an explicit request to type, rather than
summoning the keyboard when a person opened a chooser. `dismissible={false}`
suppresses the shared dismissal paths; the feature still owns a meaningful
completion/recovery path.

Wrap custom footer controls in `ResponsiveSurfaceActions`; `Dialog` already
does this for its footer. Feature classes own desktop layout and colors. The
shared mobile rules permit wrapping, add bottom safe-area padding, and give
matching direct-child controls a 44px minimum, under the phone-width query
only. A wide touch tablet does not match that query; a control that needs the
floor there declares it itself under `(hover: none)`. Use the existing block in
`index.css` for a control styled by the entry sheet (today the send-blocked
line's Remove attachments). The transcript notice actions such as Retry and Discard take
their 44px width from the same block: their look loads later with chat.css and
sets no width. Use the feature's own sheet for a control styled by a lazily
loaded chunk, which lands later in the cascade (today the Diff tools in the
Coding side panel's head). Nested controls and overflowing content still need
their own caller test.

On a phone, a request that needs the person — a harness question, an MCP
elicitation form or a tool approval (#3390) — keeps a compact card in the transcript and is answered in
[`RequestSheet`](../../src-ui/src/components/chat/RequestSheet.tsx), one
`ResponsiveDialogSurface` consumer shared by every such feature (#3331). It pins
the feature's own action row below a scrolling body, fits its height to the
content, and treats every dismissal path (backdrop, a swipe down on its grab
strip, Escape, back, the close control) as hide-only: the request stays pending
until one of its explicit actions answers it. `useRequestSheet(pending)` closes
the sheet when an answer given on this page settles the request; a request
resolved elsewhere leaves the pending list instead, which unmounts the card and
its sheet together. Desktop keeps the feature's inline card.

### Sheet drag handle

On a phone, a dismissible dialog shows a drag handle when the panel rests
within 12px of the bottom of its overlay. Floating cards and centred dialogs
omit it. The handle defaults to off for alerts. A surface can opt in with
`sheetGesture`, as the [approval mode sheet](../../src-ui/src/components/badges/ComposerModeSheet.tsx)
does to keep the handle visible during confirmation.

[`useResponsiveSheetGesture`](../../src-ui/src/components/useResponsiveSheetGesture.ts)
positions the handle above the panel as a sibling, with a 120px by 44px hit
area clear of the title and close control. [`sheetSnap.ts`](../../src-ui/src/components/sheetSnap.ts)
chooses the resting height.

Dragging up grows the panel, past the consumer's own `max-height`, to Full:
from where the panel rests up to the top safe area plus `--k-space-4`. Dragging
down shrinks it back to the consumer's own height, then slides it out.
Release snaps to the nearest of dismiss, Default and Full; flings use the
dock's thresholds, and a downward fling from Full only returns to Default. A
tap toggles Default and Full. Dismissal calls the surface's ordinary
`onClose` after the slide, so history entries, close guards and focus return
are the close button's; a consumer that declines to close gets its sheet back.
The handle is `aria-hidden` and pointer-only: keyboard and assistive
technology users keep the close control and Escape, and Full is a convenience,
not the only way to reach content.

The Full height is measured and published as
`--responsive-sheet-full-height`, with `data-sheet-expanded` on the overlay;
both are the gesture's, not the consumer's. A consumer with its own grab
gesture passes `sheetGesture={false}` (`RequestSheet` does, because its drag is
hide-only). Only the handle is draggable: a drag that starts anywhere else in
the sheet scrolls or activates what it started on.

### Phone dock sizes

A phone dock dragged by its bar rests on one of four levels, resolved in
[`dockSnap.ts`](../../src-ui/src/components/chat-dock/dockSnap.ts): Collapsed
(the bar), Half, Tall (75%) and Full (the space below the toolbar). Half is
45% of the viewport and never under 380px, which is what it is on a 390×844
phone: at 300px on a 667px-tall phone the bar and a three-line composer left
about 105px of transcript. The floor stops 100px short of Tall, so it tapers
away on a shorter viewport instead of putting Half on or above Tall. A desktop
dock has no levels of this kind: it is dragged freely and uses Half only as
the size it opens at, a plain 45%. A slow release lands on the level nearest
where it was released.
A flick up opens Full, a moderate flick down moves down one level and never
closes an open dock, and a fast flick down collapses it. The resize grip's
arrow keys move one level for keyboards and assistive technology.

The web update notice has its own row above the workspace. A full phone dock
leaves it visible. On a short touch screen, the open dock covers the toolbar
and can use the notice's space while the keyboard is open. Losing the
connection adds no row. The **Offline** button opens the Station menu, where
**Read saved copies** appears if copies are available. See
[offline reading](../design/offline-outbound-queue.md).

An open Project room gives up the height of any row that appears above it and
takes it back when the row leaves, so its message box stays whole above the
dock. Opening, dragging or closing the dock does not resize the room. A page
that places itself by measuring its own position uses `watchSpaceAbove` in
[`space-above.ts`](../../src-ui/src/lib/space-above.ts): it reports rows above
the page and never the dock.

The top edge of a phone dock is a grab band: a solid full-width strip
(`--dock-grip-band`, 8px) with the grip centred in it, there at every size, at
rest and during a drag, and tinted with the brand colour while dragged or
focused. The bar's 44px row starts under the band, so the grip never lies over
the title or the controls. When collapsed, the band stops at the dock edge so
the last visible pixels of the page still take taps. An open, partial dock
extends its grab area up over the page. On a short touch window (540px or less in height,
such as a phone held sideways), where the bar is 45px, the band is 4px and lies
over the row's top edge. In that short window an open bottom dock fills
the space below the safe area, covering the toolbar even at Half.
A full-screen dock hides the page under
it; a drag down from full screen paints the page again for the length of the
drag, still inert, so the dock uncovers the page and not a blank
([`DockShell.css`](../../src-ui/src/components/chat-dock/DockShell.css)).

**Full screen chat** and **Restore chat size** in the bar, the region bar's
maximize control and the `dock.maximize` chord share one toggle
([`useDockShellChrome.ts`](../../src-ui/src/hooks/useDockShellChrome.ts)).
Restore returns the dock to the open level it last rested on before it was
maximized, however it was maximized: the level, or on a computer the exact
height it was dragged to. Restore never closes the dock; hiding it is the
chevron's job, so a dock maximized from its bar restores open. The chevron
points the way the dock will move: toward its edge while open, back out while
collapsed. On a desktop with **Chat workspace** on there is no chevron: the top
bar's toggles show and hide a panel
([panel header](../design/placement.md#the-panel-header-on-a-desktop)).
A navigation restore is separate: it returns a maximized dock to its docked
size and leaves it open.

Every `ResponsiveDialogSurface` declares `layer="dialog"`, `"popover"` or
`"system"`. [The token scale](../../src-ui/src/tokens.css) includes dock,
anchored surface-popover, navigation, notification, toolbar-menu and palette
tiers as well as sticky/dialog/system. A desktop surface popover stays above
the dock and below navigation and notification chrome. A popover opened from a
higher-layer host, such as a picker inside a dialog, takes the layer just above
that host; the surface reads it from computed style, so callers do not choose
it. An anchored popover takes the dialog layer when it presents as a phone
sheet. An anchored composer popover aligns to its trigger's start edge unless
it opts into `composer-popover-overlay--end`. The dock's command
launcher and mobile task context also portal to the dialog layer. A menu opened from the toolbar
(or the sidebar's account control) sits just above notifications, because the
toolbar's right end opens into their column; its dismiss backdrop stays below
them. A modal dialog supersedes notification chrome. A notice clears the
app toolbar and a full-screen Chat bar (`--notice-chat-bar-clearance`).
Keep page header actions reachable even when hovering pauses a toast. In
Project settings, measure the first row below the Project bar. A toast sits
below Save and Discard on desktop and beside the Settings link on a phone
when the browser can measure it. While a toast is present, the phone form
leaves scroll padding for keyboard focus to clear a wrapped warning.
Approval panels keep the full width.
When an open bottom dock covers the toolbar on a short touch screen,
measure from the bottom of the Chat bar alone (`--notice-chat-edge`).
If the [notification stack](../design/notification-delivery.md) fails to
load with Station in reach, its message stands where a notice would and can be
closed. It never takes a row of its own, because that moves the page.
A background part (that message, the sidebar, Home's remote work) says nothing
while Station cannot be reached: ask
[`useOwnFailure`](../../src-ui/src/hooks/useOwnFailure.ts). The connection state
and the page own an outage.
Do not use feature-local large z-index values to compensate for a wrong owner
or stacking context. A blocking system surface must explicitly choose the
system layer. Transparent notification wrappers must let pointer events through;
only their visible controls and panels take clicks. Test stacked dialogs and
notices together, not only in isolation.

Package-owned surfaces such as Station Connect retain their package boundary.
They need their own behavior evidence; similar class names are not proof that
they use Station's local component or inherit all of its behavior.

## Anchored menus

Use [AnchoredMenu](../../src-ui/src/components/AnchoredMenu.tsx) for a floating
action list, contextual popover, or help tip. Pass the trigger ref for
placement and focus return, and give the panel an accessible name. Action
lists use `menu` and menu items so the arrow keys stay inside the list. Mixed
popovers keep normal Tab order, and help tips leave focus on the trigger.
Escape dismisses the topmost surface. Use a backdrop when the outside press
should close the menu before the next press acts on the control underneath.

The [anchored menu ratchet](../../scripts/anchored-menu-ratchet.mjs) counts
portal calls and Escape key checks per UI source file outside the shared
primitives. After removing an old implementation, run
`node scripts/anchored-menu-ratchet.mjs --update` to lower its ceilings.

## Viewport and full-height workspaces

Use [useIsMobile](../../src-ui/src/hooks/useIsMobile.ts) for JavaScript layout
choices. Its current query covers widths up to 768px **or** a coarse-pointer
viewport up to 540px tall, so landscape phones retain mobile behavior. Keep
corresponding CSS conditions aligned. The documentation token `--bp-mobile`
cannot be substituted into a CSS media query. Dock placement has a different
policy: a wide coarse-pointer device can be bottom-only without being mobile.

List/detail stacking is a separate question with its own query,
`LIST_DETAIL_STACKED_QUERY` (`useStackedListDetail`): below 600px, or on a
short coarse-pointer viewport. [SplitPaneLayout](../../src-ui/src/components/SplitPaneLayout.tsx)
uses it, not `useIsMobile`, so a foldable open flat in portrait (~670px) keeps
the phone shell but shows its list beside the detail; see
[Foldable displays](#foldable-displays).

Content whose room depends on the dock rather than the window measures the
dock. Opening Details beside the Chat transcript keeps the transcript's 640px
floor (#3882); the inline session context card that once measured that room is
retired. ChatDock uses `SplitPaneCompanion`'s opt-in `inspection` slots for the
transcript and its lazy inspection portal. `containerFit` lets the shared
primitive cover the local surface below their combined 895px fit threshold;
content in the support slot marks its root with `data-companion-content`.
The main slot remains mounted but hidden and noninteractive during takeover.
Existing rail/sheet callers keep their viewport behavior. In a narrow side dock,
inventory therefore covers the conversation surface until Close; it does not squeeze the transcript into
a second narrow column. The same answer hides
the header items it repeats, which live outside the dock body, so a CSS
container query on the body could not reach them. A phone never shows it
inline; there it opens as a sheet from the Chat actions sheet, because the
phone bar's edge reserve holds only its two 44px controls.

Use [useMobileVisualViewport](../../src-ui/src/hooks/useMobileVisualViewport.ts)
at the surface or workspace boundary that needs geometry, then size descendants
from `--responsive-visual-viewport-height`. It combines Visual Viewport readings
with the Android inset projection and falls back to window dimensions. The
separate document publisher, installed by `main.tsx`, exposes
`--visual-viewport-bottom-inset` for fixed siblings; a fixed bottom sheet that
is not a `ResponsiveDialogSurface` (the phone notifications sheet) docks at that
inset, not at `bottom: 0`, so iOS Safari's floating toolbar does not cover it.
It also publishes `--visual-viewport-top` (`visualViewport.offsetTop`). When
the software keyboard opens on iOS, WebKit scrolls the document to the focused
field but leaves the layout viewport, which fixed and sticky boxes are placed
against, where it was. The chat dock follows the visible area through
`--chat-visual-viewport-top`, and the phone app toolbar uses
`--visual-viewport-top` as its sticky `top`, so the toolbar and the status bar
behind it stay on screen above the dock instead of scrolling off and leaving a
blank band. The value is 0 wherever the visible area starts at the layout
viewport's top.
While the value is above 0 the document element also carries
`data-viewport-moved`: `keyboard`, or `zoom` when the reader pinched in and
panned. The toolbar is then solid, because page content passes under it. For
`keyboard`, a page that is a chat moves down by the same distance, so its header
stays under the toolbar and its transcript gives up the height. The single-pane
page is the exception: its chat scrolls and is taller than the screen.
[useSoftKeyboardTarget](../../src-ui/src/hooks/useSoftKeyboardTarget.ts) derives
an open software keyboard from a focused text entry plus a keyboard-sized
inset; the collapsed phone dock bar hides while it types into another surface.
Every call, and the SDK
and Connect modals, reads one per-window store
(`@kontourai/station-shared/visual-viewport`) that reads the geometry once per
frame, so another call adds a re-render rather than more listeners. Still read
it at the boundary and size descendants from its custom properties instead of
calling it in every nested panel.

Use flex/grid with `min-width: 0` and `min-height: 0` where content must shrink.
Keep one bounded scroll owner per region; use overscroll containment where a
sheet should not scroll the page behind it. The outer `.app__main` frame uses
`overflow: clip` where supported so section focus cannot pan the toolbar away;
its explicit minimum sizes keep phone flex layouts shrinkable. Nested
`.content-view` and region bodies retain their own scrolling. When the
desktop grid gives Chat its own row, `.content-view` uses zero bottom
padding and scroll padding. Reserving the row a second time can put a
centered Settings heading behind the toolbar. Older WebViews
keep `overflow: hidden`; preventing their programmatic frame scroll is not
established by the Chromium checks. Apply safe-area values at the owning
boundary, accounting for nested surfaces rather than adding the same inset to
every child. A bar fixed to the bottom edge of the screen pads its content by
its own padding plus `--safe-bottom`, and on a touch screen by no less than
`--edge-bar-min-bottom` (24px) under it and `--edge-bar-min-side` (16px) beside
it ([tokens](../../src-ui/src/tokens.css)): Android can report no inset while
rounded corners and the gesture bar still cover the edge. The review selection
bar does; the appearance preview bar keeps the same numbers in script. Terminal/editor phone controls should stay in one horizontally
scrollable row; their input font must avoid mobile browser zoom. Test the real
terminal/editor caller instead of assuming a CSS declaration proves this.

A browser tab keeps pinch zoom. The installed app (the native iOS or Android
shell, or a home-screen web app) locks page zoom through
`platform/installedAppZoom.ts`. Transient toasts dismiss with a sideways touch
swipe. Swiping an Undo notice minimizes it for the rest of the Undo window. An approval card in the approval queue
also dismisses with a sideways swipe, or its ×, while no decision on it is in
flight; the request stays open in its chat. Its body opens that chat: when the
phone Chats list covers the chat it names, the list closes and the request's
card is brought into view. A tap on the queue's own trigger still opens the
queue while the chat is covered.

With Swipe actions enabled, swiping left on a phone Inbox update reveals
its available controls. **Snooze** opens the time choices. **Mark done**
offers Undo. The controls share the row’s height with its content so that
wrapped labels stay inside the row.

With **Chat workspace** on, editable chats on this Station in Chats offer **Jump
to a turn…** in **More**, and **Details** holds the chat's Work. Details uses the
inline inspector on wide screens and, on phones, a sheet that opens at its
content's height (it opens short, sections folded) and drags to full height.
A jump closes the sheet.

The classic chat header's **⋯** menu holds **Browse turns** on desktop and
phones, and its Details control (⌘I) opens one **Details** sheet with Setup,
Usage and Work; on a phone the Chat actions sheet offers the same Details row.
Keeping secondary actions there avoids wrapping the phone header onto a second
line (#4192). Selecting a Work row reveals detail inline within the sheet's
scrollable body, and closing the sheet returns focus to the control that opened
it.

### Coding tools on phones

The Coding workbench uses the shared mobile predicate to replace the desktop
rail with a tool picker. The picker is the leading control of the one header
row on every pane: the chat's own header on the Chat page (its Chats list, an
open chat and a new chat alike) and the workbench bar on a tool. It is the same
52 by 44px box in the same place on each: the pane's glyph and a caret, quiet
like the controls beside it, with the pane in its accessible name (**Switch
tool, current: Files**). On a tool, Back follows it, then the pane's name as
the row's heading, then the pane's own controls. Back returns to Chat, or to
Files from a File preview. No pane's header is without the picker.

The picker opens the shared Dialog as a sheet titled **Tools**: one column of
the shared sheet rows, the pane on screen marked, a changed-file count at the
Diff row's end, then **Add tool** and the Browser address field. The same
navigation owner selects a pane as the desktop rail's. The tool gets the full
workbench width. See [the Coding header family](../design/placement.md#coding-header-family-2026-12-18).

### Coding header family

Every pane of the Coding workbench has one head row, drawn by the workbench:
its bar when a pane is the page, the side panel's head beside Chat and the
lower panel's over the Terminal. A pane draws no title row of its own there.
It puts its controls into the head's two slots through
[`PaneHeadSlots`](../../src-ui/src/workspace-panes/PaneHeadSlots.tsx): a
strip after the name (the Terminal's tabs, a File preview's File and Changes
toggle, the Diff's counts) and actions before the trailing corner. The leading
slot is the row's free space whether or not a pane fills it, so the actions
and the close stay in the trailing corner on every pane and while a pane's
content is still loading. When the row is short the name gives first, to an
ellipsis, then the strip scrolls; the actions keep their size.

The row is the Chat header's own
([ChatWorkspaceHeader.css](../../src-ui/src/components/chat-dock/ChatWorkspaceHeader.css)):
44px with an 8px gutter and 4px between controls, a strong title in that
header's own type (14px on a computer), and the shared `IconButton` at 28px
with a 16px glyph. On a phone or any touch screen each action is 44px, and a
phone's glyphs are that header's 14px. With the Chat workspace preview on, the
bar above Chat keeps its breadcrumb for assistive technology and gives its row
back, so Chat's header and a panel's head start on one line. On a phone the
workbench also takes back the room the chat header leaves for the dock's grab
band, which the centre does not draw.

The Diff pane's rows under its head are this row too: the git row (the
Changes and Pull requests switch, the branch, Push) and the bar of the Pull
requests list and of a review. They take the gutter, the gap, the type and the
control and glyph sizes above, including 44px controls on a phone or touch
screen in the workbench. A Diff pane placed in another layout keeps 28px
git-row controls with 44px hit areas, and its Pull requests bars draw their
icons as 44px boxes side by side. When the branch moves below the switch on a
phone, each line of the git row is 44px, so no hit area reaches past the
pane. The Pull requests list and a review, bar included, read in one centred
60rem column; a narrower pane keeps a 16px gutter for their text, and the bar
reaches out to the head's 8px.

A phone's head has room for the picker, Back, the name and one or two
controls. The slots say so (`compact`): the Diff folds its four tools behind
one **⋯**, and a File preview moves **Copy path** into its **⋯**. Those menus
are sheets there, with the host's own rows (**Pop out**, **Remove pane**)
merged in, so a head never has two **⋯**.

[coding-header-family.browser.test.tsx](../../src-ui/src/__tests__/coding-header-family.browser.test.tsx)
mounts the workbench, the chat headers and the Terminal's strip in Chromium at
390px and 1440px in both themes and measures the rows. The Files, Diff, File
preview and Browser panes are stand-ins that fill the slots as those panes
do, so it does not cover their own head code.
[conversation-pull-request-links.spec.ts](../../tests/conversation-pull-request-links.spec.ts)
mounts the real Diff pane body inside the workbench's root and measures its
git row and Pull requests bar at both widths.

A tool can use [ToolControls](../../src-ui/src/components/ToolControls.tsx) for
contextual controls that float within its own scrolling region. Render them
only for the active task, as File preview does for Go to line. The surface is
sticky near that region's top so its controls stay clear of a bottom keyboard;
its content must supply labels, dismissal, and 44px touch targets. Keep terminal
accessory keys in their existing row rather than adding a second floating dock.

## Controls and enforcement

Use `.tap-target` for compact interactive controls; the local floor is 44 by
44 CSS pixels. Preserve visible keyboard focus. These CSS rules do not prove
actual hit area after transforms, overlays or clipping.

The sidebar's narrow drawer keeps Home, add and Board-menu controls at the same
floor, even with a fine pointer. Board navigation and its menu use separate
flex slots so their targets do not overlap.

Record discovered modal-like surfaces in
[responsive-surfaces.json](../ui/responsive-surfaces.json) and action surfaces in
[responsive-action-surfaces.txt](../ui/responsive-action-surfaces.txt). New
Station dialogs adopt their shared owner. The
[literal-dialog ratchet](../../scripts/lib/literal-dialog-ratchet.mjs) recognizes
the SDK and Connect panel declarations at their existing mount sites. Package
consumers use those frames within their package boundaries.

The [responsive ratchet](../../scripts/responsive-surface-ratchet.mjs) discovers
specific Modal/Drawer/Popover/Sheet filenames and action-class spellings. It
checks inventory coverage, evidence text and declared component adoption; it
does not execute those evidence files or discover every possible dialog name.
Action inventories allow explicit deferred cases. The
[mobile CSS ratchet](../../scripts/mobile-css-ratchet.mjs) separately limits
named page-local responsive rules. A green ratchet is structural evidence,
not a universal accessibility, keyboard or device certificate.

### Mobile sheet typography

At the shared mobile breakpoint, `responsive-surface-panel` raises the small
Station type roles to the published Kontour UI tokens: inside the sheet
`--st-label` reads `--k-text-sm`, `--st-meta` and `--st-body` read `--k-text-md`
(14px), action-menu labels use `--k-text-lg` (18px), and shared sheet headings,
the shared `Dialog`'s title included, use `--k-text-xl` (22px). That includes
the Agent & model sheet title, which its own rules would
otherwise set at a body size. A sheet's menu
rows are at least 44px tall and their labels start on the heading's left edge,
in the composer's menus as in the chat menu. Those kit tokens follow the
person's Text size like the roles do. Desktop density remains owned by each surface; the
person's Comfortable or Compact choice sets only the base text tokens and
never shrinks a touch target ([density and motion](theming.md#density-and-motion)).
On Home, the metadata reads project first, then agent, and the status column
shows elapsed time, a scheduled time, or recency. On Chats, Inbox and Home rows,
an active turn uses compact elapsed time such as `1m` or `1h 34m`.
A running row with no recorded start leaves the time slot blank. Sub-agent
work without an open turn shows its last activity instead, on phones and
desktop alike. The compact Inbox row shows `5m` for an update five minutes
ago. Its accessible name says `5m ago` so the time is distinct from a running
turn’s duration. When the watchdog detects silence, the status reads **Quiet**
and the time slot shows
elapsed and quiet time, as in `34m · quiet 5m`. If only the start of silence
is known, the slot shows `quiet 5m`. Where the word stands right beside the
time, as in the hover card, only the quiet time follows it: `Quiet · 5m`. Screen readers get the durations in words.

Every chat and Task has one row, in the Chats list on every screen and in the
sidebar: the project, the state and the time above the name, and the agent's icon
beside the name, which can wrap to two lines. A screen reader hears the name
first and the agent by name. Holding a row on a phone shows the agent's name
beside **1 selected**. A state has its word beside the time. Three states show
less: a working chat shows its turning mark, an idle one its age, and a row under
a heading that already says the word shows the mark. A run that has reported
nothing for a while says so once, with how long: **Quiet · 4m**. The word stays under
**Pinned** and **Earlier**, in the sidebar and in search results. The chat’s
recorded Station, a branch that differs from its recorded comparison base, and a
failure reason appear below the title when available. In dark, a phone's row is a
card one step lighter than the list. On desktop, find **Row details** in the
Chats list's filter menu. On phones, find the same choices under **Actions for
Chats**. They control the agent's icon and the indicators at the lower right, and
are saved on this device. Issues and browser tabs are optional reads and start
off. A Chats row's approval that can be answered there folds to one
line, the request's summary and a **Review** toggle at least 44px tall, below
the row's primary action; **Review** unfolds the request and its decisions. A
read-only row, or one without displayable request content, shows no decision
controls; the row opens the chat.

A task opens from its row. Its work-chat disclosure stays separate. A desktop row's ⋯ menu
appears on hover or keyboard focus. Open Search from its icon or the narrow header menu. **New chat** floats over the Chats list, which runs to the bottom: only the button covers a row, and the list keeps room at its end so the last row scrolls clear of it. This list replaces the title-triggered Chats and tasks sheet
and shares the desktop Chats list's scope and history preferences. It stays mounted
behind a conversation, retaining its search and list position. While reading a
chat, **Chats** in Chat actions opens the same list. The phone dock centers
**Chats** whenever its collapsed bar names the list, with or without a chat open
behind the list, and aligns it left as the dock opens.
Project choice belongs to the start composer on phone and desktop; the dock
header has no project picker, including while empty or showing Chats.
With Chat workspace on, a computer's closed bottom panel keeps its tab bar by
default. **Hide this bar** leaves a corner button, also used with Chat workspace
off ([RegionChromeBar](../../src-ui/src/workspace-panes/RegionChromeBar.tsx)).
Chats shows one mark for the highest priority among chats that need you, working
chats and unread replies, in that order. The corner button takes no row.
The page keeps `--closed-dock-size` free at its end,
so whatever is under the button scrolls clear of it, and a page that fills its
height ends above it. Above a page's Save bar it moves up. Drag it up, or press it,
to open the dock.
The desktop inbox and the phone's dock bar share
[NewChatAction](../../src-ui/src/components/NewChatAction.tsx).
An open desktop dock or visible full-screen Chat pane with no conversation
shows the [start composer](../design/chat-composer.md) directly. The composer
offers setup if no Agent is ready. Phones open the Chats list first.
The mobile bar uses the same conversation-plus glyph to open a full-screen
draft. Both forms retain a 44px minimum target and an accessible name.
In a reply, [AgentModelChip](../../src-ui/src/components/agent-model/AgentModelChip.tsx)
opens the Agent & model picker directly. A wide composer shows the agent rail,
model list and options side by side. Narrow composers and phones keep the
vertical agent rail beside the searchable model list with a single footer for
run options, Autopilot and approvals. The Effort pill shows the current setting
and expands inline to edit effort and speed or check the context window.
Controls wrap when labels need more room. New chats use [ComposerRunControl](../../src-ui/src/components/ComposerRunControl.tsx).
On phones, replies put attachments and draft actions in `+`, with the Agent
mark and Mic beside the text; Send takes Mic's place once there is a draft, and
Stop shows during a turn. That one mic opens a Voice
menu (**Dictate**, and **Talk with** the agent's name) instead of standing
beside a separate Talk control. The bar sits a small inset in from the screen edges. During a turn, typing moves Stop beside
Queue or Steer above the draft. Without the Chat workspace preview, a Project chat offers **Open in Chats**, which opens that chat on the Chats page: the desktop header keeps a button for it, and a phone's chat menu lists it. With the preview on it is not offered; a plugin layout that owns the chat keeps its own entry.
The new-chat composer's controls are one row at every width from 320px:
Attach, voice and More, then Agent & model, then Start with its whole label.
Agent & model shows the Agent above the short model name in a narrow bar
(**GLM-5.4** for `zai-coding-plan/GLM-5.4`). Where the names cannot fit,
the marks and caret still open the picker. The accessible name keeps the
full selection. A removable chip, a second start action or **Sign in and start**
moves the start actions to a second row
([design](../design/chat-composer.md)). Targets remain at least 44px; picker menus are edge
sheets on phones with their own
scrolling list. Creation controls remain outside the scrolling lists. The mobile Chats list presents
Input/Approval compactly and keeps reasons readable in full through details;
Git and PR data are read only when that details surface opens.

A page's one creation action uses
[PageCreateAction](../../src-ui/src/components/PageCreateAction.tsx): the
labelled primary button in the page header on desktop, and on phones a floating
round "+" in the lower right, so the stacked header does not give it a row of
its own. The "+" is [CreatePlusButton](../../src-ui/src/components/CreatePlusButton.tsx),
the same control the picker footers use. It keeps the label as its accessible
name, sits on the floating-action layer above `--dock-bottom-clearance` (dock,
safe area and on-screen keyboard), stays below dialogs, and hides while a
maximized chat or a detail sheet fills the screen. Use it only for creating
something; Connections is the first adopter.

The mobile chat header keeps the conversation title on one line with the
assistant beneath it. Coding omits the repeated conversation crumb on its chat
page; a pane keeps the way back to the chat, the breadcrumb on a computer and
Back on a phone. Conversation switching remains directly
reachable. Choose the Project in the new-chat composer; the active conversation
keeps its original Project. A phone browser retries an unavailable Station without reloading, and
rechecks on foreground or network return. A refused credential waits for explicit
pairing; Request access opens the selected Station directly. Pairing inputs keep
a 16px floor on phones to avoid Safari zoom, and the dialog includes its padding
inside the available width. A disconnected
device sees one **Connect to your Station** screen in a single column on every
width: the steps and the code form inline, with a sticky 48px Connect on a phone,
then quieter rows to ask for access or to get Station. Nearby discovery and saved
Stations are on the Stations page, not this screen.

The collapsed mobile chat-list bar’s **New chat** uses an icon-only chat-bubble-plus control in
the same toolbar button family as its neighbours, retaining its accessible
name. Source and component checks establish these placements and disabled
states. The relay UX screenshot harness omits the real dock and uses stubbed
data, so its geometry does not qualify dock/keyboard clearance, native operator
flow, physical devices or a released Nightly.

Shared panel entrances fade and translate upward by `--k-space-4` on mobile,
without scaling touch targets. Existing surfaces with a directional entrance
keep their own motion. The global reduced-motion reset still applies. Under
Appearance's **Expressive** motion, backdrops also fade in and a closing
dialog, sheet or menu fades out on an inert copy while the real surface
unmounts at once
([motion](../design/motion.md#expressive-component-transitions)). Source
rules describe the treatment; browser checks at narrow widths, both themes,
long content and short heights establish whether controls remain reachable.

Expanded activity opens in a popup anchored above the composer so the transcript cannot clip child links or Cancel. The anchored popup appears at its measured position. The status pill’s entry, body morph and in-place details entrance use backwards fill in
[their stylesheet](../../src-ui/src/components/status/live-status.css). Their
final frame matches the resting opacity and transform, so completed effects
release instead of retaining an animated stacking context. Exit and celebration
effects retain their terminal frames; running status loops keep their existing
lifetime. The Gallery regression observes the rendered pill through the Web
Animations API and checks its resting styles after completion. Its visually
hidden live announcement is anchored at the document origin so the body portal
cannot add a scroll row below a dock that fills the viewport.

### Phone app toolbar

On a phone the Station chip shows its dot and a chevron, with a warning triangle
in place of the dot while the Station has a notice. In words it says only
**Offline** and a **Busy** that lasts three failed checks; its
accessible name carries the Station's name and any state word. The app wordmark
wraps away whole before the chip yields space, and the home logo stays. The chip
keeps the word's room free while it has nothing to say, and shows the word whole
and without the chevron, so no button moves when the connection drops. A page's
name gets the room that is left: about eight letters or more, otherwise it isn't
shown. The width decides that, not the connection.
Holding the Station chip reveals the full name. The Inbox badge shows `9+`
above nine, and the button's accessible name states the exact count.

Reserve space for the toolbar actions before sizing the breadcrumb. On direct
pane routes up to 480px wide, the Project link sits above the pane title. Long
names can truncate within that space, and leave it where fewer than about eight
letters would fit. The account button stays fully visible
and its accessible name includes the displayed initials when the account
preview is on.

[`toolbar-reachability`](../../tests/toolbar-reachability.spec.ts) checks
each visible control's center and the right gutter with a long Station name
and the capped badge, including widths on either side of the tight-gap rule.

Shared tooltips use the 12px meta size (`--st-meta`), which Compact density
keeps. Secondary metadata such as message timestamps may use 11px.

### Action rows

A header, toolbar or action row shows at most two labelled actions. Further
actions go into an overflow menu; an icon-only button with an accessible name
does not count.

Check action placement in the clean, edited and pending states. In Project
settings, Back stays beside the Project name and Save appears at the
trailing edge for a pending draft, including while viewing an autosaving
section. In a wizard, keep Continue in the same place across steps. Verify
the actual clickable area of adjacent compact actions and the keyboard focus
destination after an action disappears.

Write a row with [`ActionRow`](../../src-ui/src/components/ActionRow.tsx). It
takes a `primary` action, a `secondary` action and `overflow` items, so there
is no slot for a third labelled button. `overflowLabel` names the `⋯` trigger
and its menu. A page's own steps (Add provider, Add engine) pass `primaryFirst`, which
puts the primary action before the secondary one. An overflow item marked `tone: 'danger'` is painted as
destructive and moved last, behind a separator. An item with `checked` is a
toggle row (`menuitemcheckbox`); adding `exclusive` makes it one of a set
(`menuitemradio`), such as a merge method. `separatorBefore` draws a separator
above an item, for commands that follow a set of choices. A disabled item can
carry a `disabledReason`, shown under its label; such a row is `aria-disabled`
rather than `disabled`, so the keyboard can reach it and hear the reason, and
it refuses activation. A row with neither `primary` nor `secondary` shows the
first word of `overflowLabel` beside the `⋯` ("Manage ⋯" for "Manage Kiro
CLI"), which is then the row's one labelled action. The row's buttons and the trigger have an always-on 44px
hit area, and the trigger takes the height of the buttons beside it, so a row
needs no page-local responsive rule for its touch targets. A row's write
outcome (a `WriteOutcome` chip) goes in its `status` slot: the slot is the
row's first item, beside the action that was used, and where a header stacks
(phone width) it takes its own line under the buttons. A chip's own action
(Check, Retry) is a link-tone button and does not count toward the two
labelled actions. A `PageRow` takes the same chip in its
`outcome` slot. The rules for both live in the shared `@media` blocks of
`index.css` and `page-layout.css`.

The menu is
[`ActionOverflowMenu`](../../src-ui/src/components/ActionOverflowMenu.tsx),
which the dock header's More menu also uses. A creation menu can use its
primary caret trigger, as **New skill** does. The page header gives that
trigger the full available width on a phone. The menu is placed from measured
geometry: below its trigger when it fits, otherwise on the side with more
room, capped to that room with internal scroll, kept inside the viewport
gutters, and re-placed once per frame on scroll and resize; it closes when its
trigger scrolls out of the viewport. If its rows change while it is open, it
stays open and is placed again. Its layer is the one just above whatever
hosts its trigger: the highest z-index among the trigger's ancestors and among
the overlays it was opened from, which
[`ResponsiveDialogSurface`](../../src-ui/src/components/ResponsiveDialogSurface.tsx)
provides through [an overlay context](../../src-ui/src/components/overlay-layer.ts)
because a portal hides them from the DOM. With no such host it stays on the
navigation layer, below dialogs.

The [button-cap ratchet](../../scripts/button-cap-ratchet.mjs)
(`npm run button-cap:ratchet`) holds the same line for rows written without
`ActionRow`. It parses every UI `.tsx` file and fails when a JSX element holds
an unbroken run of more than two labelled `Button` or `button` siblings that
[its baseline](../../scripts/button-cap-baseline.json) does not record, or
when a recorded row gains one. Rows are identified by file, enclosing
component and element, never by line. A recorded row that shrinks only prints
a note; `--record` lowers the baseline and refuses to raise it or add a row.
`--report` lists every row over the cap with its labels. A baseline entry
with a `reason` is one the scan misreads; one without is a row still to fold.

The same script holds **one filled button per route view**. In a file under
`views/` or `pages/` (not a dialog), the most one component can return may hold
a single explicit primary: a `Button` with `variant="primary"` or a `button`
with a `--primary` class, wherever it is written, including inside an
`ActionRow` slot (`primary={<Button variant="primary">…</Button>}`). The arms of a ternary and early returns are
alternatives, a `Dialog` or `ConfirmModal` inside the file is its own surface,
and the other actions are secondary or sit in the overflow. The baseline's
`primaryViews` (file: count) is empty and may not take an entry; `--record`
lowers a recorded count and drops a view that conforms. The scan reads one
component's own source: a primary a child component renders is not counted
beside the parent's, so check such a view by eye. An `ActionRow` `primary` slot
does not set a variant, so it is not a filled button by itself: only the two
explicit forms count here, a `Button` with `variant="primary"` and a native
`button` with a `--primary` class. Slot counting belongs to the labelled-
action row cap above, where the `primary` and `secondary` slots each count as a
labelled action.

The scan reads source structure, not layout. It does not see actions assembled
from an array or split across components, anchors styled as buttons, whether
siblings render in one line, or how a header collapses as width shrinks.
It counts only `Button` and `button`, plus an `ActionRow`'s filled slots (one
when neither is filled) and an overflow menu that shows a word; other components that render
a button, and labels passed as props or spreads, are not seen. Tabs, menu
items, toggles carrying `aria-pressed`, `aria-selected` or `aria-checked`,
menu triggers (`aria-haspopup` bare, `true`, `"menu"` or `"listbox"`) and
title-and-description cards are not counted. A `role` or `className`
exempts only when it is a static string; a conditional or computed value
exempts nothing. An element with content between two buttons ends a run. A
ternary's arms are alternatives: the row is counted once per arm and the
largest count stands. `&&` branches all count unless the syntax tree proves
their guards exclusive: a name or dotted chain against its own `!`, or one
chain compared with literals. A guard containing `||`, `??` or a call is
never proved exclusive, so such branches are summed. A file that does not
parse fails the gate. Renaming a recorded row's file, component or class
reports it as new; edit that entry's `row` by hand.

For what the scan cannot see, a Playwright spec can count what a page shows
with [`actionRowsOverCap`](../../tests/helpers/visible-action-count.ts): the
visible buttons displaying a word, per `[role="toolbar"]`, `header` or
`.action-row`, at the viewport the spec set. Its
[own test](../../src-ui/src/__tests__/visible-action-count.rendered.test.tsx)
proves the count in Chromium, and
[the Skills journey](../../tests/skills.spec.ts) asserts it on the skill
detail header at 1280 and 390 pixels. No other screen calls it yet.

For changed behavior, use the existing owner tests and an affected caller
journey. Check initial focus, Tab traversal, Escape/backdrop, history behavior,
focus return, reachable actions, long content, both themes and keyboard-sized
viewports. Reuse [the Playwright viewport helper](../../tests/helpers/visual-viewport.ts)
for controlled geometry. Its simulated keyboard does not replace a real
browser/native keyboard run. The [testing guide](testing.md) explains how to
record PASS, FAIL and NOT_VERIFIED without turning missing prerequisites into
success.

### Context menus and holds

A right-click opens the item's own menu at the pointer. The menu key or
Shift+F10 opens it from the keyboard. Keep existing touch gestures, including
text selection and scrolling. Only wire a hold where the item already uses one.
There are four ways to connect a menu.

- **The item has a `⋯`.** Give
  [`ActionOverflowMenu`](../../src-ui/src/components/ActionOverflowMenu.tsx) a
  `handleRef` and call its `open(point)` from the gesture: automations, pull
  request rows and the Task title. The keyboard has no
  point, so the menu opens at the `⋯`; closing returns focus there. Chat
  messages open their own `⋯` menus
  ([`TurnActionsMenu`](../../src-ui/src/components/chat/TurnActionsMenu.tsx)).
- **A list draws the row in its own loop.** Mark the row or card
  `data-row-menu` and the `⋯` inside it answers a right-click and the menu key.
  It adds no touch hold. `PageRow` is marked already; Task outputs, Library
  files, saved themes and notification toasts mark theirs.
- **The item has no `⋯` to open.** Task cards, agents and Inbox messages pass
  their actions to [`useItemContextMenu`](../../src-ui/src/components/ItemContextMenu.tsx).
  The hook returns the gesture and the menu. The keyboard opens it under the
  focused control and focus returns there. Pass no actions when the item only
  opens so the platform keeps the gesture.
- **The item places its own menu**, such as an inbox row or a file in the tree:
  render `ContextMenu` at the point.

On desktop, Inbox rows, Task cards and marked rows can preload
[`RowMenuCommands`](../../src-ui/src/components/RowMenuCommands.tsx) on mouse
movement. That module builds the link commands and grouped rows and reads the
buttons beside a row’s `⋯`. If the user opens the menu first,
[`MenuLoad`](../../src-ui/src/components/MenuLoad.tsx) keeps the original
pointer or keyboard position while the commands load.
Escape cancels that opening. If loading fails, Retry appears in the same place.
The row's `⋯` button works immediately, even when the download fails.

A right-click menu starts with what people most often do with the item, even
when the item has a button for it, and ends with what removes it. It never holds
only a dangerous action. `ActionRow` marks its buttons `data-row-buttons`, and
the menu lists them above the `⋯` rows (`rowButtons`). A row with a `handleRef`
passes its own first action as `open`'s second argument. Mark a plain button that
deletes `data-danger`. Allow and Deny stay on their card, never in a menu.

An item's menu may repeat an action from the item's own page. Your own agent
offers its page's Chat, Duplicate and Delete, and a Task card offers the Task
header's moves and Copy link. Reuse the action's owner, so its limits and its
confirmation come with it: Task moves are `taskStatusMoves` and
`useTaskStatusMove`. A phone inbox row's hold opens its Details sheet; in the
phone Chats list it selects the row.

Escape closes the menu and returns focus without choosing an action. An outside
press or a wheel gesture on the backdrop closes a menu opened at a point. A
right-click elsewhere closes it and opens that item's menu instead.

macOS raises no `contextmenu` for the menu key or Shift+F10.
[`ContextMenuKey`](../../src-ui/src/components/ContextMenuKey.tsx) raises one on
the focused element there, once for the app. A field and the terminal keep the
key, and **Files** handles it itself. A Project row handles the key even before
the app listener loads. It saves a right-click, a menu key or a hold on the
Project button while its actions load. Escape or an outside press cancels the
request. A second right-click opens the menu at the new point.

Wire the gesture with
[`useContextMenuGesture`](../../src-ui/src/hooks/useContextMenuGesture.ts).
Only a finger or pen can hold (500ms, cancelled by 8px of movement or a scroll).
Opening the menu can move another item under the finger. The hook catches the
platform's long press and the click from the lift at the document. It also
blocks the first compatibility `mousedown` after that pointer lifts so the
backdrop cannot take focus and dismiss the menu. The guard ends on the click,
the next `pointerdown` or key press, or 700ms after the lift. A deliberate tap
or mouse press on the menu therefore works immediately. A press
inside what the item opened never starts a hold on the item, and a right-click
there is that surface's own. The platform's long-press `contextmenu` for the
same hold reopens the menu, which Chromium's long-press can close by moving
focus. Opens must be
idempotent. While a finger is down on
an item with a hold, the hook refuses the platform's drag and text selection there:
Android starts a draggable row's drag just before the hold completes and cancels
the touch. A mouse on the same device still drags. Set `touchHold: false` on mostly
selectable text: chat messages and Inbox messages open their menu only on a
mouse right-click, because a held finger there selects text. `useLongPress` is a different
gesture: one control whose click it owns, plus a second act behind a hold.

Links in messages and descriptions keep the browser's menu. Mark only the
link that opens the row itself with `data-item-link`. A right-click on that name
opens the row's menu just as it does on the surrounding space. Chat, Task and
Project rows use `useRowLinkActions` for Open in a new tab and Copy link when
the item has a local browser route. Shift+right-click still opens the browser's
menu.

[`wantsNativeContextMenu`](../../src-ui/src/lib/native-context-menu.ts) leaves
three cases to the platform: Shift held on a mouse right-click (`button === 2`),
a text-entry field, and a press on selected text. A menu with no pointer
(0, 0) or no button (`button === -1`) acts on a selection inside its target.
Android's WebView sends a buttonless one, just outside the selected text, when
a selection-handle drag ends. Refusing it would hide the selection toolbar
(Copy, Share, Cite) until the next long-press. The terminal opens its own
menu (Copy, Paste, Add to chat) and the guard leaves a menu it already
answered alone. Because the Shift case requires
the right mouse button, Shift+F10 opens Station's menu. On macOS that was
checked in Chromium; elsewhere it rests on keyboard-raised events reporting
`button: 0`, which jsdom tests assume and no desktop WebView run has confirmed. In the Tauri apps,
[`NativeContextMenuGuard`](../../src-ui/src/components/NativeContextMenuGuard.tsx)
refuses every other right-click that no control claimed. Without it the
WebView would offer Reload and, in nightly and dev builds, Inspect Element.
Shift+right-click is the deliberate route to the inspector. A link to another
origin gets the guard's one menu of its own: Open link (a click on the link, so
it routes the way a left-click does) and Copy link. A browser tab keeps the
browser's own menu. The behavior is covered in jsdom by the
`*.contextMenu.test.tsx` suites, `itemContextMenu.test.tsx`,
`rowContextMenus.test.tsx`, `ContextMenuKey.test.tsx`,
`NativeContextMenuGuard.test.tsx`, and the hold
cases in `useContextMenuGesture.test.tsx`, `FileTreePanel.test.tsx`,
`InboxRow.test.tsx` and `InboxRow.touchHold.test.tsx`, and was rendered in
Chromium. `phone-chats-list.browser.test.tsx` holds rows with Chromium's touch
input. A Chats row's hold was also checked in Chrome on an Android emulator
and Safari on an iOS simulator. Nothing here has been verified in WKWebView or
WebView2, or on a physical phone.

### Chat list swipe actions

The Chat workspace Feature Preview enables a left swipe in the phone Chats list.
The Swipe actions device preview enables it on touch rows in the desktop dock panel. The row reveals 72px-wide
controls, Snooze then Mark done. A swipe only reveals the
controls. Snooze opens the time choices; Mark done offers Undo. A right swipe closes the
rail. Vertical movement stays available to the scroll container, and the swipe’s
trailing click cannot open the conversation. Details and long press retain the
same actions with the preview off.

Without settlement, Mark done is browser-local inbox visibility, separate from
tab teardown, stopping work, or deleting a draft. Chats search reveals matching
items marked done, under Marked done, with Reopen. Lifecycle changes use the existing debounce; running
progress does not restore a dismissed row. Hidden Third-party sessions stay
hidden through external updates and return to normal status handling when
adopted into Station. Mark done settles an eligible owned chat; an owned chat that cannot be settled yet is put away on
this list instead. A settled chat offers Reopen.
Hide records a third-party Session on the host for the person.
The actions are available in the row, swipe tray and Details.
The swipe Snooze picker uses the dialog layer above its mobile inbox host.
On desktop, move the pointer from a Chats row into its preview to scroll
long content such as Basis. The preview stays inside the window as late
details arrive. Escape or scrolling the list closes it.
The Chromium journey in `inbox-swipe.browser.test.tsx` exercises touch reveal,
hit targets, Snooze, Mark done/Undo, preview-off recovery and desktop hover controls,
and renders 390px and 1440px in both themes. Physical-device behavior remains
unverified.

### Coding on a phone

Legacy built-in Coding links open Chat. A Project layout that declares
`presentation: 'stack'` and `primary: 'chat'` keeps Chat in its workbench and
suspends the dock’s Chat controller. On a phone, the tool picker opens a
declared pane in place of Chat. On wide screens, opening a file from Files
shows its preview beside Chat. **Back to Files** returns to the file tree
without adding a browser history entry. The workbench's chat header does not
repeat the app toolbar’s navigation and Station controls, and has no size
control: a layout's centre is not a dock, so there is nothing to size. Check
keyboard fitting on a real phone as well as in the browser emulator.

### Phone chat shell

A chat on a phone is full screen, as in a messaging app: opening one from
Home, the chat list, the drawer or a started draft maximizes the dock. The half
height is a deliberate peek. The app toolbar keeps the drawer and Station switcher
above the dock at every height. The bar's controls run toward the trailing
corner by how often they are used, where a thumb rests. The size control keeps
that corner in every state: it opens a collapsed dock full screen and switches
an open one between full and half height. **New chat** stands beside it on a
collapsed bar and on an open chat; the Chats list and an open draft do not
repeat it. **Chat actions** (⋯) comes before those two on an open bar wherever
it has a row to list, a draft included, and never as a button that opens
nothing. A collapsed bar has no Chat actions.
[`dockChromeActions`](../../src-ui/src/components/chat-dock/dockChromeActions.ts)
owns that rule for both phone bars and for the desktop bars, which keep New
chat, the size control and the menu in reading order. Collapsing a chat keeps
its title in the bar; tap the title to resume it.
A collapsed Chats list still offers Chats and New chat.
In Chats, the down arrow collapses the dock. In chat, Back returns to Chats
or, when reading a subagent, to its parent. Back wears one mark about the chats
behind the one on screen, without a number: a full dot when one needs the
person, else the turning ring while one is working, else an empty ring for
unread replies. All of it, with the numbers, is its description.
The first time a chat opens, its title, the line under it and Back show while the
rest of the bar loads
([`PendingMobileHeader`](../../src-ui/src/components/chat-dock/PendingMobileHeader.tsx)).
The controls' space is kept, so nothing moves when they arrive.

Chats floats **New chat** above the list. At narrow widths the Chats menu also
holds Search and Filter. Filters combine Station, Project and status. Hold a conversation or
choose **Select conversations** to select rows. Folding a section or a chat
removes hidden rows from the selection. Rows that stay visible keep their
selection. Reopening the group does not select those hidden rows again.
The tray offers Snooze,
Mark done and Pin; More holds Details, the IDs and Delete…. Mark done settles or dismisses each row as a single row would, and
its notice offers one Undo (and ⌘Z) for them all.
Starting or ending a selection moves no row
([`inboxSelectionStill.ts`](../../src-ui/src/components/chat-dock/inboxSelectionStill.ts)):
the finger that started it is still on the list.

The answer's **⋯** sheet lists the answer's actions itself (Provenance,
Reasoning, Add to Task) below its summary row, instead of a second **⋯** whose
popup covered the sheet title. Notifications open as a bottom sheet over a
dimmed page, exposed as a dialog; desktop keeps the anchored popover. Phone
Chats rows keep the title visible. The Project can share a line with
status, time and an optional Agent mark. Without a Project the title can move up.

A short window with a fine pointer (a desktop browser emulating a phone held
sideways) keeps the desktop shell, as `MOBILE_MEDIA_QUERY` decides. Its open
bottom dock track never takes the content row's floor, `min(35%, 160px)` of the
frame, so a page in `main` keeps room above the dock. Device emulation that
resizes only the viewport reports `pointer: fine`; it is not a phone check.


## Foldable displays

One store, [`foldStore`](../../src-ui/src/platform/fold/foldStore.ts), holds
where the display's crease is and whether the device is folded (a partially
open hinge, Book or Laptop) or flat. The iOS shell's `station-fold` plugin feeds
it on foldable iPhones and the CSS Viewport Segments API elsewhere
([native capabilities](../design/native-capabilities.md#fold-geometry)); with
neither, nothing is published and layouts are unchanged.

Layouts read the crease relative to themselves through
[`useFoldSplit`](../../src-ui/src/hooks/useFoldSplit.ts). It measures its own
element and writes `data-fold-split`, `data-fold-larger` and the
`--fold-split-start|gap|end` lengths onto it while a folded crease crosses it.
Two treatments use them; do not add a per-screen fold rule:

- a split layout puts its first pane before the crease and its second after it.
  `SplitPaneLayout` gives its list exactly the room before a vertical crease and
  hides the resize divider (unfolding restores the saved width); it snaps only
  when the list keeps 200px and the detail 280px. The dock's Chats row does the
  same with the list. Each marks itself `data-fold-aware`;
- a single column (`.fold-avoid-crease`) moves wholly into the larger side. The
  route outlet and the dock's conversation reader carry it; a column that
  contains a `data-fold-aware` layout leaves the panes to it.

The dock title stops at a vertical crease. Centered responsive dialogs keep
their scrim across the window and fit the panel to one side. Overflow menus
use the room on the trigger's side. Wide touch displays keep 44px toolbar
targets, 16px editable fields and the terminal key strip on writable sessions.
These touch rules are independent of the phone layout breakpoint.

With **Settings → Advanced → Feature previews → Chat workspace** enabled,
the usable space on each side determines what fits.

- In Book, opening the bottom dock puts the current page beside Chat when
  each side has 320px and there are no side docks. Maximize Chat for Chats
  beside the transcript. The Project sidebar uses its rail. In Coding, a
  tool such as Diff opens beside the draft when each side can spare 320px
  plus the 44px tool rail. The hinge replaces the resize handle.
- In Laptop, a partial bottom dock fits below the hinge when the main area
  has 240px above and 280px below. In a conversation spanning the hinge,
  the transcript scrolls above the draft when the body has 160px above and
  200px below. The layout releases the split when the keyboard leaves less
  room. Terminal output and touch keys can also separate at the hinge.

Opening flat releases the snap without changing the saved panel widths.
On the web, [Safari 27.1](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/)
has experimental viewport segment and posture APIs. Without geometry, the
page responds to the window size and pointer. Width alone never implies a fold.

On a folded or narrow foldable the list/detail breakpoint matters more than
the phone one: open flat in portrait, `SplitPaneLayout` is side by side from
600px of viewport, and its container rule still shows list or detail (with a
back control, not a sheet) in a container narrower than 641px.

Side safe areas are applied at the route outlet: `.main-content` pads by
`--safe-left` and `--safe-right`, as the toolbar and dock already do for
themselves. A foldable's cover display puts its status bar and camera in a
vertical column on one side (iOS 27.1's vertical bar), so without it a page's
heading and banner actions ran under that column. Fixed sheets outside the
outlet (the stacked split's detail sheet) inset themselves.

A short coarse-pointer viewport (a phone held sideways, a foldable's cover in
Tent posture) compacts the chrome: the toolbar and the collapsed dock bar keep
their 44px controls and drop the block padding around them (52px to 44px, and
53px to 45px). Both heights stay literal tokens, because the dock's snap math
parses `--chat-dock-header-height` in script.

[The fold layout journey](../../src-ui/src/__tests__/fold-layout.browser.test.tsx)
renders these in Chromium from both sources (the captured iOS replies through a
stand-in IPC, and Chromium's display-feature emulation), along with the
breakpoints, the side inset and the compact chrome. The Chromium
[chat](../../tests/chat-settings-and-task-notices.spec.ts) and
[Coding](../../tests/coding-stack-navigation.spec.ts) journeys exercise a
focused draft across posture changes and a diff opened beside Chat. The
simulator fixtures and emulation do not verify physical hardware.

## Fresh-phone welcome and initial CSS

The mobile welcome replaces the protected application tree until a real saved
Station exists. It owns the page's sole `main` landmark during that state;
saved/offline Stations retain the existing recovery shell. Its eager CSS keeps
the first screen styled before interaction: canonical safe-area variables,
44px actions, readable hierarchy and keyboard-visible disclosure controls.

The onboarding production build measured initial normalized gzip payloads of
361,843 bytes JavaScript and 54,002 bytes CSS. The welcome's 79-line stylesheet
was checked for shared primitives and dead/redundant rules; the existing global
mobile button media query does not cover every supported mobile-profile geometry,
so its touch-target floor remains. Deferring this first screen's CSS would add
an unstyled/loading transition. The CSS ceiling therefore moved from 54,000 to
57,000 under the existing 1,000-byte-step policy, preserving at least 2 KiB of
headroom without removing accessibility or setting the budget to the exact
measurement. This is bundle evidence, not a Gallery screenshot, native layout
or physical-device qualification.
