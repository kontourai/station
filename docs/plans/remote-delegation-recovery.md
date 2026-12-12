# Recover remote delegation across Station restarts

This plan implements the personal fleet recovery acceptance in [#485](https://github.com/kontourai/station/issues/485). A coordinator keeps the Task on one Station, sends a bounded job to an enrolled runner, and can recover its result after a restart. If the runner becomes unreachable, the Task shows what is known about the original attempt and offers continuation when the operator can safely authorize it.

## Delivery

The estimates are cumulative engineering time for one engineer using existing enrolled hosts. Published release status and two-host qualification have separate receipts.

| Milestone | Estimate | Delivery and acceptance |
| --- | --- | --- |
| Personal two-Station preview | 3–5 weeks | First, preserve the attempt ID when the peer's reply cannot establish whether a portable create started. Next, persist the sender intent and intent to collect the result before forwarding. Reconcile by the original attempt and deliver the result to the recorded parent after restart. |
| Recovery and continuation in the Task | 6–9 weeks | Show the runner, selected workspace revision, confirmed effects, unknown outcome, and exact result. Add an operator-authorized successor Session from a verified revision and retained context when the earlier attempt is reconciled. Exercise sender restart, receiver restart, host loss, revocation, delayed completion, and a changed destination on two independently running machines. |
| Tool-level placement | 9–14 weeks | Evaluate whether an individual operation needs a different host. Start with one bounded file read and one supervised command. Prove target-specific authority, durable command results, cancelled and interrupted operations, and disposable runner lifecycle before adding mutation tools. |

### Persist the sender attempt and recover the result

The [durable Station Agent](../architecture/modules/orchestration.md#durable-station-agent) owns native turn recovery. The [receiver claim](../guides/delegation-attempt-claims.md) owns whether the peer accepted the initial turn. Delegation result delivery owns the wake in the parent. Use these paths for the personal scoped-peer pilot.

1. Use the portable create's original request and attempt keys. Before forwarding, durably bind the sender, parent conversation, normalized intent, selected environment, current peer grant, and workspace binding. Persist references and digests, with bearer credentials retained by the existing credential owner. Concurrent submissions of the same intent join the record. Changed intent under the same key is refused. A storage refusal sends no request.
2. On a confirmed response, attach the exact child Task and accepted turn to the recorded parent. On restart or a lost reply, do a read-only lookup under the original eligible grant. Use the receiver's verified Task and Session facts to bind the result watch. A missing, preparing, or unknown receipt stays unresolved. A replacement grant or host requires a new operator decision.
3. Reuse the existing result delivery and reconciliation path. Prove recovery from a crash after B accepts and before A attaches the result watch. Cover duplicate submits, missing and delayed replies, storage failure before forwarding, a revoked or rotated grant, and a late result from a fenced attempt. A repeated request or a late response must neither start another worker nor deliver a second completion.
4. After the two-instance tests pass, exercise two independent personal Stations with a real supported Agent and a disposable repo. Restart the coordinator while the runner remains active. Separately disconnect the runner after acceptance, including after a harmless observable effect. Retain exact build, attempt, host, revision, and result evidence. Record time to recover and duplicate starts and deliveries.

[#484](https://github.com/kontourai/station/issues/484) owns scoped receiver execution. [#3513](https://github.com/kontourai/station/issues/3513) owns coordinator wake and supervision. [#2875](https://github.com/kontourai/station/issues/2875) and [#3165](https://github.com/kontourai/station/issues/3165) own workspace preparation and successor handoff. [#486](https://github.com/kontourai/station/issues/486) owns disposable runner lifecycle. The Project home's own recovery remains [#495](https://github.com/kontourai/station/issues/495).

Use a default-off Feature Preview for the integrated sender recovery user journey. Disabling it stops new preview work. Specify how retained attempts remain inspectable under their original authority before enabling it. Route the implementation through focused tests and fresh independent review. Codex Sol implements. Separate OpenCode GLM‑5.4 runs review the change and verify the same revision.

## Show the work in the product

The calling Task's Overview can show retained attempts from its lead Session
while Remote delegation recovery is enabled. The operator can compare the
runner, original attempt and accepted turn, and read the retained result for
that turn. A prepared attempt can show the requested Git commit once the runner
confirms it checked the matching resource and revision before start. See the
[attempt claims guide](../guides/delegation-attempt-claims.md#see-remote-work-on-the-task)
for the operator workflow. Operator-authorized continuation still requires a
successor Session and evidence that late results cannot settle it.

Keep the README headline and product promise in the existing [differentiators](../strategy/differentiators.md) record. Use these additions as supporting copy once the associated proof exists.

| Surface | Suggested copy or content | Evidence needed |
| --- | --- | --- |
| Preview release note and Task status | “Station couldn’t confirm this remote start. Check the original attempt.” Show the runner and attempt beside the action. | Executed lost-reply and confirmed-refusal cases. |
| Short demo and product tour | “Restart Station. Come back to the same Task.” Show an active worker continuing, then the result appearing once on the coordinator. | A real two-host run on a published preview build with the demonstrated engine named. |
| Task review and launch note | “See what ran, where it ran, and what you can safely do next.” Show the current revision and verification beside the work. | A runner-loss demo with an uncertain effect and a separately authorized continuation. A phone capture can demonstrate the same Task and available actions when that path has been exercised. |
| Technical guide and FAQ | “One Task, across your computers.” Diagram the device, the Station that owns the Task, and the runner. Answer what happens when each one disconnects. | A checked diagram against the exercised implementation, with preview and engine limits in the guide. |

bb's [harness announcement](https://x.com/i/article/2130747339921137665) uses a simple architecture diagram and opens with a recognizable interruption. Use that presentation approach with Station's own screens, terms, and evidence. The Station demo should end on the Task's host, workspace revision, and result or recovery action. Claims about automatic host replacement, uncommitted files and provider-native continuity need separate proof.
