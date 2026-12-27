---
status: current
subject: The Browser page has one size for every viewer, which fits the person in control; each viewer's picture and pinch zoom are local
decided: 2026-11-04
evidence:
  - kind: doc
    ref: docs/guides/browser-workspace.md
  - kind: doc
    ref: docs/reference/browser-and-devices.md
  - kind: doc
    ref: src-ui/src/workspace-panes/browser-pane/BrowserPane.tsx
  - kind: doc
    ref: src-server/services/browser/browser-session-registry.ts
  - kind: doc
    ref: src-server/services/browser/browser-fit.ts
---

# The Browser page viewport is shared; fit is per viewer

## Decision

A Browser session is one page in one browser. Its viewport (width, height,
device scale, mobile emulation), page zoom and appearance are applied to that
page with Chrome DevTools Protocol emulation in
[the session registry](../../src-server/services/browser/browser-session-registry.ts)
(`setViewport`, `setZoom`). Every viewer is sent the same screencast of it,
and agents read and act on the same page. These settings are therefore shared,
and the pane says so:

- **The page fits the pane of the person in control.** Each pane tells Station
  how big it is (`PUT /api/browser/sessions/:id/pane`), and
  [the fit](../../src-server/services/browser/browser-fit.ts) sizes the page
  when control has passed to that person, and again when their pane changes
  while they hold it. Two devices of one person are two panes, and so are two
  windows of one browser. Whichever way control is taken (a press, a key, Take
  control, its shortcut), the pane it is taken in names itself, and the page follows
  that one. A pane that closes says so. Watching changes nothing. The floating and inline views count as
  panes of their window's size. On a phone the page gets its phone layout; Chromium switches that
  without reloading, so a half-filled form stays.
- **A size chosen on purpose stays** (`fixedSize`): a preset, a rotation or an
  agent's `browser_resize` or the size it opened the page with. Taking control
  then scales the picture. **Fit to my screen** ends it: it means *this screen,
  now*, so it takes control and fits the page, and nobody is left in control of a
  page that doesn't fit. It is in the bar only while the page does not fit this
  screen, and in the ⋯ menu, which groups **Zoom**, **Appearance**, **Viewport**
  and **Rotate viewport** under **View for everyone watching**.
- **A press that takes control and changes the size does only that.** Passed on,
  it would land on something the person did not see there. On a touch screen it is a
  tap, a drag or a long press; a pinch takes no control.
- **Control changes hands before the size does**, for a fit and for a chosen size
  alike, so no action of an agent is carried out in a layout a person changes under
  it. An agent's click, hover, drag or
  scroll at a position from before a change is refused before it touches the page
  (`page-resized`), and any other answer names the new size. An agent that was told
  no size in this run is refused once. After a person, the agent goes on at the size
  it had chosen.
- A size change is waited for five seconds at most, because a page in an endless
  loop does not answer.
- A pane says **The page size changed to W × H for everyone watching.** when
  another device or an agent chose a size. A page that follows the person in control says
  nothing. The session history keeps one line while the same person's pane is
  followed, and one for every size that was chosen.
- How a frame is drawn in one pane is that viewer's own: the live view scales
  the shared frame to fit its stage, and a pinch zooms and pans only that
  viewer's picture. Nothing a viewer does to their picture reaches the page.
- A page opens at the size of the pane that opened it. That takes no control, so
  the person's agent can use the page at once; if somebody already has control, the
  page stays as it is.

## Why not a per-viewer viewport

Per-viewer layout would need one page per viewer: separate DOM state, scroll,
form input and history, which is no longer one shared session that a person
and an agent can both drive. Client-side scaling cannot reflow a page either,
so a 1280-wide page on a 342-wide phone stays about a quarter scale. Reflow is
a page change, so it stays shared and recorded, and only the person in control
or somebody's explicit choice makes one.

## Consequences

- A phone that takes control gets a readable phone layout; the desktop beside it
  sees that layout, whole, with space around it, until its person takes control.
- An agent that later reads a session opened on a phone sees the phone
  layout; the history shows who sized it.
