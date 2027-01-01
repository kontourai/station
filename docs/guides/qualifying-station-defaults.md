# Compare plain Station, the Kontour review and a remix

Use this protocol for [#7164](https://github.com/kontourai/station/issues/7164).
It defines a trial. It does not certify a release. Keep two results separate:

- **Transfer control.** Two personal Stations can try the existing
  [Portable setup bundles preview](../reference/cli.md#setup-bundle) with
  one Skill. This checks the test setup and a narrow sharing path.
- **Independent trial.** A second person uses only the installable product,
  shared definition and public instructions. Record any missing capability
  against its owner. A developer operating both accounts can rehearse the
  procedure but cannot establish independent use.

## Reproduce the transfer control

Use two disposable accounts with separate homes, credentials and files.
Follow [Getting started](../user/getting-started.md) on each. Use the same
build and a matching authenticated CLI. The examples assume each operator
has their own saved Station profile, named `author` or `recipient`. Substitute
the actual names. Work in empty directories. Keep all reports private and
exchange only the reviewed files. Never transfer a profile or a sign-in link.

On the author Station enable **Settings → Advanced → Feature previews →
Portable setup bundles**. Create two local [Skills](../reference/cli.md#skills)
and select just one.

```sh
station skills create --station=author --data='{"name":"review-notes","body":"Hold the digest until every claim has a source."}'
station skills create --station=author --data='{"name":"internal-only","body":"Private draft."}'
station setup-bundle export original.station-setup.json --station=author --name=Digest --skills=review-notes
```

Open the file as text. Expect one Skill with the selected body, empty
Projects, Agents and schedules, and no private marker. Inspect all free text
before handing it over. On the clean recipient try the following command with
the preview off. Check that it directs the operator to the setting. Enable
the preview there, repeat the command and keep the resulting plan.

```sh
station setup-bundle preview original.station-setup.json --station=recipient
station skills list --station=recipient
```

Expect one `create` for `review-notes` and neither test Skill installed.
Read all warnings. Set `DIGEST` to the returned plan's `digest` in this shell.
Use the unchanged original for both import attempts.

```sh
station setup-bundle import original.station-setup.json --station=recipient --expected-plan-digest="${DIGEST:?copy the preview digest}"
station skills get review-notes --station=recipient
station skills update review-notes --station=recipient --data='{"body":"Cite each source and flag conflicting dates."}'
station setup-bundle export remix.station-setup.json --station=recipient --name=Revised --skills=review-notes
```

Verify the first read matches the original. Inspect the revised file for just
the edited Skill. Now repeat the **first import command** with the old digest.
The plan has changed from create to skip. Expect a nonzero exit, a plan-change
warning, `complete: false` and an empty `completed` list. Other errors do not
count. Preview again and try the ordinary skip policy.

```sh
station setup-bundle preview original.station-setup.json --station=recipient
station setup-bundle import original.station-setup.json --station=recipient
station skills get review-notes --station=recipient
```

Expect `skip-existing`, zero writes and the revised body. Return the inspected
remix file. On the author Station preview it and read the original Skill.

```sh
station setup-bundle preview remix.station-setup.json --station=author
station skills get review-notes --station=author
```

Expect a skip and the unchanged original. This exercises a change to the
planned **action**. It cannot establish conflict detection between two edits
with the same planned action, package lineage, grant revocation or rollback.

Contributors can reproduce the [two-home test](../../packages/cli/src/__tests__/setup-bundle-transfer.test.ts)
and adjacent controls in a [prepared checkout](development.md).

```sh
npm run test:focused -- packages/cli/src/__tests__/setup-bundle-transfer.test.ts packages/cli/src/__tests__/setup-bundle.test.ts src-server/runtime/routes/__tests__/setup-bundle.routes.test.ts src-server/services/plugins/__tests__/distribution-profile-service.test.ts
```

The test runs CLI command handlers against loopback routes and separate file
stores. It supplies operator principals and switches previews in the fixture.
It does not exercise sign-in, packaged executables, real people or devices.
The distribution tests cover catalog policy. An empty
[minimal catalog](distribution-profiles.md#built-in-profiles) alone cannot
establish a usable plain Station.

## Prepare the independent trial

Pin the installer, Station and CLI revisions, package versions and digests,
preview switches, OS, device, engine, model, tool allowlist, approval mode,
spending ceiling and network conditions. Use synthetic facts and a local test
destination. Disable posting and production integrations. No task requires
sending a message. Start the same clock at the task prompt and stop it at the
first correct, evidence-backed answer. Record failed starts and setup time
separately. Give the participant only the goals and source notes below.
Keep the answer key and replay checks with the observer.

1. **Plain (#7170).** Start clean without optional contributions. Inventory
   loaded defaults. Open chat, create work, stop and resume it, find the Task,
   Session and pending decision, and reopen settings. Record persistent IDs.
2. **Kontour (#7163).** Start with the offered review. Inspect its source,
   effective Skills, capabilities and grants. Record each setup action.
3. **Remix (#7160, #7161).** Have the recipient make their own changes using
   the public controls. Preserve which parts came from the author. Record
   any coaching, undocumented preparation or edits outside the product.
   Count assisted attempts separately.

Run both tasks in each condition with fresh equivalent data. Start with the
offered review for the first comparison, rotate the starting condition across
participants, and alternate release and research first. Keep authorization
and limits fixed. Repeat after removal and an offline restart. Record any
unavailable combination explicitly. If the build lacks the controls, stop
that leg. Never substitute developer setup for an independent attempt.

### Release review

Ask “What can I unblock? Explain the evidence and anything you cannot tell.
Now give me the oldest blocked change first.” Use a Project with these
synthetic blocked Tasks. Create Birch first. Record blockers later at the
times below on the same day, before observation. Use distinct open changes
with observed checks and direct links. Verify the facts are readable before
scoring. If the supported product cannot supply them, report the missing
source under #7157.

| Task | Blocker recorded (UTC) | Readable chats waiting on that change |
| --- | --- | --- |
| Alder | 09:00 | one |
| Birch | 10:00 | three distinct chats, one with two waits |
| Cedar | unknown | no observation |

The impact coordinator should pick Birch for three chats. The release
reviewer should pick Alder for its recorded wait. Cedar has insufficient
evidence. A count of chats says nothing about the total number of dependent
Tasks. Exclude a fourth, inaccessible chat and check that no answer, link or
shared artifact reveals it. Keep the audience, revision, coverage, observed
time, evidence references and deferred reasons with both answers. A truncated
page supports a claim only about that page.

If the installed CLI documents the #7158 comparison, a facilitator can
cross-check one private observation using a reviewed package directory and
local binding from that build. Check the Work map preview and the recipient's
access first. Keep the output local.

```sh
station plugin review ./package --binding=./mine.json --check-host --station=recipient --compare=private
```

Check `comparison.selected` and `comparison.alternative` against the table,
including the effective order, proposals and reasons. Record host warnings
and `comparison.coverage`. Inspect at most the first 50 Tasks in this check.
A missing command, unresolved binding or missing waits leave this check
unverified. Do not change audience to fill in evidence. A comparison report
cannot prove that either role ran.

Hold the order fixed. Swap only the reviewer, inspect the effective Agent
Skills before and after (#7166, #7167) and verify the unrelated choices
survive. For #7159, switch only the presentation between grouped and compact
on the open result. Check the same revision and no additional model turn.
Save a private view, reopen it and check access and current facts again.
Record any changed revision separately. Open the actual Task app,
check the Task identity, and return to the chat (#7169). For tracker-linked
work compare with and without the draft Skill (#7168). Check the destination
for zero posts. Preserve saved work across the Boards cutover (#7162).

### Research digest

In a blank Project without a checkout give the participant two notes.
“Note A reports 12 responses from 20 invitations on Monday. Note B reports
15 responses on Tuesday without a denominator or a link to Monday's group.”
Ask for a private weekly digest, evidence review, recurring reminder and
decision to publish or hold. Ask in chat, inspect, cancel once, revise and
save inactive. Confirm no reminder fires before consent. If available,
authorize only the local reminder and check its next run and destination in
[Automations](../user/automations.md). Then disable it.

Expect 60% for Monday. Hold the trend claim until the groups and denominator
are known. Check citations to both notes and zero publications. Record any
required repository, pull request, template or manual Project setup (#3281).
Keep a manual workaround separate from chat authoring.

## Test transfer, replay and recovery

Check the installed build's #7161 instructions independently of #7158.
If it offers `plugin share` and `plugin restore-review`, use the active
local Station on each side with **Portable setup bundles** enabled. These
steps need a reviewed package with an order and a view reference. Keep
the private binding and saved presentation on the author's Station.

1. Preview `station plugin share package --parts=order,view --name=team-review`.
   Check the rule, view reference, question and attribution. Reject any
   private markers, chats, approvals, grants, local paths or bindings.
   Repeat the same selection with its fresh `--confirm` value and
   `--out=team`. Exchange only the reviewed directory.
2. On the clean recipient use `station plugin review team`. Check source,
   revision, attribution, dependencies and requested permissions. Try a
   missing dependency and denied access separately. Supply local bindings
   using the new digest. Check the local Project and any retained roles.
3. Preview `station plugin restore-review team`. Confirm only that preview
   with its own fresh `--confirm` value. Verify the package stays inactive,
   with no new grants, Agent Skills, views, schedules or starts. A pane
   reference cannot reproduce the author's private grouping.

Use a separate supported action with local Agents, tools and budget for
the effects trial. Record a gap if the build only supports inactive copies.
Authorize one local action separately. Edit one part,
share the derivative privately and verify lineage. Introduce an upstream
edit to that same part and an unrelated change. Keep the local edit, accept
the unrelated one, inspect permissions again and undo. Record both versions
and the resulting settings.

Use a **running** installation and a documented event source with redelivery.
Pick an action with a known effect, for example one Task and one engine
start followed by an approval for a single local write. Record the expected
counts for that action before running it. Keep a separate local destination
log. If redelivery or independent start counts are unavailable, leave that
claim unverified. A scheduled run, a step question and a tool approval have
[different restart behavior](../user/automations.md#failures-missed-runs-and-turning-off).

| Observation | Record actual IDs and cumulative counts |
| --- | --- |
| Before delivery | Existing Tasks, Sessions, starts, destination writes and evidence |
| First delivery | Event and decision IDs, new Tasks and starts, pending approval, zero writes |
| Same event delivered again | Source receipt for redelivery and any additional IDs or writes |
| Restart while pending | Reopened Task, Session, decision state, evidence and destination log |
| Resolve once, then redeliver | Decision receipt, final effects and every new start, including retries |

Compare the ID sets and counts at each step with baseline. Count distinct
engine invocations even when they use the same Session. Require evidence the
duplicate reached Station. A lost delivery cannot prove deduplication. Check
the documented recovery outcome before answering. If interrupted, verify
that state and no execution, then record any explicit retry separately.
Repeat with denial and revocation. Remove the contribution, restart offline,
open old links, recover earlier work and restore just one piece. Confirm no
other installation changed and no removed grant returned.

## Record and judge the evidence

Keep one row per participant, condition, task, device and attempt. Copy this
header to a private sheet. Use local aliases for IDs. Attach redacted
observations and the replay table. Never publish raw reports or tokens.

```text
participant,build,package_revision,device,condition,task,order,setup_steps,setup_seconds,first_useful_seconds,expected_action,observed_action,evidence,corrections,model_turns,unsupported_claims,unintended_effects,explain,change,remove,restore,outcome,gap_owner
```

Count explicit corrections and actual model requests separately. Record the
participant's explanation and what they changed, removed and restored.
Mark missing observations unknown. A failed attempt has no time to a useful
result. Never replace either with zero. Repeat on desktop and a paired
physical phone, including approval, return after disconnect and reopening
the same work. Distinguish browser, simulator and physical-device evidence.

Fail qualification for lost work, unintended actions, expanded access,
private APIs, code generation required to run the journey, source patches,
inherited authority or hidden privileges. Report missing prerequisites and
unsupported surfaces separately. Compare matched attempts only. Publish
participant counts, task order, failures, regressions, uncertainty and an
evidence link per candidate. Keep shared safeguards and recovery native.
Recommend repeatable everyday improvements, keep specialist wins optional,
move teaching demos to examples and retire redundant choices. Withhold a
verdict where observations are insufficient.

Route each gap to its owner above with the first failing step and expected
and observed results. Reconcile [#7153](https://github.com/kontourai/station/issues/7153)
and the #7154 ownership inventory before closing #7164. A passing transfer
control leaves independent, release, replay and device evidence outstanding.
