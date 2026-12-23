# UI scope

Read the [module map](../docs/architecture/module-map.md) and relevant design. Use contract fields and canonical navigation and state primitives. Guard dirty views. Claim only what the runtime proves.

Use React Query SDK hooks and shared selectors. Label filtered or actionable counts. Use `setLayout` for layouts, `setProject` for Projects without one. Register dirty state with `useUnsavedGuard`. Use `navigate` for routes and `guard` only for local changes. Double guards can lose pending actions.

Cover changed user-visible behavior at the narrowest appropriate layer.
Before arming UI changes, check the PR bundle report's [Cold Home first paint](../docs/guides/development.md#cold-home-first-paint) deltas. Use `npm run ui:first-paint` if missing. Past no extra requests and 1,024 normalized bytes per merge, the queue needs owner approval.

## Conversation boundaries

Read [Station connections](../docs/design/station-connection.md) before changing
a conversation surface or controller. The connection/controller owns the target;
a surface never derives host authority. Snapshots, outbox rows and query/state
keys carry Station identity and authority. Resolve capabilities at that boundary
and consume `ConversationCapabilities` or explicit ports in shared controls.

Use `components/conversation/ConversationBody.tsx` for the body,
`components/chat/ChatInputArea.tsx` for replies and
`components/chat-start/StartComposer.tsx` for initial drafts. Sends use the bound
`components/conversation/conversation-transport.ts` and durable send controller;
Stop uses `components/conversation/ConversationStopControl.tsx`, approvals use
`components/conversation/useApprovalAnswering.ts`, delivery uses
`components/chat/message-bubble/MessageDeliveryNote.tsx`, and failures use
`utils/stationFailure.ts` (composed with the provider-domain translator).

Register adapters and required owner consumption in
`scripts/conversation-surfaces.json`, including its failure publishers. History and
Inbox owners are active. Exact fingerprint contracts describe host-shell/domain
adapters and diagnostic disclosures; they do not exempt new conversation code.
Run `npm run gate:for -- <paths>` and
`node scripts/conversation-boundary-gate.mjs`. Its G1–G5 scanner only proves
structural rules: keep real consumer/action and two-Station isolation tests.
The syntax/file baseline may only shrink with `--update`; never add an exception
for a new surface or move inherited debt to another filename.

