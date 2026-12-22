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
and `query-core.ts` supplies common React Query policy. Context hooks in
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

export function AgentName({ agentSlug }: { agentSlug: string }) {
  const query = useAgentQuery(agentSlug);
  if (query.isPending) return <p>Loading agent…</p>;
  if (query.isError) return <p role="alert">The agent could not be loaded.</p>;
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
- `ActionRow` owns action order, wrapping and gaps. Give the main action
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
- `Field` and `Select` from `@kontourai/ui/react` own labels, hints, control
  geometry, and the select chevron. The select retains native keyboard and
  mobile behavior. Do not add a bare select with separate border, padding,
  and caret rules when this published control fits.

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
**Not saved** needs proof it was refused: the Station's own `persisted: false`
on a 4xx, or a structured code the caller names with `refusal`. Anything else is
read back first (`readBack`, which answers `applied`, `absent` or `unknown`,
each under its own deadline). Only `applied` ends **Saved**. A read that
succeeds but shows no sign of the write (`absent`) is still **Couldn't confirm**
(its hover says Station found nothing), because a stale read proves nothing, and
**Check** reads again. **Check** never sends the write again unless the caller
passes `replayable`, which is true only when the Station promised to answer a
repeated request key with the first result (`capabilities` on
`GET /scheduler/providers` includes `request-key-replay`). Name the words with
the `DELETE_WORDS`, `RUN_WORDS` or `INSTALL_WORDS` sets. The chip sits beside its
control, in the slot the layout gives it (`ActionRow` `status`, `PageRow`
`outcome`, a dialog footer or a card with `lead`), and its responsive rules live
in the shared `@media` blocks only. `WriteOutcome` renders the chip as one
element and puts an `id` you pass on it, never on a wrapper, so `lead` makes it
the footer's own child in every host. While the chip says **Saving…**,
**Checking…** or **Deleting…**, the primary button keeps its resting label,
disabled and `aria-busy`: a pending write is said once, by the chip. A tool call's outcome is derived once in
`toolCallOutcomes` (`components/chat/tool-call-labels`): one word and one tone
each. A call a person or Station refused reads **User denied** or **Blocked by
Station**, after a reload as well, and never also **No result recorded**, the one
phrase for a call with no result.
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

Station starts in US English. The [Language preview](../user/settings.md#language)
in Settings → Appearance uses the device setting `experimentalLanguage`.
Developer tools has no effect on the selected language.
[LocaleProvider](../../src-ui/src/i18n/LocaleContext.tsx) loads one catalog
on demand. English remains usable during the download and after a failure.
Only **Use device languages** reads browser preferences. It follows
`languagechange`, skips invalid and unsupported tags and keeps the region
for formatting. For example, `es-MX` selects Spanish messages and Mexican
number and date formats.

The picker and the Japanese and Arabic catalogs load
[font declarations](../../src-ui/src/i18n/fonts.css) on demand. Station's
default font stacks try system faces before falling back to local Noto
subsets. When a translation adds a character outside those subsets, run
[the subset generator](../../scripts/subset-ui-fonts.py) with the pinned
upstream fonts, then run `npm run ui-glyph-coverage:ratchet`. Keep the
licenses with the fonts and inspect the rendered text.

The [user guide](../user/settings.md#language) lists the preview's
coverage. Keep language and direction on translated regions with
`{...locale.textProps}`. Use logical CSS properties for reading order.
Keep physical positions such as a dock edge and its resize handle stable.
Use `dir="auto"` for drafts and mixed-language paragraphs. Isolate names
with `bdi` or the shared formatter's Unicode isolates for Arabic. Keep code
and key chords left to right with `translate="no"`.

The [Vite transform](../../scripts/ui-messages.ts) collects literal JSX text,
labels, display attributes and common notifications in Station components.
It leaves runtime values alone. It skips code, keyboard keys, elements marked
`lang` or `translate="no"`, and options without an explicit value. Always give
options stable values. Use `const text = useUiMessages()` for Station-owned
copy outside those positions, including local option lists. A tagged template
such as `` text`Open ${name}` `` uses the key `Open {0}`. Keep each numbered
placeholder exactly once per occurrence and reorder it to suit the language.

Run `npm run i18n:check` to find missing literals. Update each language under
`src-ui/src/i18n`. Use `interface.<language>.json` for labels and short messages
and `details.<language>.json` for English source phrases over 60 characters.
The build bundles both files together for the selected language. Keep code
samples and product names unchanged. The check
covers extracted literals, fixed labels, shell messages and the Settings catalog.
It also reports entries whose Settings or shell key no longer exists. Review
variable labels at their call sites. A missing translation falls back to English
and never blocks a change; the check runs on demand, not in CI. Preview translations include
machine drafts and need review in context by fluent speakers.

- Use `locale.ui('New chat')` for fixed labels. Add the exact English
  text to [UiText](../../src-ui/src/i18n/ui.ts). Translate it in each
  catalog's `ui` map. These type-only keys keep a second copy of the English labels out
  of the startup bundle. Use `locale.builtIn` only at a Station-owned
  registry boundary where a missing translation should keep the default.
  Never look up arbitrary rendered text, user names, plugin titles, paths,
  commands, prompts or other content in the label map.
- Call `const locale = useLocale()`, then `locale.message('route.loading')`.
  Add shell messages to [the English catalog](../../src-ui/src/i18n/catalog.en-US.ts)
  and translate them in the other catalogs. Write complete sentences with named
  placeholders such as `{product}`. TypeScript checks the names at shell call
  sites. The [catalog tests](../../src-ui/src/i18n/__tests__/LocaleContext.test.tsx)
  check translations and the set of shell calls. Add new calling files there.
- Keep Settings text in [the Settings catalog](../../src-ui/src/views/settings/settings-catalog.ts)
  and the corresponding translations. Use stable page and target IDs.
  A section or target without a translation keeps its English title. Settings search
  accepts translated titles and English terms. The palette keeps the same
  command IDs, keywords, permissions and links.
- Use `formatDate`, `formatNumber` and `compare` for display and sorting.
  Use `formatCount` for a whole count phrase. It chooses a form with
  `Intl.PluralRules` and formats `{count}` if present. Always supply
  `other`. Arabic can use separate phrases for zero, one, two, few and many.
- For a new language, extend the [device setting](../../packages/contracts/src/device-settings.ts),
  [selector](../../src-ui/src/views/settings/LanguageSetting.tsx),
  [language resolution](../../src-ui/src/i18n/language.ts) and lazy loaders.
  Check that switching, disabling and reloading work, including a failed
  download. Review the copy with native speakers and test keyboard input,
  screen reader names, clipping and direction on mobile and desktop.
  A development build with `?locale=en-XA` expands English strings for layout
  checks. Production excludes the generated catalog.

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
