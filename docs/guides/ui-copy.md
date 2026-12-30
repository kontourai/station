# Writing UI copy

How Station's user-visible text should read, and the gates that keep it that
way. The visual and voice standard is "Voice & Writing" in
[`@kontourai/ui` DESIGN.md](https://github.com/kontourai/ui/blob/main/DESIGN.md);
the nouns are in the [glossary's user-facing labels](../glossary.md#user-facing-labels).
This guide covers the patterns Station's own copy drifted into and how to
avoid them.

Most of the problem is not hype. It is copy that narrates the system instead
of telling the user what happened.

## Rules

1. **Outcome first, in the user's nouns, plus at most one next action.** An
   error says what happened, the impact if that isn't obvious, and what to do.
   Keep it to one or two sentences, about 160 characters at most.
   - Bad: "The preview expired or its authority changed. Review a new preview."
   - Good: "This preview expired. Open a new one."
2. **No internal vocabulary.** Protocol words such as authority, admitted,
   binding (except key bindings), projection, receipt, reconcile, converge,
   durable, re-anchor, legacy, interim, canonical, seam, lease, custody,
   enrolled and "terminal state" belong in code and design docs. Issue numbers
   (`station#1234`) never belong in UI copy. "Provenance" is fine as a label
   inside an inspector, not in body copy.
   - Bad: "Next engine context re-anchored from durable history"
   - Good: "The next reply picks up from the saved chat"
3. **No defensive negations as body copy.** Say what is true. Shorten a caveat
   that is load-bearing for trust or safety; move detail into a Details
   disclosure or the inspector.
   - Bad: "Missing values are not zero." "No other answer was substituted."
   - Good: "Some values are unavailable."
4. **Don't repeat what's on screen.** Drop subtitles that restate the title or
   list the controls below them, hints that restate a toggle's label, `title`
   tooltips equal to the visible text, paragraph-length `aria-label`s, and a
   second button for the same action. For an icon-only button use
   `IconButton`: its tooltip comes from its accessible name, so don't repeat
   that name in `title`.
   - Bad: `<button title="Save">Save</button>`
   - Good: `<button>Save</button>`
   - Use a short verb when the surrounding UI names the object. Keep scope
     and consequences visible near the action. In a dialog or editor, group
     actions at the trailing edge with Cancel first and the primary action
     last. Check wrapping and tap targets on a phone in both themes.
5. **Sentence case** throughout Station, including buttons, headings, toast
   eyebrows and labels. Write "Chat settings" and preserve the spelling of
   proper names such as GitHub and Claude Code. Keep the capitalization of
   keyboard names and the proper nouns from the glossary’s casing row and roles
   clause. These are Task, Project, Station, Viewer, Contributor, Admin and Owner,
   including their plurals. Preserve the product names Basis and Do Not Track.
   The only uppercase copy treatment is one label rule for live lists. Its
   `.st-list-label` rule is reserved in `src-ui/src/index.css` and must use
   `font-size: var(--st-label)` with sentence-case source text. Use `…` for
   ellipses and `›` for settings paths ("Settings › Privacy").
   [Glossary](../glossary.md#user-facing-labels)
6. **No filler or hype:** "Let's", "just", "simply", "please", exclamation
   marks, taglines as headings, "not X, it's Y", "not just" and em-dash
   punchlines. Prefer a full stop to an em-dash aside.
   - Bad: "Nobody is watching it — which is exactly when evidence matters."
   - Good: "A scheduled job records the same evidence as work you start."
7. **Don't anthropomorphize system behavior.** A label for reported model
   reasoning ("Thinking…") is fine.
8. **Name the device through the helper.** Copy about the device the person
   is using reads `currentDeviceNoun()`
   ([`currentDevice.ts`](../../packages/connect/src/core/currentDevice.ts)):
   "this device" in the iOS and Android apps, "this computer" in the desktop
   app and "this browser" in a browser tab. Copy about the Station's own
   machine reads its `stationComputer` forms: "this computer" in the desktop
   app and a browser, and "the computer Station runs on" in the phone apps,
   as `hostLabel` already says for a paired device. Never write either noun
   directly unless the copy renders on one platform only.

### One phrase per read state

A failed read says **Couldn't load {thing}**, with an apostrophe that is
straight, and offers **Retry**: the shared `ReadFailure` (or `ErrorState` with
`onRetry`) draws it, and `useRetainedReadFailure` decides whether Retry is
offered at all. Rows already held stay, and the line of their heading says how
old they are. `HeldReadNote` shows **As of 4:52 PM** while the Station button says
**Offline**. After a failed refresh, add **Refresh** only when another attempt can help. Where the
line is short the time goes first. Two lists in one column with the same time
say it once. A list never says "Offline" itself; the Station button does. Do not
write "Could not load",
"Unable to load", "Failed to load" or a sentence telling the reader to try again
in a moment: the Retry control already says it. "could not be loaded" and
"couldn't be loaded" count as the same slip.

A narrow list such as the sidebar passes `mark="glyph"` to the family
(`ReadFailure`, `ErrorState`, `Empty`): a bare mark, no badge box, and the label
in body type. An empty row in such a list has no mark and reads as one more
muted line. The rule lives in `state-family.css`; a list does not write its own
`.error-state` or `.empty` overrides. On a phone the family's Retry and the held
note's Refresh are 44px targets.

### Work status

Use the shared work words and marks on chats, runs and Task status displays.
Working uses an orbit, Needs you uses an exclamation mark, Idle uses a muted
dot, Archived uses an archive box, Canceled uses a square, Failed uses a cross,
and Cut off uses an information mark. The warning triangle asks a person to act:
work a restart interrupted has it. Amber (`--st-warning`) means that something
needs the person, in every colour theme. A quiet run and a cut-off reply are
neutral, because nobody has to act. Keep approval and question details in the
existing actions and details views. Use the resting mark for dense rows and
chips. Automation schedules, Task lane headings and engine health use their
own labels. [Shared glyphs](../../src-ui/src/components/status/LiveStatusGlyph.tsx)

### Keep load-bearing copy

Trim it; never delete its meaning. That covers billing warnings, privacy and
usage-sharing disclosures, security refusals (full access, key revocation),
data-loss and destructive-action confirmations, the boundary that review
findings neither approve nor block a gate, and uncertainty that changes what
the user should do ("This may already have run. Check before retrying.").
DESIGN.md says not to hide uncertainty for visual cleanliness: state it
plainly.

## Gates

Each ratchet counts findings per file and per finding kind, and fails only when
a count grows or a new file has findings. A shrinking count passes and prints a
hint to tighten the baseline. All of them run in `npm run gate:ui-contracts`
and the pre-push static gates.

| Gate | Fails when a file gains |
| --- | --- |
| `npm run ui-copy-length:ratchet` ([script](../../scripts/ui-copy-length.mjs)) | copy over 140 characters or over two sentences |
| `npm run ui-copy-style:ratchet` ([script](../../scripts/ui-copy-style.mjs)) | title-case copy (`title-case`), internal vocabulary (`jargon:<word>`), an issue reference, filler or `!`, "not just", `...`, emoji, an em-dash aside, a `title` that repeats the element's own visible text (`title-dup`), a failed read worded other than "Couldn't load" (`load-variant`), "Try again in a moment" (`retry-filler`), a string that opens with "Error:" or "Warning:" (`status-prefix`: the icon and tone carry severity), "HTTP 503" in rendered text (`http-status`), or visible text that is a kebab-case id on its own (`built-in`) or an id of three or more parts inside a sentence (`Failure for built-in-coding`) (`slug`: show the name), or a retired label in a work-status display (`retired-work-status`) |
| `npm run state-primitives:ratchet` ([script](../../scripts/state-primitives-ratchet.mjs)) | a bespoke empty, loading or error treatment, and a CSS rule that frames an empty state with a dashed border (the baseline's `dashedEmptyFrameExceptions` names the one allowed rule): an empty state is a row in a list and centred text in a pane |
| `npm run ui-css-slop:ratchet` ([script](../../scripts/ui-css-slop.mjs)) | a gradient, backdrop blur, infinite animation, literal `z-index` other than -1, 0 or 1, or a hex color outside a custom-property definition or a legacy-token `var()` fallback, which `lint:component-style` already counts (masks are exempt from the gradient and hex kinds); also a `font-weight` of 650 or more or bold, a literal `border-radius` (even beside a token) and a literal `box-shadow`, each also when it is the fallback of a `var()`, which move to the `--st-*` roles (counts start at today's and only fall). Type is stricter and has no baseline: a `px`, `rem` or viewport `font-size`, a size keyword (`x-large`, `larger`), viewport-only math (`calc(2vw + 1vh)`) and a `font-family` that is not a family token fail outright, in CSS, in a `font` shorthand, and in `.ts`/`.tsx` style objects, CSS strings, `el.style.*` assignments and `setProperty`, and `--update` cannot record them; `em` and `%` sizes are baselined and only fall ([theming](theming.md#station-roles)) |
| `npm run lint:component-style` ([script](../../scripts/component-style-hygiene.mjs)) | a reference to a pre-`--k-*` token (`legacy-token`, now including `--health-*` and `--status-error`), the kit's `Badge`/`StatusBadge` in the shell (`state-badge`: use `StatusChip`, `Tag` or `Count`), a retired Button variant or size (`retired-button`), a native `<select>` (`raw-select`), a shell time or date input outside the shared fields (`raw-picker`: use `TimeField` or `DateField`), the native-backed kit `Select` in the shell (`kit-select`), a shell checkbox input outside `Checkbox` (`raw-checkbox`), a native button in a row's control (`raw-row-button`: use the shared `Button`) and a solid fill that reads the kit action token instead of `--st-accent` (`kit-accent-fill`: a custom accent never reached it) and a callout whose action is a primary button or holds a second control (`callout-action`: one link), and a message that a condition inserts into the page (`loose-message` for a bare element, `inserted-notice` for an error block: use `AttachedNotice`, `WriteOutcome` or a toast), among its other kinds |
| `npm run noun-consistency:gate` ([script](../../scripts/noun-consistency-gate.mjs)) | zero tolerance: a retired noun in UI copy |
| [`current-device-noun-copy.test.ts`](../../scripts/__tests__/current-device-noun-copy.test.ts) (unit tests) | a hardcoded "this computer", "this browser", "this Mac" or "this PC" not listed in [`current-device-noun-allowlist.json`](../../scripts/current-device-noun-allowlist.json), whose entries each name why the noun is right there (desktop-only, web-only, host or not a device); an entry whose copy changed or is gone fails too |

`ui-copy-length` and `ui-copy-style` read the same copy from the TypeScript
AST: JSX text, copy-bearing attributes and properties, and other string
literals by where they are used. `ui-copy-style` also reads single-word copy in
those copy slots, and accessible names (`aria-label` and `alt`, an `ariaLabel`
prop, and `ariaLabel` or `'aria-label'` object properties), because a screen
reader speaks them. Comments, identifiers, class names, `code`/`pre`/`kbd`
text, log calls and test files are not copy. Known gap: a single-word string
outside those slots, such as `const label = 'Legacy'`, is not read, because
there it is usually an identifier.
The title-case check also covers Basis, Board, Connect and SDK UI source.
`ui-css-slop` also counts `owner-type-override`, a caller's rule that sets the
type of a shared owner's element; see
[one role, one type](theming.md#one-role-one-type).
`ui-css-slop` skips the token sheet, font faces and generated theme CSS. In
stylesheets and literal inline styles it counts uppercase and capitalize
transforms, small-caps variants, and enabled OpenType `smcp` and `c2sc`
features. It also counts direct `toUpperCase()` and `toLocaleUpperCase()`
calls in JSX text and copy props. First-character capitalization and avatar
initials retain their casing. The scan does not trace text through helper
functions or variables.

The noun gate's `RETIRED_USER_TERMS` lists "AI app", "device hub", "Station
owner", "built-in assistant", "default assistant" and "credential entry",
then the phrases the [first-release design](../design/first-release.md#words-that-change)
retires, such as "model connection", "Chat inventory" and "Fork from here". An
entry marked `pending` is tested but not yet enforced; deleting the flag
enforces it. The pairing words ("Pair a device", "Pair phone", "Connect another
device", "Approve another device", "Connect a phone or computer") are enforced:
the action is "Connect a device". So are the phone's two ways to use a code
("Scan pairing QR code" and "Scan code" are "Scan a QR code"; "Enter manually"
is "Enter a pairing code") and "square code", which is "QR code". The labels
live in `PAIRING_LABELS` in `packages/contracts/src/pairing-copy.ts`. The gate scans the Connect package's React copy owners
(`packages/connect/src/react`) as well as the shared UI tree, so a retired
phrase in its dialogs is caught; API and identifier terms such as `pairDevice`
and `/api/pairing/devices` are not copy. Single words that design also retires (Connections, Plugins,
Layout, Basis, Settle) are not listed, because they keep legitimate uses the
gate cannot tell apart. The shell is the exception for three of them: the
destination registry, the Customize frame and every file of the sidebar and the
Customize page may not name a destination, row, tab or button Connections,
Registry or Plugins. The check reads the syntax tree and compares a whole,
whitespace-normalised, capitalised value: a `label`, `title`,
`accessibleLabel` or `aria-label` property, getter or attribute, or a variable
named like `label` or `pageTitle`, written as a literal, a conditional or a
label factory, and JSX text or a literal JSX child. Paragraph prose outside a
control, a data object's `name`, ids, routes and comments are not read.

The gate reads only `.tsx` files under `src-ui/src` and
`packages/sdk/src/components`, plus the two settings registries in
`packages/contracts`. Enabling an entry does not cover copy in
`packages/connect`, in `.ts` copy modules such as
`packages/contracts/src/pairing-copy.ts`, or in server tool text, so a change
that retires a word also searches those for it.

### Fixing a failure

Rewrite the copy or the CSS. Don't regenerate a baseline to absorb new
findings, and don't move copy into a constant or a different attribute to hide
it: other attributes and multi-word constants are read too. Regenerate a baseline (`node scripts/<gate>.mjs
--update`) only to record shrinkage, or for an exception a reviewer accepted
with a reason in the pull request, such as a loading spinner that must loop.

The copy-style ratchet caps title-case findings in source copy. The CSS
ratchet caps casing changes outside the live-list label rule, nonzero
literal padding and gaps, padding that differs by 1 to 6px between two
sides of one rule or between a component's header and body, letter spacing, and `em` text sizes below 11px at the default Compact
body size and CSS math that can shrink type roles. The math check follows
custom properties in the stylesheet and token sheet. Subtraction, variable
multipliers and `min()` need a provable 11px floor. Use `StatusChip`, `Tag`
or `Count` for new chip treatments. Avatar initials use the shared 11px
floor even at smaller Text size settings.
For a failed read or task error, use `ReadFailure` or `ErrorState` with one
recovery action. The component-style ratchet counts literal alert roles
outside the shared state owner, including conditional values, local constants,
JSX spreads, `createElement` props and DOM role writes.
