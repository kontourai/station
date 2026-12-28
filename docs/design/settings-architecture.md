# Settings Architecture: scope-first settings for Station

> **Reading status: evolving settings design with a historical problem inventory.**
> The July audit and numbered slices retain their original context. Current
> [SettingsView](../../src-ui/src/views/SettingsView.tsx),
> [catalog](../../src-ui/src/views/settings/settings-catalog.ts),
> [server setting registry](../../packages/contracts/src/settings-registry.ts),
> and [device store](../../src-ui/src/lib/device-settings-store.ts) own the
> rendered controls and persistence. A scope label or generated catalog does
> not prove that every setting's consumer, save failure, or migration was
> rechecked in this review.

Status when written: incremental implementation (2026-07-30); the numbered
slices below record what each one shipped. Research base: comparative review of four reference
agent-tooling products' settings systems, plus a full audit of Station's current
settings surface at `73381430`. The separate attributed research record is not
required to understand or implement this design. Companion backlog: #572 (navigation grouping),
#536 (agent-oriented hierarchy), #175 (CLI config divergence), #983 (config watcher
has no subscriber), #802 (layout removal discoverability).

The first visible increment shipped through #1354: `/settings` explains the
Station, Defaults, and This-device scopes up front; provider, developer-service,
and computer setup has one canonical home (Customize for providers and developer
services, the Computers page for computers); host detection is
clearly labeled as describing the Station host; Agent defaults remain behind
progressive disclosure; and keyboard shortcuts use the versioned device-settings
record. The [keyboard shortcuts editor](../guides/keyboard-shortcuts.md) explains
registered conditions and shares key normalization with dispatch. Slice 3 (epic #1269) then shipped the full scope-driven section rewrite
described below: `/settings` is now three registry-driven scope sections
(Station / Defaults / This device) with a persistence-tier caption each; the
previously hidden Station fields (`approvalGuardian`, `defaultMaxTurns`,
`defaultMaxOutputTokens`, `terminalShell`, `mcpUiHost`,
`surfaceTrustFromVeritasEvidence`, `knowledgeStores`,
`disableDefaultSkillRegistries`, `registryUrl`, `distributionProfile`,
`builtinAgentEngineConnectionId`) are surfaced with provenance badges; search is
registry-driven; and #1359's parallel `station.device-settings` root
(keyboard-shortcut and model-picker preferences) converged onto the slice-2
device-settings envelope. Slice 4 (#1273) then closed the chat-settings gap
the original audit found: ChatSettingsPanel's reasoning/tool-details/font
prefs move to the device-settings store and dock mode gains a device-scope
fallback (§3 S4), and the save-model convention this design implied is now
written down (§4.1) and audited against every existing surface. Remaining
longer-term architecture: the naming/cross-links slice (#5) and the
plumbing-debt slice (#6).

**Some fields have since moved.** `knowledgeStores` was
`userFacing: false` with no Settings row for a time; it is user-facing again
as **Past conversations in Knowledge** in the Your knowledge card
(catalog id `knowledge-conversation-history`). Personal startup reads it to
register the read-only `root:conversations` Knowledge root. Ordinary
Knowledge routes do not depend on it, and disabling it does not remove an
existing root. The earlier description of the flag as inert is obsolete.
`defaultChatFontSize` and `workspaceCheckpoints` gained Station-configuration rows.

## Panel state within a layout

`layoutPanels` is device-local direct-manipulation state, keyed by Project/Layout
host scope and conversation. It remembers generic side/lower-panel slots,
dimensions and inbox fold choices. Coding uses the generic record and hook; other layout hosts can use the same
state owner. The record is bounded to 32 layouts and 32 sessions per layout;
unknown pairs start closed. Updates read the fresh persisted record so a local
interaction preserves another tab's latest layout choices.

The v3 device envelope removes the pre-release `codingPanels` preference.
The owner chose to reset those old open-panel/size choices on 2026-10-21;
there is no compatibility bucket or deferred Coding migration. Other preferences
retain their normal ownership and upgrade behavior. See
[panel placement](placement.md) and the
[record owner](../../src-ui/src/lib/layout-panels-record.ts).

## Settings presentation

The current [topic navigation](../../src-ui/src/views/settings/settings-pages.ts)
keeps General, Appearance, Chat, Voice, Notifications, Keyboard shortcuts,
Devices, Privacy & sharing, Your knowledge, and Advanced in one Settings surface.
Storage scope remains separate from those topics.

[Settings styles](../../src-ui/src/views/SettingsView.css) use the shared UI
control and supporting-text tokens, consistent card insets, and wrapping controls
on phones. Row summaries keep operational details under **Details**; account
sync and approval precedence sit under **About these preferences**. Notification
sound choices open under **Notification sounds** and still save and preview on
this device. These presentation changes do not change settings persistence,
permissions, or runtime defaults.

Scope indicators use short **Account**, **This device**, and **Station** pills.
Account and Station pills use quiet theme tints; the written label carries the
meaning. Account means this person’s preferences on the connected Station, not
cross-Station cloud sync. Scope details are available on hover. Reset actions
sit with value controls, separate from the scope label; boolean preferences use
only their on/off switch. Font size uses its own
single reset in both account and device modes. The mixed personal/device
group no longer repeats a paragraph explaining storage. Experimental switches
have their own **Developer previews** heading and spacing within Developer tools.
On phones, toggle labels and scope pills have the full row width; the description
and compact switch sit beneath them.

## Experimental project tools

Advanced → Developer tools reveals independent Account and usage, Flow delivery, Veritas readiness,
Trust, Swipe actions, Station routes, Station updates, and Inbox row actions
preview switches. Each starts off on this device and needs its own opt-in.
Disabling Developer tools withdraws previews
without clearing their saved opt-ins. The Coding layout, files, diff, terminal,
and chat remain available. Pane discovery omits disabled previews, and restored
or direct Flow console renderers show an off state before reading Flow data.
The Trust evidence setting also leaves Settings search and the command palette
until Trust is enabled. These are UI gates, not authorization or backend feature
switches; stored evidence and server configuration remain intact. Withdrawing a
preview removes that pane while preserving unrelated panes, grouping and the
selection of a retained pane.

Host options retain their editable settings. **Host diagnostics** is a collapsed,
on-demand troubleshooting disclosure; build provenance is also under **Build
details**. Settings does not request the host-status report until one of those
disclosures is opened. Setting source information opens in a responsive dialog
rather than
a viewport-dependent popover. It no longer occupies a separate mobile row.
Closing it leaves the Settings location unchanged and returns focus to its trigger.

The [launch triage](settings-launch-triage.md) records the complete Settings
inventory, value questions, and remaining qualification work. It is not a claim
that every listed option has passed a live workflow.

## Account preferences and device settings

Personal display choices now belong to the authenticated person on this Station:
theme, accent, named color theme (family, dark flavor and accent; see
[user color themes](../decisions/user-color-themes.md)), chat font and
reasoning/tool visibility, answer delivery and width, diff
style/wrapping, auto-hide, model-picker preferences, the conversation-delete
confirmation and Developer navigation. The account preference contract is
[`account-preferences.ts`](../../packages/contracts/src/account-preferences.ts).
The device registry remains the defaults and legacy-storage owner for those
keys; an active account overlays it without copying account values into the
browser's device envelope. The mode, color theme, density and motion this device last rendered are
cached separately for first paint ([appearance cache](../../src-ui/src/lib/appearance-cache.ts));
that cache is not a device setting and yields once the account answers or
the page gets a definite "no person" (signed out, a refused credential; not
while a session or relay account is still being checked).

**Appearance → Layout and motion → Answer width** offers Narrow, Wide (default)
and Full. Narrow retains the stored value `comfortable`. This preference
changes assistant answers only. Phone answers use the available width.
The shared device-setting key `chatAnswerWidth` supplies the legacy/default
value and participates in account preferences.

**Display** offers Mode. Under **Layout and motion**, Density defaults to
Comfortable. Compact uses smaller text and tighter spacing. Motion defaults
to System and also offers Reduced and Expressive, to everyone. Expressive adds
page and component transitions, and with the Notification inbox preview the
alert celebration, all only while the device allows motion.
The device-setting keys `density` and `motion` are account
preferences like the mode, kept in the account's appearance sibling file and
cached with it for first paint ([theming](../guides/theming.md#density-and-motion)).
The API uses `motion: "expressive"`. The appearance file stores this choice as
`expressiveMotion: true` and omits `motion` so older servers can still read the
file. An explicit System or Reduced choice from an older server wins.

**Appearance → Text** offers Text size (90%, 100%, 110% or 125%), Interface font
and Code font. Settings → Appearance offers the same Text size control
directly, including in search results. Unlike Density, the device-setting keys `textSize`,
`interfaceFont` and `codeFont` have `scope: 'device'`: they are not account
preferences, are never written to a Station, and are read at first paint from
the device envelope itself rather than the appearance cache. A font installed
on one device is not assumed on another, and nothing here needs server state
([theming](../guides/theming.md#text-size-and-fonts)).

The Customize items a person pinned to the sidebar (`customizePins`, an ordered list
of item ids) are an account preference with no Settings row: the Customize page's
cards and the sidebar's pinned rows own them. Like the send-mode default, they sit in
a sibling file (`.sidebar`) so an older server, which parses the main file strictly,
never opens the key. The list is never written whole: a change is one operation
(`customizePinOp`: pin, unpin, or place an item immediately before or after another, so a repeated move is a no-op) that the server applies
to the list it holds under the sibling file's lock, so a device that read the list
earlier cannot write it back over what another device did since. An empty list stores
nothing, a pin past 32 is refused with 422, an operation sent with any other preference
is refused whole with 400 and writes nothing, and every read answers with the list (empty
for none), so a Station that leaves it out is one that cannot store pins. The ids are
parsed as ids, not checked against the items this server's UI offers, so a newer
client's pin survives an older server and is skipped, not dropped, by a client that
lacks the item.

Device scope retains microphone and output providers, push permission, haptics,
Return behavior, keyboard shortcuts, panel dimensions/placement and navigation
state, connection credentials and device grants. Project model/workspace defaults
and shared Station configuration retain their existing ownership. A stored
preference never grants execution access.

`GET/PATCH /api/me/preferences` resolves the person through the canonical request
principal owner. The local operator and the operator's own paired devices
share operator preferences. A paired device needs `orchestration:operate`
to change them. A tenant without a person keeps device-local preferences.
Members see only Appearance and Keyboard shortcuts in Settings.
Storage partitions the exact principal by the trusted tenant boundary, uses
bounded schema validation and serialized atomic field patches, and reads fresh
on requests. Composite model-picker replacements require the revision returned by
the latest read; conflicting changes return 409 rather than overwrite another
device. The client projects pending actions locally and rolls them back on
failure. A conflicting composite save names the other-device change and offers
a reload. Offline mutations wait in memory and say they are not saved yet;
closing the page can lose those pending changes. Errors belong to the authority
that initiated the save. The client refreshes on activation, focus and reconnect.
It reports loading and save failure separately from saved values. The row that
was changed shows the failure; a toast does when that page is gone or the change
was made elsewhere. Account changes retire
the in-memory overlay; late responses cannot populate the replacement authority.
Only the rendered appearance (mode, color theme, density and motion) outlives it: it is held
for that account until it answers again, a different account binds, or a
definite no-person answer, so a reconnect does not flash the device's
appearance and another person never inherits it.
There is no cross-Station cloud synchronization.

Migration is an explicit **Import previous preferences** action in Settings →
General → Your account. It copies only portable choices that remain unset under
the server's mutation lock. It keeps the old device record and never imports
execution permissions, grants, hardware selection or geometry. Device reset
excludes account preferences while an account is active. Per-setting resets
use **Reset** beside the control to remove the account value and use the registry default,
including both fields of Answer delivery. Approval defaults offer **Use inherited
default**, which resumes the Agent → Station → engine chain.

An optional personal all-engines approval default applies to every engine with a
Station approval knob (including OpenCode and Station-handled ACP request
engines), and supported engines can each carry an optional per-engine override.
Resolution is explicit chat choice → Agent default → Project default → personal
engine override → personal all-engines default → Station default → engine
configuration. The first human
send carries the selected personal preference through the existing recorded
approval decision path, including durable outbox replay. Inherited queued defaults retain their account
namespace and are retired when that account changes; explicit chat picks remain
separate. Existing chats,
unattended starts and remote-Station execution do not inherit the initiating
Station's personal preference. Engine capability and device authorization still
apply. Under a managed approval ceiling (#4518) the preference is recorded
as a personal default, not a pick, and lowered to the ceiling; the pickers
disable modes above it. The composer distinguishes startup intent, confirmed engine mode,
next-turn requests and restart-required refusal. Its picker changes this chat;
**Save as my … default** is a separate explicit action.

Implementation owners: [account store](../../src-server/services/identity/account-preferences.ts),
[personal route](../../src-server/routes/me/account-preferences.ts),
[authority-bound client](../../src-ui/src/contexts/AccountPreferencesProvider.tsx),
[device facade](../../src-ui/src/lib/device-settings-store.ts), and
[first-send caller](../../src-ui/src/hooks/useActiveChatSessionMessaging.ts).
The earlier sections below retain their dated design context where they describe
all browser preferences as device-only.

## 1. The problem

Station's settings grew page-by-page, not model-first. The audit found:

- **One "Settings" page with mixed ownership.** `/settings` interleaves controls for
  the Station server (log level, updates, diagnostics), the browser device (theme,
  accent, voice providers), agent-default fallbacks, and a personal knowledge store —
  four different lifecycles behind one nav.
- **Config with no UI.** `AppConfig` carries actively-consumed fields no screen can
  edit: `approvalGuardian`, `defaultMaxTurns`, `defaultMaxOutputTokens`,
  `terminalShell`, `surfaceTrustFromVeritasEvidence`, `mcpUiHost`,
  `disableDefaultSkillRegistries`, `distributionProfile`, `registryUrl`, and more.
- **UI with no persistence.** ChatSettingsPanel's Show Reasoning / Show Tool Details
  reset on every reload; chat font size survives only in a URL param; dock mode has
  no localStorage fallback while its sibling toggles do.
- **~25 scattered localStorage keys** with no schema, no versioning, and an
  Export/Import feature that covers exactly 4 of them.
- **Same word, different things.** "Knowledge" names three unrelated scopes
  (personal store, per-project store, vector-DB infra) with zero cross-navigation.
  "Notifications" names both a push toggle and an inbox page.
- **No provenance.** `region` can be set globally, per-agent, and by `AWS_REGION`;
  `managedChatOrchestration` is an env flag that appears inside `AppConfig` as if
  editable. The UI cannot tell the user which source wins.
- **Weak write path.** `PUT /config/app` validates as `z.record(z.unknown())` at the
  route boundary (AJV catches problems late); `station config set` bypasses the live
  route entirely (#175); the config watcher's agent/integration events reach no
  subscriber (#983).

## 2. What the reference products taught us

Patterns adopted from the comparative review of four reference agent-tooling
products:

- **Per-field provenance** — the settings API tells clients where each value came
  from (file / env / default), so a surface can name the source instead of
  guessing. (station#1557: it reports the resolution that happens, never a
  prediction that an edit will be ignored.)
- **One typed write path shared by every client** — UI, CLI, and tools mutate
  settings through the same validated route; no client writes the file directly.
- **Unknown-key diagnostics instead of silent drops** — a stray or misspelled key
  is reported precisely, never silently absorbed.
- **Scope-split stores** — device-local client settings vs server-scoped instance
  settings vs per-entity config, each with its own schema and persistence, never
  merged into one blob.
- **Declarative setting registry** — one definition per setting (schema, default,
  scope, description, secret) with build-time invariants and completeness tests;
  dictionary-of-overrides for entity-scoped values.
- **Persistence-tier transparency** — each screen says where its settings live
  ("saved to this device" vs a save-toast for server writes); contextual settings
  live with their entity, not in the global page.

Deliberately skipped: multi-layer file-precedence stacks and general
constraint engines (the one administrator-owned tier, the managed policy, is
described in [Managed policy tier](#managed-policy-tier)); settings-sync services
and encrypted account blobs (Station settings are server-authoritative per
instance); per-setting analytics metadata; duplicated page-vs-modal settings
implementations (observed in the wild as an explicit anti-pattern).

The consensus across all four products, independently arrived at: **settings are
organized by scope — who or what a setting controls and where it lives — not by
whichever page first needed them.** That is also exactly what #572 and #536 ask
for.

## Managed policy tier

Status: the foundation shipped with #4516 and managed settings with #4517.
The [decision record](../decisions/managed-policy.md) owns the rules, and the
[administrator guide](../guides/managed-policy.md) owns rollout.

A machine administrator can install one managed policy, which every Station
server on that machine loads at startup. It is the outer bound on the scopes
below, not a sixth scope: it has no settings screen of its own, and Station
never writes its values into `app.json` or a project file. Precedence for a
setting, highest first: managed lock > project > Station > environment >
managed default > built-in default. Removing the policy and restarting brings
back the user's own values.

Each `settings` entry names a registered Station setting, managed as a whole,
with a default (`locked: false`) or a fixed value (`locked: true`). The values
reach readers through one overlay, `overlayManagedAppSettings`
(`src-server/domain/managed-settings.ts`), applied where `ConfigLoader` hands
out `AppConfig` (`loadAppConfig`, the launchability snapshot, the mutation
result) and in `observeAppConfigFile`; the stored file is read raw by the
mutation path, so nothing writes a policy value back. A default fills a key
only when no Station decision and no accepted environment value exists (the
registry's declared variable, or one the consumer reads itself:
`STATION_LOG_LEVEL`, `SHELL`), the same test `resolveEffectiveAppSetting` and
provenance apply; a `logLevel` lock outranks `STATION_LOG_LEVEL` in the logger
itself. Settings with a reader the overlay cannot reach (the telemetry
settings, read before the policy loads) are refused at policy load. Every
write path refuses a change to a locked key with one sentence
("<Organization>'s policy manages this setting."). A lock hides, and refuses
writes to, every project field that would decide the setting past it
(`MANAGED_SETTING_PROJECT_FIELDS`: the model and provider pair with its
`last-used` selection, the approval default with its selection, the
workspace isolation mode); the stored project record keeps them. Device settings are out of scope: they live on each
client. Settings shows a "Managed by <organization>" layer and badge and
disables the locked control.

The capability switches in `limits` (#4521) are enforced outside the setting
scopes: `limits.telemetry: false` overrides every usage-sharing choice and the
OTel collector settings, and `limits.registries` narrows `registryTrust` and
the default skill registries without changing what is stored. See
[capability switches](../guides/managed-policy.md#capability-switches).

`limits.clients` (#4519) sits outside settings too: it governs network
exposure, not a setting value.

## 3. Target model: five scopes

Every setting is declared with exactly one scope. The scope determines storage,
write path, and which surface renders it.

### S1. Station — controls for this Station instance (server/host)
The revamped, focused "Station settings" the product needs. Everything here
configures the running server, not the person looking at it:
log level, update channel/check, build provenance, host runtime status, diagnostics
bundle, distribution profile, registry URL, terminal shell, MCP UI host, approval
guardian, `defaultMaxTurns` / `defaultMaxOutputTokens`, trust-surface flag,
feature flags (env-derived ones shown **read-only with provenance**, e.g.
`mcpUiFrameOrigin` → "set by operator: MCP_UI_FRAME_PORT").
Storage: `<STATION_HOME>/config/app.json`, typed contract at the route
boundary. One instance = one settings document; every client sees the same values.

Usage numbers also use S1. Privacy & sharing has one row for each receiver, and
the choice for it is one click further: Send nothing (`off`), Daily report (`lite`)
or, where the receiver takes it, Detailed (`full`). The pages behind a row are
sections of their own (`usage-numbers`, `answer-shares`, `own-monitoring`), so deep
links and search reach them. Picking Detailed shows what it adds; Save acknowledges
that displayed revision before storing Full. Kontour additionally binds its
acknowledgement to the displayed build address. Importing a setting never
acknowledges unseen fields. Resets preserve saved choices. Telemetry destinations and SecretBinding references also use S1. Product
observations need their own disclosure; operator metrics/traces use a separate
collector configuration. Saved references require explicit instance destination
grants and never store key material in `app.json`. Product changes fence the
old queue and requests; collector changes fence old exports and activate after
restart. Current-process health and connection checks are derived status rows,
not additional persisted settings. Their queries retain the connected Station's
authority and withdraw cached success during refresh or failure. The
[config reference](../reference/config.md#telemetry-destinations) and
[usage guide](../reference/usage-telemetry.md#delivery-status-and-connection-checks)
own these contracts and evidence limits.

### S2. Defaults — workspace-wide fallbacks that entities override
The default model and region participate in the effective-value chain, from
Station defaults through Project, Agent, and per-invocation model options.
Station composes Default Agent Instructions ahead of an authored Agent’s
prompt and uses them in place of the built-in Station prompt. It expands
template variables when building those prompts. External engines use the
authored Agent prompt through their own delivery channel.

### S3. Device — this browser/client
Theme, accent color, chat font size, voice STT/TTS providers, system voice and playback speed, feature toggles
(voice pill, TTS readback, mobile pairing, push), dock/layout geometry, chat
display prefs (auto-hide; show reasoning and show tool details until they were
retired), known-environments
registry, saved connections. Today: ~25 ad-hoc localStorage keys. Target: **one
versioned, schema-validated client-settings store** (single key, explicit
migrations from every legacy key, hydration-tracked so UI can distinguish
"loading" from "default"). Never round-trips to the server. Screens say so
("Saved to this device") — the persistence-transparency pattern from §2.

### S4. Entity — settings live with the thing they configure
Already mostly right; the revamp names it as a rule rather than an accident:
- **Project** → `/projects/:slug/edit` (workspace dir, project model, agent
  availability, project knowledge, layouts), plus the three Station settings a
  project may override — see §4.2.
- **Agent** → agent editor (engine, model, thinking/effort defaults, guardrails,
  region override, prompt/skills/tools/commands).
- **Connection / engine / plugin / integration** → their own detail panels.
- **Chat/session** → ChatSettingsPanel, re-founded (build slice 4, #1273,
  shipped): display prefs (font; reasoning/tool details until retired) are S3 device
  settings with an explicit per-session URL-param override; dock mode has a
  device-scope fallback.
Entity screens keep their homes; the global page never absorbs them. Cross-links
replace duplication (e.g. Defaults page links to "override per agent").

#2144 slice 4 applied that last rule to the chat gear panel in both
directions. The panel is a SHORTCUT, not an entity screen: every control on it
is S3 device scope, so Settings now carries a `chat` section holding all of
them — the two that used to sit under Appearance (`chat-font-size`,
`smooth-answer-reveal`) plus the five that had a device-settings contract row
and no Settings row at all (`chat-show-reasoning`, `chat-show-tool-details`,
`chat-dock-auto-hide`, `diff-style`, `diff-wrap`). The panel was the only
surface for `chat-show-reasoning`, `chat-show-tool-details` and
`chat-dock-auto-hide`; `diff-style` and `diff-wrap` were never on it, and were
reachable only from `DiffPanel`'s own style toggle and Wrap button, which write
the same two device keys. (`chat-show-reasoning` and `chat-show-tool-details`
were later retired: reasoning rows are headlined and expand inline, and every
tool row expands.) The panel keeps the handful someone changes
mid-conversation and links to the section for the rest; every one of these
surfaces writes the same device-settings key through the same store, so none of
them holds a copy of another's state.

The Settings rail now contains ten topics: General, Appearance, Chat, Voice,
Notifications, Keyboard shortcuts, Devices, Privacy & sharing,
Your knowledge, and Advanced. General is the default. The topic inventory in
[`settings-pages.ts`](../../src-ui/src/views/settings/settings-pages.ts) groups
existing sections without changing their row identities or persistence scopes.
Settings, Project Settings and Developer share [SectionNavigation](../../src-ui/src/components/SectionNavigation.tsx),
including the desktop rail and narrow-screen selector. Search keeps its selected
topic while suppressing the active-link highlight. Longer registry explanations
remain in expandable Details beneath a concise consequence sentence; the full
definition is retained by [SettingDescription](../../src-ui/src/views/settings/SettingDescription.tsx).
Existing leaf-section URLs still work. With the Settings overview preview off,
`?view=overview` shows all sections available to the caller. With it on, the
link opens the overview cards. Search spans all topics. Clearing it returns
to the selected topic.
The project selector appears only alongside model/workspace defaults and
permissions. Device settings still save immediately; Station and Project drafts
keep their existing Save and discard guard.

The sidebar footer places labelled **Customize** and **Settings** rows at the
bottom, with an icon-only **Updates** control and the profile button beside
Settings. Updates keeps its status in its accessible name and tooltip and shows
an indicator when update details need attention. Live work no longer appears
in the footer, and Settings is a labelled row there, not a separate gear. **Automations** sits above the
Projects. A collapsed workspace map keeps each row as an icon, with Updates and
the profile button below them. The obsolete Open chats/Drafts section
toggles no longer appear in Appearance; existing device values remain compatible.
Customize opens the Customize page (`/customize`), whose list is Agents and
Skills, Engines and Providers, and Tools and Knowledge (first-release slice
1.2). Plugins, Appearance, Developer and Settings are no longer in it; each
keeps its route and its command-palette entry. Settings stays reachable from
the profile menu, its keyboard shortcut and the command palette. The Appearance page owns the mode (System, the
default, which follows the device, or Light or Dark), density, motion, the
color theme, its flavor and its accent, and the signed-in person's own
[custom appearance](../decisions/custom-appearance.md) (a palette and CSS
stored per person on the Station, which agents may only propose). The
[background picker](../user/appearance.md#background) works with standard
and custom themes. [Appearance studio](../user/appearance.md#appearance-studio)
adds advanced styling, saved themes and portable files behind a preview. Settings'
Appearance topic keeps the mode
toggle, the phone-only haptics row, the terminal screen reader mode row, and
Theme and Accent color rows that link to the page. The footer replaces its
command-palette chip and duplicate notification bell; the header bell and
command-palette shortcut remain available.
The Settings rail and phone picker stay within Settings; from management screens
Settings remains reachable through the account menu. Long permission and checkpoint
explanations keep their full text under Details, with a short consequence visible
on the row. Registry remains reachable from Plugins and the command palette.

### S5. Connections — integration-shaped config stays in the hub
Models, engines, stations/environments (incl. the still-CLI-only peer credentials,
which get their UI home under Connections → Stations), knowledge infrastructure,
tool servers. The hub is close to right already; the revamp only renames the three
"Knowledge" surfaces distinctly (e.g. "My knowledge store" / "Project knowledge" /
"Knowledge infrastructure") and cross-links them.
Amended in first-release slice 2.17: the three surfaces are now **Your knowledge** (Settings), **Project knowledge** (each project) and **Knowledge** (Customize); "My knowledge store" and "Knowledge infrastructure" are retired.

## 4. Mechanism: the settings registry

The registry records each setting's descriptor and presentation. For example,
the current AWS region entry is:

```ts
defineSetting({
  key: 'region',
  scope: 'defaults',
  descriptor: { kind: 'string', pattern: '^[a-z]{2}-[a-z]+-[0-9]{1}$' },
  label: 'AWS region',
  help: 'Station picks this AWS region for Bedrock models when an agent does not name its own.',
  description: 'Default AWS region for Bedrock (e.g. us-east-1).',
  envFallback: 'AWS_REGION',
})
```

**`help` is required on every registered setting** (epic #2144 slice 2), on
both `SettingDefinition` and `DeviceSettingDefinition`. One sentence, stating
what is different about Station — or about this device — because the setting
holds the value it holds; it ends with a period and it is not the label
restated as a noun phrase. `defineSetting`/`defineDeviceSetting` are generic
over their interfaces, so the compiler refuses a registration without one, and
shape tests in each registry's test file assert the properties a type cannot:
one sentence, at most 160 characters, not equal to the label. `help` is
scanned as user-facing copy by `scripts/noun-consistency-gate.mjs`'s
`COPY_FIELD_NAMES` from the day it is declared, not from the day a surface
first renders it.

`description` stays: it is the longer explanation (caveats, defaults,
encoding) and remains what `views/settings/registry-row.tsx` renders and what
`settings-catalog.ts` searches. Four keys nothing reads — `gitRemote`,
`defaultEmbeddingProvider`, `defaultEmbeddingModel`, `defaultVectorDbProvider`
— are `userFacing: false`: a row for a key nothing reads is a control that
persists and does nothing; the `help` sentences of those four keys say
exactly that rather than describing behavior that does not exist. Unlike
them, `knowledgeStores` has the startup consumer described above, so it has a
Settings row.

### 4.2 Project overrides (epic #2144 slice 2)

Three Station settings, and only three, may be overridden per project
(`packages/contracts/src/project-settings-overrides.ts`):

| Setting | Project record field |
| --- | --- |
| `defaultModel` | `defaultModel` |
| `defaultLLMProvider` | `defaultProviderId` |
| `defaultWorkspaceIsolation` | `defaultWorkspaceIsolation` |

The list is a closed `as const`, not "whatever the project record carries": a
project record has fields that were never settings, and deriving the
overridable set from its shape would present them as Station settings the
moment someone added one. `PROJECT_OVERRIDE_FIELD_ALIASES` records the one
name the two sides spell differently; neither side is being renamed, because
a rename on either is a stored-data migration.

The Project brief and model fields (`goal`, `instructions`,
`coordinatorEffort`, `taskProviderId`, `taskModel`, `taskEffort`; #5062, #5068)
are Project fields. Edit the brief in Project settings → General →
Instructions for agents. Saved coordinator and Task model and effort fields
apply while the `project-coordination` preview is on. Clear those values from
Project settings → Chat defaults.

A Project's new-chat selections (`defaultModelSelection`,
`defaultApprovalMode`, `defaultApprovalModeSelection`;
`packages/contracts/src/project-chat-defaults.ts`) are Project fields edited in
Project settings → Chat defaults. A `last-used` choice
has no Station-scope equivalent, so `GET /config/app?project=<slug>` reports
`defaultApprovalMode` with its Station provenance even when a Project sets its
own; the Project's answer is `GET /api/projects/:slug/chat-defaults`.

`defaultWorkspaceIsolation` is new in this slice — a Station-scope setting for
the workspace a new project chat starts in. Resolution is
`project.defaultWorkspaceIsolation -> AppConfig.defaultWorkspaceIsolation ->
'shared'`, through the single exported `resolveWorkspaceIsolationMode`. It is
exported rather than inlined because the execution-target resolver DECIDES the
mode and the plugin foreground-invocation admission separately re-checks it as
a provisioning precondition: two readers of one resolution is two chances to
get it wrong, and a precondition reading only the project record would refuse
exactly the worktrees a Station-level default produces. A remote Environment
keeps its existing behavior — its own project record, else shared — because
this Station's config describes this host.

**Provenance gains a scope.** `SettingProvenanceEntry.scope`
(`'station' | 'project' | 'device'`) is optional and additive:
`SettingProvenanceSource` is unchanged, an entry without `scope` means what it
always meant, and a reader that ignores it is less specific rather than wrong.
`GET /config/app?project=<slug>` emits it — overridden keys as
`{ source: 'file', scope: 'project' }`, the rest of the file-sourced keys as
`{ source: 'file', scope: 'station' }`. A read that names no project emits no
`scope` at all: it has no project to attribute anything to and must not guess
one. Naming a project asks for more provenance, never for different values;
the response body stays this Station's config. An unknown slug is a 404, not a
Station-only answer under a name that does not exist.

**Effective values** are resolved by `resolveEffectiveAppSetting`
(`src-server/domain/settings-effective.ts`) — a managed lock, then project,
then Station, then a declared `envFallback` the field's own validator accepts,
then a managed default, then the registry default (the two managed layers
arrived with #4517; see [Managed policy tier](#managed-policy-tier)) — and by `resolveEffectiveDeviceSetting`
(`src-ui/src/views/settings/effective-device-setting.ts`) for the device
scope's only two sources. Both reuse the existing "is this a decision or the
absence of one" tests rather than re-deriving them; a second definition of
absent is how a surface ends up naming a source for a value no resolver uses.

**Write path.** `PUT /projects/:slug` (and `POST /projects`) validate the
three fields explicitly instead of letting the project file schema reject them
later, from a document the caller never saw. `null` on any of
them DROPS the override rather than storing it — the project file schema
admits no null for any of the three, so a stored null would make the record
unloadable. Changing `defaultWorkspaceIsolation` additionally requires the
scope that `PUT /config/app` requires, since it overrides a Station setting.
Stated honestly: that scope is `orchestration:operate`, which
`PUT /api/projects/:slug` already requires, so the guard refuses no caller
today. It is defense in depth against a future narrowing of the project
family's tier and the place the coupling is written down — not a claim that
project updates are authorized more narrowly than they were.

Registry-derived surfaces and checks intended to detect drift:
- the typed `PUT /config/app` request schema (replacing `z.record(z.unknown())`),
- defaults (no parallel defaults object),
- the Settings UI rows for scalar settings (form-from-schema;
  composite editors like the guardian config opt out with a custom component),
- Export/Import coverage (export what the registry declares, honestly, both scopes),
- settings search terms (replacing the drifted hardcoded keyword map),
- registry-completeness tests: every `AppConfig` field is either registered or
  explicitly listed as `internal` (e.g. `mcpUiFrameOrigin`), every device
  setting is either registered or explicitly grandfathered — CI fails on drift.

`providerAllowanceReceipts` is a composite Station setting. The operator
accepts the provider allowance notice per account on the engine account page,
which saves that choice through `PUT /config/app`. The generic Settings editor
does not expose this setting.

Write path: **all writers go through the live route** — UI, and `station config
set` when a Station is reachable (falling back to direct file write only with an
explicit `--offline` flag), closing #175. `GET /config/app` gains per-field
provenance (`default | file | env`, and `managed` since #4517) so the UI can
name where a value came from (the §2 provenance pattern). A `managed` entry
says whether the policy locks the value or supplies a default, and names the
organization and support link, never the value. It is reported only where the
managed value is what readers get: a managed default under a stored Station
value stays `file`, the #1557 rule below.

**Corrected by station#1557.** This originally said the UI would render
"overridden by operator env" badges "instead of accepting doomed edits", and
the badge shipped that way: an active `envOverride` var disabled the control
and labelled the stored value inert. No resolver in Station behaved that way.
`region` — the mechanism's only instance — resolves
`agentSpec.region -> config.region -> AWS_REGION -> us-east-1`
(`src-server/providers/llm/bedrock-region.ts`), so the "doomed" edit was the
one that actually applied, and Station greyed out the live value. The
declaration is now `envFallback` and provenance reports where the value comes
from: a stored value is `file` whatever the environment holds, and an absent
one whose declared fallback var is set is `env`, naming the var. A future
setting whose environment genuinely wins needs a resolver that does that
first; provenance reports resolution, it does not define it.

### 4.1 Save-model convention (station#settings-revamp slice 4)

Project settings uses `DraftSaveBar` for Save, Discard and the write outcome.
General, Workspace, Chat defaults, Tools, Views preferences and Pull requests
share a draft. Adding or removing a view, archiving a Project and other
confirmed actions apply when confirmed.


One rule, everywhere a setting is edited:

- **Immediate-save with visible feedback** is the default. A single control
  (a toggle, a select, a stepper) writes and persists on change, with the
  persistence-tier caption ("Saved to this device", "Saved to this Station")
  as the feedback — there is no separate Save action to forget to press, and
  nothing to lose by navigating away. Every S3 device-scope control already
  followed this (`ThemeToggle`, `AccentColorPicker`, `VoiceFeaturesSection`'s
  provider pickers and feature toggles, `KeyboardShortcutsSection`,
  `DiffPanel`'s `diffStyle`/`diffWrap`, the inbox/sidebar/onboarding toggles,
  model-picker preferences); slice 4 brings ChatSettingsPanel's reasoning /
  tool-details / font-size / dock-mode controls onto the same rule (§3 S4,
  §6 slice 4) — the one place a single control still reset on reload instead
  of saving immediately.
- **Batched Save/Discard is reserved for related fields in server-side forms**,
  where saving one field
  mid-edit would leave the document in a state the user did not intend. The
  live instance is `/settings`'s Station (S1) + Defaults (S2) draft
  (`SettingsView.tsx`'s `config`/`hasChanges`/`useUnsavedGuard`); entity editors
  (agent/project/skill) follow the
  same rule for their own multi-field server documents. This never applies
  to S3 device settings — nothing in that scope round-trips to the server —
  or to a single S1/S2 field edited in isolation.
Telemetry publisher choices in the Station draft are saved in separate requests before other settings. Each successful publisher write advances its saved baseline even if a later request fails. The error reports a partial save, and retry sends only unsaved choices. Optional reasons compare the draft with the saved tier; Cancel or Escape restores the prior draft without writing.

- Rule of thumb when adding a new setting: if the write is one field with no
  cross-field validation dependency, save immediately; if committing that one
  field mid-edit could leave a larger document half-intended, batch it behind
  Save/Discard.

The current Settings Save action can issue three independent writes: ordinary
fields use `PUT /config/app`, log level uses the revisioned
`/config/app/log-level` endpoint, and project overrides use `PUT /projects/:slug`.
The [shared log-level client](../../packages/sdk/src/app-config.ts) first reads
the revision, then sends `If-Match` and an `Idempotency-Key`. Settings settles
the writes separately and reports failures; this is not one atomic transaction
across Station and Project documents.

The Project update returns the saved record. Settings uses its overrides while
the Project read still holds the snapshot that was edited. If the refresh fails
or stalls, the saved value stays visible. The next successful read takes over.
An edit made during Save stays in the draft. The Project selector and Discard
are disabled until Save settles. Discard then returns to the confirmed value.

Registry URL, default skill registries, the device helper address, layout sources,
and workspace checkpoints are read when their runtime owners are constructed.
Save persists their choices; their rows state that changes apply after the next
Station restart. The Veritas evidence switch is read from live configuration
when Trust bundles or Task answer support are requested, so it applies after
configuration activation without a restart.

Settings export/import excludes `firstRun` and `newChatDefault`: the first
records this home's first-run decision rather than a preference, the second
names this Station's own Agents, and neither can be written through
`PUT /config/app`.
Imports also ignore it in older settings files; other registered configuration
and device preferences retain their existing transfer behavior.

Date/time template-variable formats are JSON objects of Intl date/time options,
not date patterns. The Settings form, shared settings write validator (including
offline CLI writes), and persisted-file validator reject malformed JSON and
unsupported option values before runtime instruction resolution uses them.

**Audit (slice 4).** Every existing single-control setting across `/settings`
and the chat dock already followed immediate-save; ChatSettingsPanel's
reasoning/tool-details/font-size were the one gap (no persistence at all,
fixed this slice) and dock mode's device-scope fallback was the other
(§3 S4). No control was found using batched Save/Discard for a single field —
the one batched form in the app (`SettingsView.tsx`'s Station+Defaults draft)
is correctly scoped to a genuine multi-field server document, and stays
out of this slice's scope (it is not chat/device-scoped, and restructuring
it is not warranted by anything this slice found).

## 5. Navigation

station#2680 adds one flat UI catalog at
`src-ui/src/views/settings/settings-catalog.ts`. Each rendered control target
spreads `settingsRow(id)`, so its visible title, stable row anchor, search
entry, and `data-catalog-id` completeness marker share one declaration.
Composite and dynamically-sized controls (shortcuts, provider contexts,
shares, host status, and personal knowledge) use one cataloged parent target;
the mobile-only haptics target is explicitly conditional. Section labels and
navigation also derive from this catalog module. Links may address a control
with `?view=<section>&highlight=<row-id>`; the page scrolls and focuses it,
pulses once (with a non-animated reduced-motion treatment), then removes only
the consumed `highlight` parameter.

station#4138 projects that same typed target inventory into the command palette
rather than creating a second command list or searching rendered DOM text.
Each command has a stable identity, section, and truthful write authority;
temporarily unavailable targets remain explanatory rows and do not masquerade
as executable navigation. The settings-local command copy and target labels are
localized only when the lazy settings projection is used, while its English
keywords remain stable search inputs. This uses the shared placeholder formatter
so locale expansion never changes the command identity or search vocabulary.

The canonical deep link is `/settings?view=<owner>&highlight=<target>`. A cold
or malformed link is normalized with replacement; an in-app palette selection
pushes a history entry. A reveal opens the owning disclosure if necessary and
focuses the declared safe row/control, not an arbitrary button. It cancels when
superseded or when the person has intentionally focused elsewhere, so it does
not compete with palette return focus. Navigating within mounted Settings keeps
the form and its drafts alive; only a genuine route leave crosses the existing
unsaved-changes guard, so Back retains the expected Settings intent. The
Settings filter keeps focus while Overview gives way to search results and
while the Station configuration loads. A section that loads an editor shows
its loading state inside the results area so typing can continue.

Epic #2144 slice 3 gives every generic registry row a status strip
(`src-ui/src/views/settings/SettingRowStatus.tsx`): a scope badge naming the
document that owns the value — **Station**, **This device**, or **Project**
when `GET /config/app?project=<slug>` reported the project as its source — the
operator environment chip when applicable, and a trigger opening an on-demand
inheritance list (`SettingInheritanceLayers.tsx`, loaded through
`LazyBoundary`). That list shows the layers a value resolves through, project
override first and built-in default last, with exactly one marked "in effect"
— derived from the provenance entry the server computed, never re-derived by
comparing raw values. Built-in defaults and stored values are visible in those
details without adding a per-row provenance chip. A row whose own text already
says all there is to know, such as **Keep this computer awake while agents
work**, leaves the trigger out (`showSource: false`). A row the selected project
overrides also offers **Reset
to inherited**, which sends `null` on `PUT /api/projects/:slug` (the route's
own spelling for dropping an override) rather than omitting the field. It is
withheld in two cases: a `required` setting has nothing to fall back to, and
a key the draft has *already* reset has nothing left to give back — the row
is showing the inherited value and a second click would write the same `null`
again. **Reset Station settings** reads a separate, UNSCOPED
`GET /config/app` provenance map: a scoped read reports an overridden key as
`{ source: 'file', scope: 'project' }`, which the reset plan would read as an
ordinary stored Station value and then clear from the STATION document —
a write against the wrong authority, decided by whichever project happened to
be selected. The
project the page is attributed to comes from a selector above the scope
groups; its draft is held outside the Station draft, folded into the same
unsaved-changes guard, and saved by its own request beside the config write.
A project may only change the keys
`PROJECT_OVERRIDABLE_APP_SETTING_KEYS` lists, and the model pair is written
whole or not at all. The three composite rows keep no status strip in this
slice.

A selected project's Default model control edits that project's model connection
and model. Station default clears both project fields. The picker shows the
inherited Station model until a project connection is chosen, and an incomplete
connection/model draft must be completed before Save.

- `/settings` becomes three registry-driven sections with explicit scope labels:
  **Station** (S1), **Defaults** (S2), **This device** (S3) — progressive
  disclosure, search across all of them, persistence-tier caption per section.
- Command palette gains entries for the sub-settings surfaces it currently
  omits (project settings, model connections, per-agent settings by name).
- Entity and Connections surfaces keep their routes; dead `/providers` alias is
  removed; Notifications toggle and `/notifications` inbox cross-link.
- #572's Agents/Skills/Models customization grouping and #536's
  provider-instance presentation remain their own issues; this design gives them
  the scope vocabulary and the registry to build on rather than absorbing them.

## 6. Slices (each independently shippable)

1. **Registry + typed contract + provenance (server core).** Registry module,
   typed PUT schema, provenance in GET, completeness tests. No UI change yet.
2. **Device store unification.** One versioned client-settings store; migrate the
   legacy localStorage keys; honest Export/Import.
3. **/settings IA restructure. Shipped (station#settings-revamp epic #1269).**
   Station / Defaults / This-device sections from the registry; surfaced the
   hidden S1 fields (approvalGuardian, maxTurns, maxOutputTokens,
   terminalShell, mcpUiHost, surfaceTrustFromVeritasEvidence, knowledgeStores,
   disableDefaultSkillRegistries, registryUrl, distributionProfile,
   builtinAgentEngineConnectionId) with provenance badges; registry-driven
   search; converged #1359's parallel device-settings root onto the slice-2
   envelope.
4. **Chat settings persistence. Shipped (station#settings-revamp, #1273,
   epic #1269).** Reasoning/tool-detail/font/dock-mode prefs moved to device
   scope (`chatShowReasoning`, `chatShowToolDetails`, `chatFontSize`,
   `dockSlotPlacement` in `DEVICE_SETTINGS_REGISTRY`) with explicit per-session
   URL-param override semantics (§3 S4); the save-model convention is
   recorded in §4.1 and every existing single-control surface audited
   against it. `chatShowReasoning` and `chatShowToolDetails` were later
   retired; the account-preferences server still accepts both in a patch
   and drops them, so an older client's other changes save.
5. **Naming and cross-links. Partially shipped (station#2679).** The three
   Knowledge surfaces are named My knowledge store / Project knowledge /
   Knowledge infrastructure (renamed in first-release slice 2.17 to Your knowledge, Project knowledge and Knowledge); Notifications and every other in-app Settings
   deep link use canonical `?view=` while the existing `?section=` fallback
   remains accepted. Effective-value chain work, the peer-credentials UI home,
   and `/providers` alias removal remain separate (the alias is owned by the
   concurrent routing lane).
6. **Plumbing debt.** The [CLI config command](../../packages/cli/src/commands/config.ts)
   now writes through the live route by default and requires explicit `--offline`
   for direct file writes. The watcher/subscriber question from #983 remains
   separate from that completed write-path change and needs its own current
   caller review.

**Save-model and device-store convergence shipped (station#2679).** `/settings`
now exposes exactly two behaviors by scope: the Station + Defaults server
document is drafted behind Save/Discard (including `logLevel`), while This
device controls persist immediately through the versioned envelope. The
separate log-level draft and queue UI were removed; the server write still uses
the revisioned endpoint described above. The enumerated legacy device
preference keys migrate read-old/write-new/delete-old through the envelope;
theme and accent retain read-only pre-React compatibility reads so first paint
survives an upgrade before the migration constructor runs. An exact static
inventory test documents the non-setting localStorage state deliberately left
outside the envelope.

Slices 1–2 are foundations; 3 is the visible revamp; 4–6 ride the new rails.

## 7. Non-goals

- No general org-policy constraint engine. Organization-wide control is the
  machine-level [managed policy tier](#managed-policy-tier) (#4515), which only
  narrows; it is not a settings sync or account-policy service.
- No cross-device settings sync service — Station settings
  are server-authoritative per instance; device settings are deliberately local.
- No project-level `config` files for app settings — project scope stays entity
  config (`project.json`), not a config layer.
- Keyboard shortcut customization is now a device-scoped companion slice
  (#1353). It uses the same versioned device-settings record as model-picker
  preferences and the same live command registry as the command palette.
