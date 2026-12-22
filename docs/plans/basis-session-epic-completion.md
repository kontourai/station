# Basis and session surfaces: remaining epic work

Status: delivered. The branch `feat/basis-epic-418` merged as [#4052](https://github.com/kontourai/station/pull/4052) on 2026-10-23; the epic [#418](https://github.com/kontourai/station/issues/418) remains open. The sections below are that branch's dated working record. This plan tracked the remaining Station work for #418; it is not a shipped-feature claim.

## Delivery

Keep the remaining work on `feat/basis-epic-418` and open one PR after its acceptance cases pass. The branch starts from published integration commit `d96f54887837be058c5e5119b8028daab0befea1`. Merge subsequent integration work or final `main` normally before publication. Preserve the earlier frozen rollup and its evidence.

## Acceptance

- [x] Exact-answer inventory: tools, turn-scoped declared Outputs, decisions and explicit delegation Session references. Lineage never means support. Protocol 3 opts into the shape; older readers retain typed gaps. Continuations bind the dialect, authority and exact scope.
- [x] Outputs in Basis: associate immutable Task Outputs only through recorded declaration provenance, never paths, titles or matching bytes. Unassociated kept Outputs remain separate.
- [x] Inventory presentation: follow inputs, execution, outputs/claims, support/evidence and sources. Preserve explicit gaps, current versus kept scope, and item-local attention.
- [x] #3990: hosted assessments are not captured; malformed or oversized stored indices are corrupt; transient reads stay unavailable. Exercise the real module and fault injection.
- [x] #3863: pin the invariant's Station-only scope, correct Task-creation wording, log exact identifiers, and repair peer credential isolation in room collaboration.
- [x] #3951: a narrow side dock presents inventory without squeezing the transcript into a split column. Verify 400px geometry and focus return.
- [x] #3959: Escape closes the appropriate inventory layer without navigating to a parent view; fault injection must detect loss of the event claim.
- [x] #3975 and #3978: repair the mobile composer prerequisite and app-shell accessible names at their owners, preserving existing journeys.
- [x] #3867 and the complete journey: exercise the MCP reader with real Session identity/ownership, inspection before Keep, exact retention, restart, revocation, publishing entry points, keyboard focus and accessibility relationships.
- [ ] Review documentation, regenerate derived content, run routed checks and Veritas readiness, and retain final combined evidence before the single PR.

## Ownership boundaries

The master integration owns the frozen Basis rollup, its Task-tab integration, current-answer refusal fixture, Details host and reserved-tab revocation repair. Its 1280×900 and 2400px geometry/mutation acceptance must be executed separately; source containment is not acceptance evidence.

Durable inbox and turn-boundary work (#3858/#3859) remains with the runtime workstream. Chat-card workspace labels, motion and scheduling remain with chat polish. Upstream semantic producers keep their own contracts; missing assessment, reviewed-source, narrative or gate facts remain honest gaps. This branch does not infer a supported answer from tool completion or Output existence.

## Local progress

- Assessment state regression: four cases failed on the old owner, passed after repair, failed under old-source injection, and passed restored (11 tests).
- Inventory: exact-turn Output cursor/restart, bounded lineage owner, protocol forwarding and dialect-bound paging pass locally. Removing the storage turn filter and protocol gate produced assertion failures; restored inventory/Output suites passed (47 tests). Server test typechecking passed for this slice.
- Task Outputs: real store/route suites pass (96 tests). Removing the exact producing-turn comparison exposes another turn's same-byte Output and fails the route assertion; restored suites pass (67 tests). Browser proof remains pending.

## Separate shell observations

The real lifecycle whole-page scan additionally found Inbox row visible-label
mismatches and a Project-initial contrast ratio of 4.46 against 4.5. These are
outside the Basis panel and remain unqualified shell follow-ups. The lifecycle
checks the visible Basis panel; the existing Task answer-support journey keeps
its whole-page scan for the original app-shell label repairs. No shell-wide
accessibility or publication completion is claimed by a panel-only pass.

## Evidence rules

Each repaired behavior needs its own baseline or injected failure and restored result at the actual owner or caller boundary. Focused tests are local diagnostic evidence. Browser, real-device, provider, hosted qualification and publication results remain separate. Record unresolved prerequisites explicitly.

## Follow-through evidence at 2026-10-21

- The real local lifecycle passed at `226be8843fd`: inspection before Keep,
  portable App read, explicit Task selection and focus return, frozen Surface
  fixture publication, process restart, reopened Policy met standing,
  revocation to Unassessed, and unchanged retained answer and exact binding.
  This uses a local Ollama transport fixture, not a paid/live provider.
- Header-host relocation alone did not repair the intermittent lost inspection.
  Eager chat-pane registration replaced lazy-renderer ownership in
  `bf2479b0a7e`. Six host/affordance tests, 27 header/pane regressions and UI
  typechecking passed. The lifecycle's axe scan is limited to the Basis panel.
- Withheld unknown tool results and partial Output pages now carry typed gaps
  instead of exact empty claims. Two baseline failures, two committed old-source
  injection failures and 30 restored inventory passes are retained; server-test
  typechecking passed. These changes are later than the lifecycle's source.
- Room collaboration stopped before peer isolation: heartbeat after a brief
  edit returned `updated` where the existing fixture expected `refreshed`.
  The cookie-isolation repair has no complete browser acceptance yet.
- Master-owned geometry, remaining mobile acceptance, final documentation
  readiness and final-main integration remain pending. No push or PR exists.

## Current follow-through

- Latest main `d5c4a9a78e1` merged normally at `f734cadd1d1`; no reset/rebase.
- Task Basis geometry, Process refresh, whole-page axe, 390px dialog containment,
  exact-tab keyboard close/focus and pinned-input revocation passed (3 browser
  cases at `63c6d609c69`). Wide/narrow inventory including 400px side-dock overlay
  passed at `8ac83e5fdd5`; the Project initials contrast repair preserves accents
  on the tile while using readable text for its initials.
- Escape: six baseline passes, removing preventDefault caused the named parent
  navigation assertion to fail, and exact restoration passed all six.
- Authority re-verification replaced the entire protected tree, beyond the old
  catalog-loading boundary. One bounded tab choice now survives by verified
  namespace/API/Task incarnation. The regression failed once against the old
  owner (63 keepers passed), then all 64 passed repaired. Existing-owner
  source review passed; no draft/data/authority retention is inferred.
- Oversized terminal-tool descriptors withheld by the result projector now
  preserve an internal partial-results flag and explicit inventory gap. Two
  baseline and committed old-source-injection failures; 61 restored tests pass.
- Whole Task MCP plus all three Session inventory interop cases passed on the
  cited local source revisions. The chromeless Task host deliberately has no
  portable-launcher button; its old simulated button test is retired, not
  counted as equivalent host integration proof.
- Full room recovery passed at `8474675419d`: reconnect and explicit editor
  re-entry, visible newly published Agent Session history, exact-device revocation
  with access recovery and protected controls removed, then same-home restart
  with durable document/Agent attribution and cleared ephemeral presence.
  The history helper explicitly reopens the native disclosure and requires its
  content visible; reading a closed disclosure no longer supplies false proof.
- All six affected mobile journeys passed at `f00273bfe6c`: Home starts,
  scoped references and quote reload, long transcript virtualization, attachment
  review, and current-host attachment dispatch. The unchanged product paths ran
  against a prepared isolated build; no native-device qualification is inferred.
- Actual main `b94401f21ed` merged normally at `bf03e142e47`.
- Final documentation/readiness and code-health checks remain in progress.
  Provider/native/live-account proof remains outside this epic's local claims.

## Code-health review disposition

The review candidates are advisory complexity in bounded inventory folding,
Output descriptor/cursor validation, exact-answer reads and Keep, the MCP route,
Task tab identity, and the real browser fixture. These branches enforce different
failure/provenance cases; moving them into helpers solely to lower a score would
hide those cases without reducing total branching. Keep the current owner
boundaries and fault evidence. The small SDK error-envelope clone preserves the
same public error vocabulary in independent client modules; no new generic error
framework is needed for this slice. The unused refresh export was made private;
its production caller remains. Final exact-head gate result is recorded separately.

## Successor qualification after pre-push findings

Normal hooks refused the first push at `476d4cdf08e`: a status-only Keep error
lost safe refusal metadata, and the new feature-local container rule violated
the responsive ownership gate. No branch was published by that attempt.

- `e812cddb553` uses the existing generic-message envelope adapter for Keep.
  Eleven client cases pass; old-source injection fails the exact code/retry
  assertion (one failure, ten keepers), and restored eleven pass. SDK types pass.
- `4d048e04ece` moves structural main/support ownership into the real opt-in
  `SplitPaneCompanion` inspection mode. ChatDock adopts those slots and preserves
  the lazy portal, occurrence and request authority. Default rail/sheet callers
  are unchanged; no mobile baseline/allowlist was widened (106/106 gate passes).
- Real 1440/1600/400px layout and focus passed on that head. Removing the shared
  container takeover caused the intended visible-background assertion failure
  at 400px; exact restoration passed the complete journey again. Shared/default
  and host suites passed 79 tests with one existing environment-declared skip;
  context-card and current-answer suites passed 34. UI types and lint pass.
- Existing-owner bounded source review found no blocker in either successor.
  The earlier full-room result remains tied to `8474675419d`; later layout work
  does not add provider, native or deployment qualification.
