# Frontend patterns

These are contributor conventions and routes to current owners, not a claim
that every existing component follows one architecture. When a new pattern is
needed, verify its real callers and document it with its owner and evidence;
do not promote a one-off workaround into a repository-wide rule. Read the
[UI instructions](../../src-ui/AGENTS.md), [module map](../architecture/module-map.md)
and [SDK reference](../reference/sdk.md) before changing a shared boundary.

## Data ownership and layers

Prefer four responsibilities for ordinary remote-data views:

| Responsibility | Owner | What belongs there |
| --- | --- | --- |
| Request and query definition | SDK client/domain or query factory | Validated request/response, cache identity, refresh and cancellation contract |
| React query or mutation hook | SDK query domain | Reuse the request, expose loading/error/data or mutation state |
| Feature view model | Owning feature or plugin | Combine reads, derive display state and coordinate user actions |
| View | Component | Render those states and forward user intent |

This is a separation of responsibilities, not a requirement to create four
files for a simple feature. Streaming, local device settings, navigation,
editable drafts and command queues have their own state owners. For example,
`useLiveSurface` owns a stream and coalesced input rather than pretending frames
are a React Query result; the [module map](../architecture/module-map.md#shared-live-surface)
explains that exception.

Current SDK organization is split: `queryFactories.ts` contains shared query
configurations, `queries.ts` is largely an export surface,
`query-domains/` owns feature hooks, `client/` owns transport-facing operations,
and `query-core.ts` supplies common React Query policy. Home loads
`queryFactories.ts`, so keys that only on-demand views read belong with their
`query-domains/` owner, as the Task room's do. Context hooks in
`hooks.ts` consume host-provided values; they are not interchangeable with a
remote query. Plugin view models remain in the plugin, not in the public SDK.

## Reuse the query and transport owners

When a hook and an imperative action need the same read, use the same query
factory rather than copying its key or fetch implementation. Existing callers
include [the Agent query hooks](../../packages/sdk/src/query-domains/agentAdmin.ts)
and [the tools action](../../src-ui/src/slashCommands/tools.ts), which use
[agentQueries](../../packages/sdk/src/queryFactories.ts).

```ts
import { agentQueries } from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';

export function useReadAgentTools() {
  const queryClient = useQueryClient();
  return (agentSlug: string) =>
    queryClient.fetchQuery(agentQueries.tools(agentSlug));
}
```

This example requires the host's configured SDK and QueryClient providers.
A returned cached value is not necessarily a new server observation. Choose
freshness deliberately; do not treat `fetchQuery`, a matching key or successful
render as proof that access was rechecked.

For an ordinary component read, prefer the public hook:

```tsx
import { useAgentQuery } from '@kontourai/station-sdk';
import { ErrorState } from '@kontourai/station-sdk/error-state';

export function AgentName({ agentSlug }: { agentSlug: string }) {
  const query = useAgentQuery(agentSlug);
  if (query.isPending) return <p>Loading agent…</p>;
  if (query.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load the agent."
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  return <p>{query.data?.name}</p>;
}
```

Use the existing SDK request owner for new reads and mutations. Its
[authenticated transport](../../packages/sdk/src/client/http.ts) handles the
selected connection's credential/transport policy. A direct `fetch` copy can
lose that authority, timeout and failure behavior. Plugins consume public SDK
exports, never `src-ui` contexts or `src-server` services.

The UI clears the origin's previous header acceptance when a handshake starts.
Only the latest-started handshake at that origin may restore acceptance. Its
non-OK response, invalid JSON or transport failure leaves acceptance cleared;
an older overlapping success cannot restore cross-origin carriage.

The SDK also owns the client API protocol declaration. Cross-origin browser
requests carry `X-Station-Client-Protocol` only after a public handshake
advertises `compatibility.capabilities.clientProtocolHeader >= 1`; same-origin
and host-owned transports do not need that preflight negotiation. Use the
[shared policy](../../packages/shared/src/client-protocol.ts) for a necessary
non-SDK caller instead of unconditionally adding a custom header that older
hosts cannot preflight. A host's `426 client_protocol_unsupported` is a
compatibility refusal, not a missing credential. The
[Connect reference](../reference/connect.md) records the remaining caller gaps.

Do not run an effectful Agent/tool invocation merely because a query mounted
or refetched. Use the owning mutation/action contract and explicit user intent.
A successful HTTP acknowledgment, recorded run or cache invalidation does not
prove a provider completed an external effect. The
[Session API](../reference/session-api.md) owns foreground execution receipts;
[commands](../guides/commands.md) owns slash-command expansion and dispatch.

## Cache, freshness and failure

[query-core.ts](../../packages/sdk/src/query-core.ts) provides defaults, but
individual hooks can override them or use React Query directly. Its ordinary
`useApiQuery` default is five minutes stale time and ten minutes garbage
collection, with a registered per-key GC default taking precedence. Persisted
query families have a longer retention floor. These numbers are not universal
freshness promises.

For data changed elsewhere, follow its actual invalidation, event, polling or
explicit refresh owner. Station's cache-first defaults do not imply an automatic
refresh on focus/remount; a hook opts one read back in with
`refetchOnWindowFocus`. `keepPreviousData` is opt-in: callers must distinguish
placeholder content from the answer for the new key. Preserve loading, empty,
unavailable and error as different states.

The server announces a change once and doesn't replay it. A tab that was hidden
or lost its connection reads that data again when it reconnects. So a query key
added to the server's table of changes also belongs in `DATA_CHANGED_KEYS`
([listener](../../src-ui/src/hooks/useServerEventsListener.ts)); a test fails if
it is missing there.

For a list that can be refreshed by its reader, use
[`ListRefresh`](../../src-ui/src/components/refresh/ListRefresh.tsx). The view
supplies its current scope, the existing queries it needs to re-read, and its
background activity. Use the same action for the refresh control and touch.
Place `ListRefreshStatus` beside the control in the header and name the work
being refreshed. The status delays automatic feedback and leaves rows in place.

Wrap the primary reading surface once with `ListRefreshPull`. Home pulls from
the top of the page to refresh recent work, including Continue. On phones,
Chats pulls from the top of its scrolling list below the toolbar. Nested
scroll areas keep their own gestures, even at their top edge.
Repeated manual requests join the one in progress. Connection recovery and
provider mutations keep their existing action owners.

A list that is re-read often passes its background activity as an
[`UpdatingSource`](../../src-ui/src/components/refresh/updatingSource.ts)
rather than a flag: reading `isFetching` in the list's owner re-renders every
row each time a background read starts and ends. Home and the chat Inbox feed
theirs from `WorkListsUpdatingProbe`, a leaf whose disabled observers share the
lists' cache entries without starting a read. For the same reason, a reader
that needs only a count or a lookup from the session list selects it with
`select` ([SDK reference](../reference/sdk.md)).

Engine availability events refresh active reads of the Agents catalog and cached
connection lists, details and ACP discovery through
[useServerEvents](../../src-ui/src/hooks/useServerEvents.ts). Connection caches
refresh even while unobserved because their hooks do not refetch on mount;
disabled queries stay disabled. Credential usage and sign-in reads are excluded.
The Agents catalog and persisted model-picker data refresh while active and
revalidate invalidated answers on their next mount. Marking these queries stale
without refetching can leave failure messages visible after an engine recovers.

Protected data also needs the current request authority and cache partition.
Use existing `ApiRequestScope`/authority-key owners for that family; credentials
must never become query keys. Review both the cache result and the waiting
caller when cancellation, Station switching or access changes race a request.
An ignored rejection is not evidence that stale private content cannot return.
For Station's host integration, follow
[authorityNamespace](../../src-ui/src/lib/authorityNamespace.ts) and
[query persistence](../../src-ui/src/lib/queryPersistence.ts); do not invent a
plugin-owned substitute for those boundaries.

## View models and components

Keep domain derivation near its feature. A useful view model combines named
reads and actions, returns explicit pending/error/ready states, and avoids JSX.
Views render those states and invoke actions. Avoid an extra abstraction that
only renames every query field, and avoid forcing domain-specific behavior into
the SDK because two components happen to render it.

The existing size convention uses 300 lines as a review point, 300–500 as a
reason to consider extraction, and over 500 as a requirement to extract coherent
responsibilities. Line count is not a correctness test or permission to create
thin pass-through hooks. Extract a real interface: a query/command owner, a
state machine, or an independently useful component. Keep loading and failure
behavior visible after the split. Lazy UI must use the owning pending/error
boundary rather than disappearing while a chunk loads.

A section whose settled height depends on its data (an unopened Project room
is one line, an open one its latest messages) cannot size a placeholder for
every outcome. [settled-height.ts](../../src-ui/src/lib/settled-height.ts)
remembers, per device, the height each such section last settled at:
`useSettledHeightRef(id)` records the settled element's border-box height, and
the loading state reads `settledHeight(id)` and holds that height with
overflow hidden. With no remembered height it keeps its ordinary placeholder.
Put the width class in the id when the layout differs by width. An element in
a row whose neighbours move when it arrives (the Project header's branch tag)
records its width instead, with `useSettledHeightRef(id, 'inline')`, and holds
it as an inline size; its id names it as a width. The memory is
one `localStorage` entry, `station.settled-heights.v1`: the 48 most recently
settled ids mapped to whole pixels, written at most once a second and on
`pagehide`, ignoring changes under 2px. It holds no content and is never sent.
The Project room, the Project repositories section, the Project Overview's
lists and New chats start on card, and the Project header's branch slot use
it.

Navigation and editable drafts have dedicated owners. Project layout changes
flow through canonical navigation/layout actions. A feature with unsaved state
registers `useUnsavedGuard`; ordinary `navigate` already enters that guard, so
wrapping the same navigation again produces duplicate prompts. Local actions
that do not navigate may use the guard explicitly. See
[UI instructions](../../src-ui/AGENTS.md) and the relevant owner tests.

## Styling and responsive behavior

Before adding markup or CSS for a surface, check the shared primitive and
recipe owners below. Reuse a matching pattern and keep domain-state derivation
with its feature. A new rule should have real consumers and one style owner.

- On framed routes, `PageFrame` supplies the outer gutter. For settings-like
  content, compose [PageSection](../../src-ui/src/components/PageSection.tsx)
  and [PageRow](../../src-ui/src/components/PageRow.tsx). The row owns its
  label, density-sensitive description and internal spacing. Compare the
  description at both densities before adding a feature override.
- A row with one way onward at its end (a run's "Open in chat") is a link row:
  `.page-link-row` on the row, `.page-link-row__target` on its link, the link's
  words in `.page-link-row__label` and an `ArrowRightGlyph` in
  `.page-link-row__chevron` ([page-layout.css](../../src-ui/src/views/page-layout.css)).
  On a phone the whole row is the link, with a trailing chevron and no link
  words; wider screens show the words. The Automation page's run log uses it
  ([AutomationRunsSection](../../src-ui/src/views/schedule/AutomationRunsSection.tsx)).
  A page never adds its own phone breakpoint for this.
- Something an agent proposes in chat (an automation, an appearance, device
  access) uses [ProposalCard](../../src-ui/src/components/chat/ProposalCard.tsx):
  title and status, then facts, then the card's own text, then one
  `ActionRow`. The card keeps its data, approval behavior and words; only the
  frame is shared. A Task proposal has its own card, "Make this a Task?".
- A card has one inset, `--st-card-pad`. `PageSection` uses it for its header
  and body (`--page-section-inset`), so a title and what it heads share an edge;
  a page that needs another inset sets that one property. Content on a flush
  page takes the page's gutter from `page-frame__body-inset`.
- Pass one compact button or link directly to the `PageSection` actions slot.
  It shares the title line whenever it fits, with the description underneath.
  Larger groups wrap at the available section width. Keep phone targets at
  least 44px tall and check the narrow pane inside a desktop window too.
- Use `PageSectionGroup` for a named group inside a settings section. It owns
  the space above the group, heading size, and gap before its controls.
  Avoid browser-default heading margins and nested cards inside a settings card.
- `StatusSummary` (`src-ui/src/components/StatusSummary.tsx`) groups a resource
  name, version, status badge, and subdued check time. Desktop and server
  updates use it in both Updates and System settings; `compact` makes it one
  row (prose version, relative check time, one `action`) for Updates. Pass the
  badge from typed state; a different app/server version alone is not an
  available update.
- `content-stack` (`src-ui/src/styles/layout-recipes.css`) gives ordinary
  semantic children one token-based rhythm and resets their direct margins.
  Add `content-stack--sections` for divided sibling `section` elements. Keep
  paragraphs, lists, and field groups semantic instead of spacing each child
  with feature-specific margins. This recipe is opt-in; it does not reset
  unrelated pages or long-form prose.
- **Review the whole screen.** At 320px, 390px and desktop, compare the
  resting, expanded and saved states with a shipped sibling in both themes.
  At 125% text, verify that words stay intact and actions wrap as a group.
  Follow the eye from the task to its result. Remove a duplicate frame, label
  or secondary control before making a target smaller. Put occasional choices
  behind a disclosure. Keep equal gutters and more space between groups than
  within them. Check keyboard focus, touch, empty states and recovery separately.
- **A message that appears must look like one.** Anything that comes, changes
  or goes because of an action or an event (failed, saved, refused, offline,
  a limit, a check) belongs to the control or panel it is about. It moves
  nothing: use space already reserved, a strip attached to the control, the
  panel's own header or footer, or a toast. Give it the notice color and icon,
  a short fade that respects reduced motion, one announcement and the next step
  beside it. Show a visible reaction when the same action fails again. Never
  put it between blocks as body text. Compare positions before and after: a
  screen that shifts when a message arrives is not done. Permanent help, hints
  and empty states are not messages.
  [`AttachedNotice`](../../src-ui/src/components/state/AttachedNotice.tsx) shows
  it on a field, row or box: it takes over a line that is always there, or lies
  over an edge where there is none. On a card in a list or column it stays
  inside that card (`side="top"`), in few enough words for the narrowest one.
  The result of a write beside its button is
  `WriteOutcome`. A toast is for a message whose place is gone or elsewhere,
  never a second copy. `npm run lint:component-style` refuses a new message
  outside these pieces; a state that is there when the page opens goes inside
  `LastingState`. The check reads structure and names, so it misses a text
  chosen inside one permanent element.
  [`expectNothingMoves`](../../tests/helpers/no-movement.ts) proves in a browser
  test that a screen holds still, whatever the message is made of.
- **What stops a chat stands in its status row,** with one button that opens the
  place where it is answered; the count of the same thing opens that place too.
- **Show what changes.** Use previews for spacing, proportions and appearance.
  For a short list, show the value and an icon on a choice trigger. Use a
  labelled switch for an immediate setting. Reserve the shared `Checkbox`
  for choosing several items. Reorder with a grip, a tap alternative and
  keyboard controls. Give the shared owner the behavior and verify its callers.
- `ActionRow` owns action order, wrapping and gaps. Align editor and dialog
  actions to the trailing edge, with the primary last. Keep guided steps
  in reading order and row-specific actions beside the item they affect. Give the main action
  the filled `Button` treatment. Keep navigation beside the title or in the
  dialog header. Use secondary or ghost variants for other actions, choosing
  an outline when a text-only choice could be mistaken for a label. Group
  related controls at one size. Desktop and server updates share this row.
- Search fields use `Input` from `@kontourai/ui/react`, or its global
  `control control--input` classes when the caller needs a native input ref.
  `filter-toolbar` places an ordinary control beside compact actions and lets
  the control shrink. Hosts add placement spacing; borders, focus, typography
  and control height stay with the shared control contract. The global input
  recipe honors the shell's 44px mobile target floor.
- Use `Field` for form labels and hints. The kit's `Select` still opens a
  native picker. For new shell controls use a shared choice menu or a visual
  segmented control. Use `SearchableChoice` for long lists. Check focus
  return, keyboard navigation and the selected value after reopening.
- Use `TimeField` for a time and `DateField` for a date, or a date and time.
  With a mouse `TimeField` takes a typed time and offers half hours; with touch
  it opens the system's own picker. `raw-picker` in
  `npm run lint:component-style` fails a time or date input anywhere else.

These patterns remove duplicated presentation without making status or
authority decisions globally. For example, a header can show a verified
server release as current while the app has its own, separately newer release.

Use Kontour UI's semantic `--k-*` tokens for new styles, following the
[shared design rules](https://github.com/kontourai/ui/blob/main/DESIGN.md):

```css
.feature-card {
  background: var(--k-bg);
  color: var(--k-text);
  border: 1px solid var(--k-line);
}
```

The [theming guide](../guides/theming.md) explains the existing Station aliases
and their cascade. Keep decisions marked OPEN in the shared design rules
unresolved. Static layout and
visual styling belong in CSS classes. Dynamic geometry and CSS custom-property
values can legitimately use `style`; `ResponsiveDialogSurface` is an existing
example. Do not ban its measured viewport/anchor values or replace them with
hardcoded offsets to satisfy a blanket “no inline styles” slogan.

Chrome shares one invalidation set across every `:has()` that sits outside its
selector's subject (`.a:has(.b) .c`). Because `:has()` arguments here include
attribute selectors, any element insertion or removal, or a textarea's text
rewrite, can restyle every element in the document that matches one of those
subjects. Give such a subject a class, id or attribute, never only a tag or a
`:not()`; [has-invalidation-scope.test.ts](../../src-ui/src/__tests__/has-invalidation-scope.test.ts)
enforces this and lists the one reviewed exception. For the same reason, work that runs on every keystroke or frame
should avoid inserting and removing elements.

Map a status value to a tone with the helpers in
[station-tones.ts](../../src-ui/src/components/kontour/station-tones.ts) and
render it with `StatusChip` (`components/StatusChip`): a dot, a soft fill and the
tone's ink, which always shows the label. A kind or scope is a `Tag` and a number a
`Count` (`quiet` for a row's own count, `attention` for one that needs the person).
Use sentence case for chip and badge labels in the shell and panes. The only
uppercase treatment is the [live-list label](../guides/ui-copy.md#rules).
The chip reads the five state tones of the role layer, `--st-success`,
`--st-warning`, `--st-danger`, `--st-info` and `--st-neutral`, each with `-ink`,
`-soft` and `-line` partners; they derive from `--k-positive`, `--k-caution`,
`--k-negative`, `--k-active` and `--k-neutral`, so colour themes recolour them.
Station still restyles the positive, caution, negative and active `.tone-*` classes
with AA-checked pairs for markup that has not moved. A custom status style uses
the `--st-*` tones and always carries a text label: color only reinforces it.
A write ends on one chip beside its control: `WriteOutcome`
(`components/WriteOutcome`), driven by `useConfirmedWrite`
(`hooks/useConfirmedWrite`). The chip reads **Saved**, **Saving…**, **Checking…**
while a read is under way, **Couldn't confirm** with **Check**, **Not saved**
with **Retry**, or the fix for a refusal a retry cannot change (**Name taken**
in danger, with **Use {name} 2**). **Saved** needs proof the write landed;
**Not saved** needs proof it was refused: the Station's own `persisted: false`,
whatever the status, or a structured code the caller names with `refusal`. Anything else is
read back first (`readBack`, which answers `applied`, `absent` or `unknown`,
each under its own deadline). Only `applied` ends **Saved**. A read that
succeeds but shows no sign of the write (`absent`) is still **Couldn't confirm**
(its hover says Station found nothing), because a stale read proves nothing, and
**Check** reads again. **Check** never sends the write again unless the caller
passes `replayable`, which is true only when the Station promised to answer a
repeated request key with the first result (`capabilities` on
`GET /scheduler/providers` includes `request-key-replay`).

**Station finds out by itself** in new work and wherever a screen has moved: use
`useSettledWrite` (`hooks/useSettledWrite`) with `SettledOutcome`
(`components/SettledOutcome`), not `useConfirmedWrite`, which goes with its last
caller. Nobody presses anything to learn how a change ended. When an answer gets
lost (a timeout, a gateway error, a lost connection), `settleWrite`
(`lib/confirmed-writes/settle-write`) reads with growing pauses, and at once when
the connection, the page or the Station returns, until it knows. It reads
**Saving…** after a moment, **Still saving…** once it takes longer, **No answer
yet** when the answer got lost, **Saved**, or **Not saved: Another device changed
it.** with **Save again**.

- A refusal must never look like a lost answer. The route says `persisted: false`
  whenever it refuses before anything is stored or started, and the SDK throws
  `envelopeError(response, body, fallback)`, which keeps it. A plain `Error` there
  makes the page wait for an answer it already has.
- In a list every row has its own `useSettledWrite`, so one row never locks the
  others. Test it refused, lost, slow and done, each time with a second row.
- **Saved** needs proof the write landed: its own answer, or a read that shows
  this write's effect (`readBack` answers `applied`).
- **Not saved** needs proof it did not: a refusal as above, or a read without the
  effect from a Station that was started again since. A missing effect on the same
  running Station proves nothing, because a save can wait behind a long change.
  Nor does refusing a second sending: the first may be the reason for it.
- Station sends a write again by itself only when it recognizes the second request
  for certain: its id is stored in the same step as the effect, survives a
  restart, and is kept for longer than the page repeats it. Then the caller passes
  `replayable`. A plain value qualifies too, while the Station still holds the old
  one (`settleAccountPreference`). Everything else is only looked up: an id held in
  memory, or an effect outside Station such as a run, an engine, GitHub, a payment
  or a sign-in.
- What none of these settles becomes the person's decision, never a check: **Not
  saved yet** with **Save again**, or **No answer** when no read can show the
  effect. Reading goes on, so it can still end **Saved**.
- Leaving the screen does not stop it. Name the change with `what`; if it turns
  out not to be saved, the person is told where they are. `keep` fills a form again
  after a reload. Never use it for a form with a secret field.

- The reason Station gave stands in the sentence. Amber with a second try where one
  can help; red without it where it can't, such as a missing permission. A reason
  only a developer can read (`isPlainReason`), and what two lines can't hold, is
  behind **Details**.
- It lies over room that is there already, so nothing moves. A `PageRow` takes it as
  `outcome` and shows it over the gap below the row. The other places (a page's
  buttons, a phone's bar, a card) are in `SettledOutcome.css`; a new one needs its
  own rule there. Pass `dismissible` where it covers something.

Name the words of `WriteOutcome` with
the `DELETE_WORDS`, `RUN_WORDS` or `INSTALL_WORDS` sets; `SettledOutcome` takes its
own `words`. The chip of `WriteOutcome` sits beside its
control, in the slot the layout gives it (`ActionRow` `status`, a dialog
footer or a card with `lead`), and its responsive rules live
in the shared `@media` blocks only. `WriteOutcome` renders the chip as one
element and puts an `id` you pass on it, never on a wrapper, so `lead` makes it
the footer's own child in every host. While the chip says **Saving…**,
**Checking…** or **Deleting…**, the primary button keeps its resting label,
unavailable and `aria-busy`: a pending write is said once, by the chip. A tool call's outcome is derived once in
`toolCallOutcomes` (`components/chat/tool-call-labels`): one word and one tone
each. A call a person or Station refused reads **User denied** or **Blocked by
Station**, after a reload as well, and never also **No result recorded**, the one
phrase for a call with no result. One a person allowed also reads **Allowed**,
and one nobody decided in time **Expired**. Where Station recorded who decided
(`approvalDecidedBy`, `InputRequestRecord.decidedBy`), the name follows.
Check `node_modules/@kontourai/ui/tokens/tokens.css` before using a token that
is not listed here. Existing components also use the older Station variables
in `src-ui/src/index.css` (`--text-primary`, `--bg-secondary` and similar);
never hard-code hex colors.

Use Station's `Button` and `Dialog` for standard actions/chrome, and the public
package primitives where that surface already adopts them. A custom
`ResponsiveDialogSurface` needs its own visual styles. Follow the
[responsive guide](../guides/responsive-ui.md) for layers, safe areas, focus,
viewport geometry, touch targets and inventory requirements. Structural tests
and tokens do not prove computed contrast or phone interaction across the app.

## Shared components and engine identity

Confirm a destructive or significant action with
[`ConfirmModal`](../../src-ui/src/components/modals/ConfirmModal.tsx), never
`window.confirm()` or `window.alert()`; a guardrail scans for the native
dialogs.

```tsx
import { ConfirmModal } from '@/components/modals/ConfirmModal';

<ConfirmModal
  isOpen={showConfirm}
  title="Delete Item"
  message="This cannot be undone."
  confirmLabel="Delete"
  cancelLabel="Cancel"
  variant="danger"
  onConfirm={handleConfirm}
  onCancel={() => setShowConfirm(false)}
/>
```

Render an Agent's icon with
[`AgentIcon`](../../src-ui/src/components/icons/AgentIcon.tsx)
(`<AgentIcon agent={agent} size={20} />`) instead of checking icon URLs or
rendering an `<img>` yourself.

Never infer an engine from an Agent ID prefix. The Agent catalog exposes
`engineId`, `engineDisplayName` and `engineConnectionType`; test
`engineConnectionType === 'acp'` when the connection method matters. The saved
connection ID is `execution.agentConnectionId`, not the Agent ID or a legacy
`source` discriminator. Execution requests name the Agent and let the server
resolve that binding, and user-facing copy names the engine.

A bound Agent's `engineId` comes from its connection's static identity (the
Adapter's engine, or `'acp'`), not from the live connection inspection, so a
failing or slow inspection does not remove it; `engineDisplayName` and
readiness still need the live read (#3355). When an Inbox row's Agent resolves,
is bound to an engine connection and still reports no `engineId`,
`inboxRowIconAgent` draws the engine that the row's own execution recorded
(`HomeWorkItem.provider`). It does so only when that engine has a bundled mark,
and never for an ACP-bound or unresolved Agent.

## Messages and locale formatting

[src-ui/src/i18n/](../../src-ui/src/i18n/) holds Station UI's message catalog
and locale formatters. It covers the route shell's loading, stalled-route
recovery, chunk, authority and generic error states, and the citation **Cite**
labels (which the page also sends to the native selection menu). English is the default. Settings rows use their own
`SETTINGS_MESSAGES` table in `views/settings/settings-catalog.ts`.

- Read a message with `const { message } = useLocale()` and call
  `message('route.loading')`. Placeholders are written `{name}` and passed as
  an object; TypeScript requires exactly the template's placeholder names. At
  runtime a template with placeholders throws on a missing or extra value; a
  template with none returns unchanged and ignores any values passed.
- `useLocale()` also returns `formatDate`, `formatNumber` and `compare`, cached
  `Intl` formatters for the current locale.
- Add a key only to `catalog.en-US.ts`. The pseudo-locale catalog
  `catalog.en-XA.ts` is derived from it, and a test keeps the two key sets
  identical.
- The `no dead catalog keys` test in `i18n/__tests__/LocaleContext.test.tsx`
  requires the keys called from `RoutePendingSkeleton.tsx`,
  `RouteViewBoundary.tsx`, `CitationSelectionToolbar.tsx` and
  `CitationPill.tsx` to equal the catalog. When another file starts using
  `message(...)`, add it to that test's file list.
- Check layout against longer text with the pseudo-locale: open a development
  build with `?locale=en-XA`. Production builds do not include it.

### Interface languages

**Settings → Appearance → Language** stores the choice on this device.
English, Spanish, Japanese and Arabic can be selected directly. **Use device
languages** follows the first supported entry in `navigator.languages`,
including its region for dates and numbers. An unsupported list uses English.

- The [build step](../../scripts/ui-messages.ts) finds text in components and
  looks it up by its English sentence. Keep technical values and user content
  outside the lookup. A literal `lang` or `translate="no"` excludes an element.
- Arabic sets the document direction to right-to-left when the catalog arrives.
  Use logical CSS properties and isolate names, paths and values from the
  surrounding sentence. Check a phone width and the full desktop screen.
- [`LocaleProvider`](../../src-ui/src/i18n/LocaleContext.tsx) loads one
  word list on demand. A sentence without a translation shows in English, as
  does the whole page when a list cannot be downloaded. The language picker
  and the Japanese and Arabic views load a separate font stylesheet. After
  extending those lists, regenerate coverage with
  [subset-ui-fonts.py](../../scripts/subset-ui-fonts.py).
- `npm run i18n:check` runs with the UI contract gates. It fails when a
  component cannot go through the build step or a translation loses a
  placeholder. Missing translations never fail it. It counts them and, for
  the files a branch changes, names the sentences that need words later. Add
  `-- --list` to see all of them.
- The build step finds plain text and simple templates in JSX. For a sentence
  built elsewhere, use `const text = useUiMessages()` with a tagged template.
  For a fixed list of labels, use `const text = useUiLabels()` and wrap each
  English label in `text('…')`. Keep values, route IDs and names supplied by
  people outside the lookup. Translate each complete sentence so other
  languages can change the order of its placeholders.

## Package boundaries

| Need | Public boundary |
| --- | --- |
| Stable Agent, Project, Pane, tool or notification shape | `@kontourai/station-contracts/*` |
| Station requests, query hooks and host context hooks | `@kontourai/station-sdk` or its declared subpath |
| Connection/pairing/discovery host integration | `@kontourai/station-connect` inside Station's owning integration |
| Config parsers, build or Git helpers | Explicit `@kontourai/station-shared/parsers`, `/build`, `/git` subpaths, in the appropriate runtime |
| Shared visual tokens/primitives | Kontour UI's public package exports |

`packages/connect` owns saved Station connections, pairing, discovery and
transport lifecycle; SDK requests consume the selected connection. A reachability
candidate is not a trust grant. Connect is private in this checkout; use its
owning Station integration rather than assuming current publication as a plugin
dependency. Its [README](../../packages/connect/README.md) and
[reference](../reference/connect.md) own supported host setup and hook shapes;
copying an old provider snippet without its current credential/storage setup is
not a complete integration.

`packages/contracts` owns canonical cross-package types. Shared runtime helpers
use explicit subpaths; do not import helpers from the bare shared root or assume
every Node parser/build helper is browser-safe. Never copy server-only plugin
permission logic into an extension. See [plugin authoring](../guides/plugins.md)
for supported build/install/approval workflows; removing and reinstalling a
plugin is not a generic hot-reload instruction.

## Logging and verification

Station UI's [logger](../../src-ui/src/utils/logger.ts) exposes namespaced
`log.context`, `log.api`, `log.chat`, `log.workflow`, `log.plugin` and `log.auth`
functions backed by `debug`. `localStorage.debug = 'app:*'` enables those names;
development enables them by default when no selection is saved. Do not use
production `console.log` or log credentials, full private messages or arbitrary
API payloads. Plugins must not import this private UI module.

Before changing code, run `npm run gate:for -- <paths>`. Run the selected
existing tests through `npm run test:focused -- <files>` and the appropriate
typecheck lane when types change. A hook fixture proves its declared seams;
real layout, keyboard behavior, native transport and provider effects require
their own caller evidence. Add a new test only when it reaches a meaningful
failure the existing owner suite does not cover.
