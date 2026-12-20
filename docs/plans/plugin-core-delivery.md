# Plugin core delivery

This is the active implementation plan for [#2993](https://github.com/kontourai/station/issues/2993),
following the [accepted design](../design/shell-plugins-distributions.md).
The epic is unfinished. The feature branch `feat/plugin-core-epic-2993`
consolidates the implemented repository-binding, panel-state and bootstrap work
in #4046. The owner renewed the instruction to land existing PRs on 2026-10-23;
#4046 may land its qualified subset without closing #2993. The remaining rows
below still require implementation and acceptance.

## Consolidated source

The branch preserves the normal merge histories of:

- #3993: explicit repository workspace binding, including #3997's generic
  Layout/Session panel memory and the owner's reset of old Coding preferences.
- #4017: exact-version, signature-verified pnpm JavaScript bootstrap and its
  verification-workflow consumers.
- Current main, including the already-landed SDK/core bindings from #3992.

These statements identify source, not combined qualification or delivery.
Previous focused, hosted and diagnostic receipts remain tied to their original
revisions. The combined branch needs its own checks and final acceptance.
The owner approved the exact historical public-key secret-scan fingerprint on
2026-10-22. Its attestation is recorded in `.gitleaksignore`; no rule, path or
future occurrence is exempted.

## Remaining implementation and acceptance

| Work | Acceptance owner | State |
| --- | --- | --- |
| Generic `primary`, `presentation`, `drillIns` host | #2995 | Implemented in source: contract fields and refusals, `layout.primaryChat` grant, declaration stated on layout reads, generic `LayoutStackHost`, and a real-browser parity spec over built-in Coding and a fixture plugin layout. Pending: the owner's conditional default placement (Diff docked when the workspace has changes), not built |
| Owner × subject, templates and clone; Board UX | #2996, #2997 | #2996 source implements subject derivation, principal-isolated Project layouts, template binding, clone, policy admission and manage-layouts authority. Route and mutation evidence belongs to this slice; independent security review and hosted qualification remain required. Board UX (#2997) remains pending |
| Install trust, verified signer/digest, grants and update consent | #2998–#3001 | d1 part 1 (offline Sigstore verification, signer pins, lock membership, tier rules) and part 2a (persisted records written by the installer, start-time grandfathered migration) are implemented. Pending: d1 part 2b (API exposure, plugin-manager decision), part 2c (denylist), consent-listener and nonce proofs |
| Required slots and safe mode | #3002, #3003 | Required-slot resolver implemented in source for built-in Home and Inbox/Chat, live Home-role adaptation, default mutation refusals, pane crash recovery and non-authoritative diagnostics. Safe-mode boot/recovery UI (#3003), bundled defaults and round 2 independent review remain pending |
| Distribution manifests, precedence, defaults and branding | #3004, #3005, #3008 | Pending: extension/replacement, reset and authorization-preserving configuration |
| Verified offline default set and public plugin scaffold | #3995, #3006 | [Project Snapshot starter](https://github.com/kontourai/station-plugins/tree/6de97c01e7bee83947eb1f0cd6f54dfc10021ae1/templates/plugin-starter) and [opt-in package staging](../../scripts/lib/optional-plugin-packages.mjs) are available. Owner review of the lock, default admission and update and removal policy remain pending. |
| Board, Browser and Device extraction | #3007 and the design's extraction sequence | [Project Board](../guides/plugins.md#kontour-ai) is a separate, optional layout. Keep the built-in Board until owner review is configured and saved placements, recovery and rollback are qualified. Browser and Device remain pending. |
| File, PR-review and Coding extraction | #3009 and the design's jG/jF/jP sequence | Pending: public SDK-only consumers, migration and replacement-plugin acceptance |
| Home and Inbox/Chat extraction | #3010, #3011 | Pending: required-slot integration and approval-channel acceptance |
| Plugin authoring and complete learning path | #3012 | Updated with each implemented contract; final end-to-end authoring proof remains pending |

SDK-4 and the Ghostty/TerminalView prerequisite (#3994) retain their existing
owners. This branch consumes their published contracts and coordinated source;
it must not build a second terminal or pane-command implementation. Coding has
no interim terminal under the accepted owner decision.

OPEN-11 was answered on 2026-10-22: high-risk approval decisions use a
kernel-owned channel; ordinary approvals stay in the shell. Approval extraction
still requires implementation and tests for that boundary.

## Completion rule

Do not close the epic because the current PR is green. Each row needs its actual
caller, persistence migration, negative/mutation proof and updated canonical
documentation. Security slices need independent security review. The combined
candidate needs exact-head protected PR and queue qualification; publication,
offline installation, real browser/device behavior and provider outcomes remain
separate evidence. Unavailable prerequisites remain unfinished work.
