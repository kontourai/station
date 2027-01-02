# Test scope

Keep new specs that use a stand-in engine out of `smoke-live`.

Tests prove observable contracts, not implementation accidents. Read the matching source scope as well as this file. Keep fixtures hermetic; tests that start child processes or own shared output require the declared resource classification. [Testing guidance](../docs/guides/testing.md) owns lanes and escalation.

Prevent test proliferation: pass the [test-audit](../.agents/skills/test-audit/SKILL.md) authoring gate before adding any test. Extend an existing owner-boundary test file or table-driven suite whenever the owner already has one instead of creating a new `*.test.ts` file. Never add implementation-coupled, exact source-grep, or duplicate-layer tests that repeat proof already owned at a stronger boundary. When refactoring, delete obsolete tests and test-only production seams in the same PR.

For fixture and cleanup work, follow [Fixture fidelity and test effectiveness](../docs/guides/testing.md#fixture-fidelity-and-test-effectiveness). Use `helpers/connection-fixtures.ts` for engine identity and `helpers/runtime-conversation-fixture.ts` for explicit conversation-open authority. Route unknown mock requests through `rejectUnexpectedFixtureRequest` and import the audited `test` from `helpers/fixture-audit.ts`; never answer an unmodeled API read with an empty success. Use ordinary Playwright actions for user journeys. Forced clicks, synthetic click dispatch, removing disabled/inert, and visibility-based early success hide the behavior under test. Domain-event injection (provider SSE, clipboard payload tests) is a separate, explicitly named fixture seam.

In a fresh worktree, run `npm run build:connect` after dependency setup. The E2E typecheck resolves Station Connect from its built declarations. Run `npm run install:playwright` if the configured browser directory lacks Chromium and its headless shell. Run `npm run typecheck:e2e` and `npm run test:fixtures:check` before the focused browser journey. A UI build or source guard alone cannot qualify a journey. Use `npm run test:journeys:profile` for raw CPU/allocation profiles and `npm run test:mutation:smoke` to prove the curated critical assertions fail under a known defect.

Keep HEAD fixed through a live suite, including instance builds and shutdown. A commit during startup can leave the launcher's expected revision different from the built server's identity, even for a documentation change.

For live theme checks, the operator shell restores account preferences. Select the mode in Appearance and check the saved preference before navigating. The guest entry uses a local Device preference. Verify the rendered theme after reload in both cases. See the [guest Task journey](project-guest-shared-task-live.spec.ts).

For access-loss checks, first show the protected content or exercise the control under the original grant. Verify live removal before navigating, then check the saved link and the server response from that same client. A hidden tab, navigation, or an unrelated server error can make an absence assertion pass. See the [multiplayer validation plan](../docs/plans/multiplayer-validation.md).

For unsaved-navigation tests, exercise the real navigation store and observe the committed URL before and after confirmation. A navigation spy alone cannot prove the registered guard ran. Use the runtime destination registry for route coverage instead of extracting literal strings; routes may be computed. Keep browser action deadlines separate from long provider/reference test budgets, and wait for actual animation settlement before comparing geometry.

Conversation fixtures must advance the current execution consistently across dispatch receipts, conversation-open responses, and history windows. Copied fork events retain their source provenance; they do not make the parent the child's current execution. Reader-transition tests must include the disabled interval before a new conversation starts its first execution, and assert the destination chat's stored identity and pending choice as well as the rendered transcript. For shared dialogs, assert dialog semantics and user interaction rather than DOM ancestry through a portal.

Build example plugins through `buildExamplePlugin` in `helpers/install-plugin.ts`. The private `packages/cli/src/cli.ts` module is not an executable entry point; process fixtures use the supported source bootstrap.

Launcher bootstrap fragments are single-use. For a fresh browser context, use `pairBrowser` in `live/helpers/station-instance.mjs` to mint and exchange a fresh fragment, and await authenticated boot. An absent access-gate element before initialization is not authentication proof. Stateful pairing journeys must own their Station instance when shared-suite traffic would consume its real request quota; never bypass or raise security limits for fixture convenience.
