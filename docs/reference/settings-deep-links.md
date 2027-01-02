# Settings deep links

On phones, the **Settings section** picker lists topics; computers show the
same topics in a navigation rail. Both stay within Settings. General is the
default. The **Settings overview** Feature Preview opens Overview first.
Customize opens management destinations from its labelled row above
Settings at the bottom of the sidebar, which is an icon on the collapsed rail
and sits at the bottom of the phone drawer. Route changes still use the
unsaved-changes guard. When a dialog is open, section navigation updates its
selection without scrolling or focusing the page behind that dialog.

The Settings catalog assigns stable ids and deep links to its controls. A
link selects the owning section and attempts to reveal the control. A Project
member on a personal Station sees only Appearance and Keyboard shortcuts.
A link to another section cannot reveal its controls. Platform restrictions
and delayed rendering can also prevent a reveal. This reference
explains the URL, catalog endpoint, and how to use its results.

**General → Your account** has the stable section id `account-preferences`.
Its personal engine defaults have ids `personal-codex-approval`,
`personal-claude-approval` and `personal-muse-approval` (the Muse row renders
only on a Station with a Muse engine, or while a saved Muse default remains,
so a link to it elsewhere opens the section without a row to reveal);
migration is `account-preference-sync`. Portable settings retain their existing ids and now
report `account` scope. This means account storage on the connected Station when
identity is verified, with a device-local fallback for callers without a person.
See [the settings architecture](../design/settings-architecture.md#account-preferences-and-device-settings).

## The URL shape

```text
/settings?view=<SettingsSectionId>&highlight=<SettingsCatalogId>
```

- `view` is a leaf section id or a topic id from `settings-pages.ts`.
  Existing leaf links still open their section. With the preview enabled,
  `overview` shows scope and Station access cards. With the preview off, the
  explicit `overview` link shows all sections available to the caller.
- `highlight` is the control id — the row the page scrolls to and highlights.

Without `highlight`, a page opens at its top. The browser's Back and Forward
return to the place where you left a page. If you press a key or tap the
page while a section is loading, its heading leaves your focus and scroll
position alone when it appears.

For example, `/settings?view=appearance&highlight=text-size` focuses the
current size. The arrow keys change the size on this device.

Both ids are stable identities, never derived from the visible label, so a
copy change does not break a link. The builder is
`src-ui/src/views/settings/settings-deep-link.ts`; `src-ui/src/views/SettingsView.tsx`
is what reads the two parameters back off the URL.

The two ids fail differently, and neither one silently opens the page you
asked for:

- A `highlight` that is not in the catalog is **not recoverable**. Settings
  strips it from the URL and announces "That Settings target is no longer
  available." — nothing is highlighted, and the page stays where the `view`
  put it. Keep control ids stable when changing labels or sections.
- A `view` that is not a section id falls back to the default page. When the
  link also carries a real `highlight`, that fallback is invisible: the
  healing below moves the page to the section the control is in now. When it
  does not — a bare `?view=<something stale>` — the reader lands on
  the default page with no error.

Four examples from the catalog show how a row can open an editor or an
informational disclosure:

| Setting | Section id | Highlight id |
| --- | --- | --- |
| Accounts and sign-in | `system` | `local-accounts` |
| Everything a report can hold | `usage-numbers` | `usage-disclosure` |
| Skill shortcuts | `keyboard-shortcuts` | `skill-shortcuts` |
| Model picker preferences | `chat` | `model-picker-preferences` |

### When a control changes section

A control id never moves, but the section holding it can. If `highlight` names
a real control and `view` names the section it USED to be in, Settings opens
the section the control is in now and reveals it — the link still works, and
the URL is corrected to the current `view`. Nothing is lost, but a link you
built by hand from a remembered section can disagree with the registry, which
is the reason to take both parameters from `GET /api/settings/registry` rather
than assemble them.

Moves so far:

- Reasoning rows are headlined and expand inline, and every tool row expands,
  so `chat-show-reasoning` and `chat-show-tool-details` are retired. Old links
  take the missing-highlight path described above.
- The retired `confirm-conversation-delete` target also follows the missing-highlight path.
- The Quiet tree workspace map retires `sidebar-sections`: chats and composer
  drafts remain in the chat dock. Old links take the missing-highlight path
  described above; stored device values and preference backups still round-trip.

- Chat font size, answer delivery and dock behavior are in `chat`. Open a diff
  to change **Split view** and **Wrap lines**. Neither has a Settings deep link.
- `/settings?view=appearance&highlight=experimental-language` focuses
  **Language**. This device setting is available with Developer tools off.
- Color themes: the theme and accent controls moved to the Appearance page
  (`/appearance`, opened from the command palette and these rows). The `theme` and `accent-color` rows
  stay in `appearance` with their ids, as links to that page (Theme also keeps
  the light/dark toggle), so `highlight=theme` and `highlight=accent-color`
  still reveal a row and Settings search still finds them.
- #2182: `agent-defaults` is now `agent-runs`, and `station-config` is gone
  entirely — its sixteen controls moved to `host-runtime`, `sources` (new),
  `telemetry` (new), `permissions` (new), `agent-runs` and `chat`. The retired
  `/developer/config` path now redirects to `/settings` with no `view` at all,
  because a redirect cannot choose one of six.

### Developer previews

Advanced → Developer tools reveals independent, default-off device opt-ins:
`experimental-account`, `experimental-flow`, `experimental-readiness`, `experimental-trust`,
`experimental-station-routes`, `experimental-station-updates`,
`experimental-sheet-gestures`, `experimental-inbox-row-actions`, and
`experimental-linked-pull-requests`.
`surface-trust` is visible only with the Trust preview enabled, and the
Devices page's `station-routes` section with either the Station routes device
preview or the Station-wide Dynamic HTTPS routes preview. Search and the
command palette omit hidden preview settings. A deep link to an opted-out
control announces that the tool is off rather than waiting for a missing row.
The registry remains a build-wide inventory; its presence does not mean a row
is available on this device.

### Platform and rendering limits

A mobile-only or desktop-only target opened on another platform produces an
unavailable announcement and removes `highlight`. For a supported target,
Settings clears its local search filter, opens the current section, and waits
up to five seconds for the row to mount. A missing row produces a timeout
announcement. A successful reveal opens an enclosing disclosure, scrolls to
the row, and pulses it for 1.4 seconds; it focuses an editable control or the
row only if the user has not moved focus elsewhere. Each outcome removes
`highlight`, so copy the catalog route when sharing the link.

## `GET /api/settings/registry`

Returns the catalog entries, their deep links, and, where one exists, the
one-sentence consequence of setting it.

**Scope**: `orchestration:read`. The response carries no stored configuration
value — only labels, help sentences, scope names, section ids, and URL paths.
Read `GET /config/app` for Station configuration values. Account and device preferences use their own stores.

```json
{
  "success": true,
  "data": {
    "$comment": "Generated by scripts/gen-settings-registry.ts …; do not edit.",
    "settings": [
      {
        "id": "workspace-checkpoints",
        "label": "Workspace checkpoints",
        "help": "After a restart, Station snapshots the session project’s directory in git each turn so later turns can be compared or recovered.",
        "scope": "station",
        "section": "agent-runs",
        "route": "/settings?view=agent-runs&highlight=workspace-checkpoints",
        "configKey": "workspaceCheckpoints"
      }
    ]
  }
}
```

| Field | Meaning |
| --- | --- |
| `id` | Stable control identity; the `highlight` parameter. |
| `label` | The control's heading as Settings renders it. |
| `help` | One sentence stating what is different about Station because this setting holds the value it holds. Absent when the control has no registry definition behind it. |
| `scope` | Which authority owns an edit. Values include `account`, `personal`, `station`, `defaults`, `device`, `mixed`, `temporary`, and `informational`. The last two describe controls outside persisted settings. |
| `section` | The settings section; the `view` parameter. |
| `route` | The deep link, already assembled. Prefer this over building the URL. |
| `configKey` | The primary `AppConfig` or device-settings key behind the control, when it has one. |

The `personal` scope names the operator-managed **Your knowledge** row.
Its registration belongs to the Knowledge API and applies outside individual
Projects. The `account` scope follows the connected Station account
preferences contract, including its device fallback.

The body is `src-server/generated/settings-registry.json` served verbatim. That
file is generated by `scripts/gen-settings-registry.ts` from the settings
catalog and the settings registries, committed, and held current by
`npm run settings:registry:gate` inside `npm run verify:static:raw`. It is
never derived at request time. Regenerate it with
`npm run gen:settings-registry` after changing either source.

## Answering with a deep link

When somebody asks where a setting is, or asks to change something Station
configures:

1. **Answer with one control.** Name it and give its `route`. A list of five
   plausible sections is a worse answer than one link, and `help` is there to
   tell them what it will do before they open it. Not every control has one:
   when `help` is absent, answer with the label and the `route` alone rather
   than writing a consequence sentence of your own — an invented one reads
   exactly like the generated ones and nothing behind it computed it.
2. **If nothing matches, say so.** Say that Station has no setting for it.
   A neighbouring control offered as if it were the answer costs more than an
   honest "there isn't one".
3. **Never invent an id.** Every id you use must come from this endpoint. A
   fabricated `highlight` cannot identify a control and instead produces an
   unavailable-target announcement.

`scope` is worth reading before answering: a `device` control changes only the
browser or app in front of the person asking, and a `station` control changes
Station for everybody using it.

## Answer delivery

The device-scoped **Answer delivery** control offers three display modes. “Show
text as it arrives” applies each canonical text delta immediately. “Reveal text
at a steady pace” smooths paint cadence. “Show text at action boundaries” holds
text and reasoning only in this device's chat projection, then reveals it before
the next tool event, approval request or resolution, terminal event, or error.
Once its lazy-loaded buffer is ready, it spills before accepting a delta
that would take one thread past 24,000 JavaScript string units (UTF-16 code
units), or after 4,096 held events. A larger single delta passes through.
The buffer also caps held threads at 64 and total text at 96,000 string units.
Events arriving while that module loads pass through immediately.

Leaving buffered mode flushes held text. A transient stream interruption
schedules a flush; a terminal authority interruption drops the held projection.
Changing chat ownership also drops that owner's held text, so it cannot appear
in a successor chat.

Buffered display does not suppress or rewrite the server's durable event stream.
Replay capture and another connected device continue to receive canonical events
in order, so two viewers can choose different display modes for the same turn.
Client captures record the selected delivery mode for fidelity disclosure, but
event replay deliberately steps the raw canonical frames and does not recreate
buffered or smooth presentation timing.