Follow [journey profiling and mutation](../docs/guides/testing.md#fixture-fidelity-and-test-effectiveness). Measure mounted behavior before caching. Use canonical keys, bounded collections and batched I/O. Preserve snapshot authority and freshness. Verify layout, hit testing and writability in-browser.

Reuse `.choice-trigger`, `.choice-caret` and `ArrowDownGlyph` for compact pickers. Keep picker behavior in its owner. `ResponsiveDialogSurface` supplies behavior and geometry. Consumers own overlay, background and foreground styles. Preserve visible keyboard focus and 44px mobile targets. Check every affected caller at narrow widths and in both themes.

Before styling, check a shipped caller, `@kontourai/ui/react` and the [shared presentation recipes](../docs/patterns/frontend.md#styling-and-responsive-behavior). Preview choices. Prefer switches and menus; checkboxes for multi-select. Right-align actions, primary last, except guided steps.

In framed shell routes, `PageFrame` owns gutters, `PageSection` owns titled sections, and `PageRow` owns label/description/control rows. Parents own child gaps. Controls own type, padding and states. Keep feature geometry local. Change the common owner and remove matching overrides together.

| Conversation surface | Shared owner |
| --- | --- |
| Dock, attached session, coding tab | `components/conversation/ConversationBody` |
| Reply and exact needs-input draft | `components/chat/ChatInputArea`; exact adapters retain request identity |
| Owner, member and guest Task history | `components/conversation/SharedTaskHistoryList` |
| Desktop and mobile Inbox | `components/chat-dock/useInboxPanelController` |
| Request failure and durable error publisher | `utils/stationFailure`; provider policy stays in `utils/chatErrorTranslation` |

## UI definition of done

- Make status and next action clear at a glance. Group controls. Name icon buttons. Label risky actions. Give charts units and text. Never rely on color alone.
- Render loading, empty, failed with retry and partial reads. Inspect native-size PNGs at 320px, 390px and 1440px, both themes. Fix clipping, double frames, split words, crowding, stray actions. Check focus.
- [Messages that appear](../docs/patterns/frontend.md#styling-and-responsive-behavior) attach to their control, look like notices, move nothing.
- Walk from real entry to saved result. Compare a shipped sibling. Keep one primary action and a way back.
- In a temporary home, test defaults then [combined previews](../docs/guides/testing.md#combined-preview-journey). Reload, verify switches, record paths.
- Check long values at Compact 125% and editable phone fields at 90% (16px floor). Open folded controls. Review [Gallery measurements](../docs/guides/testing.md#gallery-product-assertions).
- Use [test-audit](../.agents/skills/test-audit/SKILL.md) for behavior regressions. Record before, after and gaps. Run [deslop](../.agents/skills/deslop/SKILL.md) on the staged diff.

Panes use published `@kontourai/station-sdk` exports and subpaths, `@kontourai/ui/react` and `@kontourai/station-contracts`. Never import `src-ui`.

| Pattern | Shell (`src-ui`) | Pane packages |
| --- | --- | --- |
| Standard action | `Button` (`components/Button`) | `ActionControl` from `@kontourai/station-sdk/action-control`; not the SDK barrel `Button`, which defaults to `type="submit"` |
| Error with retry | `ErrorState` (`components/state`) with an `action`; `variant="compact"` inline | `ErrorState` from `@kontourai/station-sdk/error-state`, same props |
| Message after an action | `AttachedNotice` on its control; `WriteOutcome` beside its button | No published primitive yet; ask first |
| Empty | `Empty`; `FilteredEmpty` when a filter hides results | `Empty` from `@kontourai/ui/react` (shell-only `FilteredEmpty`: give `Empty` a clear-filter action) |
| Loading | `SkeletonList` (rows), `SkeletonBlock` (region); a conversation's first load uses `ConversationLoadingStage` | `Skeleton` from `@kontourai/ui/react` |
| State, kind or count | `StatusChip`, `Tag`, `Count` (`components/`) | `StatusBadge` or `Badge` from `@kontourai/ui/react` |
| Dialog | `Dialog`; `ConfirmModal` for a confirmation | `host.confirm(...)` for a confirmation; no pane dialog owner yet, so ask before adding one |
| Disclosure | `DisclosureToggle` for a folded list section | No published primitive; a native `button` with `aria-expanded` |
| Key/value, table | No primitive; semantic `dl`/`table` with `--k-*` tokens | Same |

`ui-css-slop:ratchet` caps literal spacing, uppercase, tracking, reduced type sizes and chip roots. `lint:component-style` caps alert roles outside state owners, including in Connect. Use `ReadFailure` or `ErrorState`.

Layout, touch targets and dialogs: [responsive UI](../docs/guides/responsive-ui.md). Data ownership, tones and styling: [frontend patterns](../docs/patterns/frontend.md).

## Product copy

See the [UI copy guide](../docs/guides/ui-copy.md) and [glossary](../docs/glossary.md#user-facing-labels).

- Prefer status badges and at most one action. Aim for descriptions under 100 characters. Use sentence case and `…`. Cut jargon, issue numbers, defensive negations and filler. Use Details.
- Run `npm run ui-copy-length:ratchet`, `npm run ui-copy-style:ratchet` and for CSS `npm run ui-css-slop:ratchet`. Rewrite failures. Use `--update` only for shrinkage or reviewed exceptions.

## Design system

See [DESIGN.md](https://github.com/kontourai/ui/blob/main/DESIGN.md) for UI, brand and copy rules (`node_modules/@kontourai/ui/DESIGN.md`). Inherit component typography or use `--k-text-*`. Station’s `--k-text-sm` follows Comfortable/Compact. Use kit color, radius and `--k-space-*` tokens. Check computed values when migrating: `--space-2` is 4px, `--k-space-2` is 8px. Leave OPEN decisions with their owners.
