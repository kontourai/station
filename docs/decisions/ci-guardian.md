---
status: current
subject: Keep merge protection while validating repository-owned CI recovery
decided: 2026-12-25
evidence:
  - kind: doc
    ref: .github/workflows/main-guardian.yml
  - kind: doc
    ref: scripts/main-guardian-incident.mjs
  - kind: doc
    ref: docs/guides/testing.md
---

# CI recovery works without a running Station

Keep the merge queue and its integration and Cold Home checks during
observation. A GitHub Actions workflow owns failure intake and verification.
Plumb owns incident evidence and worker leases. Telltale transports events.
Station provides optional human controls, event delivery and usage analysis.
When Station is offline, the GitHub issue remains the handoff to a maintainer.
No automated repair, revert or merge is authorized by an incident marker.

## Before a queue experiment

Use a private disposable repository with no deployment credentials. Copy the
Guardian workflow and scripts from the candidate and install the same published
Plumb version. Run these checks through GitHub Actions and the released plugin.

1. Establish a passing push, then break a real assertion. Check the failed
   step, prior SHA, suspect commit, artifact and issue from a separate client.
2. Race two workers against one incident. Require one winner. Release it.
   Repeat the failure and verify one issue, the updated packet and all labels.
3. Deliver an old success, a push with statics skipped and an API outage.
   None can establish recovery. Restore the assertion and verify closure
   against a passing descendant with the original failure covered.
4. With Station offline, verify that an accountable maintainer receives the
   incident. Verify recovery after restart and when no worker claims it.
   Rehearse an overlapping change and a rollback. Retain run and issue links.

Measure runner-minutes per landing, p90 time from ready to merge, red-main
minutes, recovery time, Nightly publication and operator interventions over
comparable windows. Use the [CI health report](../guides/testing.md) and
record attribution coverage for usage. Post-open tokens include legitimate
review. Commit counts cannot establish token savings.

Keep scheduled full qualification and exact-source RC and stable release
gates. Observe several real failures alongside the queue before a bounded
trial. Require independent review of the evidence and a saved ruleset.
Restore protection on a missed incident, false recovery, lost integration
coverage or delivery regression. Keep the queue if net savings are unclear.

## Long-term ownership

After the recovery policy has evidence from real incidents, extract a
standalone `ci-guardian-kit` following the
[aidlc-kit](https://github.com/kontourai/aidlc-kit) pattern. It should
coordinate confirmation, bounded repair attempts, reviewed revert proposals
and independent verification through Flow. Keep it separate from Flow Agents
and the [Station plugin](https://github.com/kontourai/station-plugins).
Prove adoption in another repository without a running Station before treating
the kit as portable.
