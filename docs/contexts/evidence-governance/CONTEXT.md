# Evidence Governance Context

This area connects execution records to reviews, configured gates, and
repository readiness. Ordinary chat is not automatically a gated Flow run.

## Language

**Receipt**:
A record binding an operation or evidence to its identity and observed outcome. Some receipts support an authorization or gate decision; invocation, revision and independent-review receipts need not contain a verdict. Read the receipt's type and scope before interpreting completion.
_Avoid_: summary

**Evidence**:
An artifact used to support or refute a claim. Evidence can be command output, readiness records, files, human attestations, hosted-panel tool calls, or trust artifacts.
_Avoid_: proof before evaluation

**Flow run**:
The evidence-gated process record for work. It owns gates, verdicts, route-back, exceptions, and reports.
_Avoid_: task status

**Gate**:
A condition in a Flow run that must be satisfied by evidence or explicitly routed, blocked, or excepted.
_Avoid_: approval if computed from evidence

**Gate verdict**:
The outcome of evaluating a gate or Flow run: pass, wait, route-back, block, or exception path.
_Avoid_: done unless receipt-backed

**Route-back**:
A verdict that sends work back to a recovery step while preserving the process path.
_Avoid_: failure when retry is expected

**Exception**:
An explicitly accepted deviation recorded for a gate, with a reason and declared authority. It preserves the missing/failing evidence instead of converting it into a passing test. Station's exception API accepts an authority label; that string alone is not proof a human approved it.
_Avoid_: skip

**Readiness evidence**:
Evidence derived from Veritas readiness and attached to Flow as a
Station-asserted `governance.merge-readiness` claim. The bridge uses `assumed`
for a ready result; it does not relabel a Station assertion as independently
verified evidence.
_Avoid_: Veritas MCP evidence

**Trust bundle**:
A Surface artifact containing claims, evidence, policies, and events.
_Avoid_: readiness record

**Trust report**:
A readable Surface projection of a trust bundle, including claim status and transparency gaps.
_Avoid_: source evidence

**Transparency gap**:
A missing, stale, conflicting, or insufficient evidence condition exposed in trust state.
_Avoid_: warning if it affects trust

**Merge readiness**:
The Veritas-derived state of whether a repository change satisfies configured standards and evidence requirements.
_Avoid_: CI status when governance is included

**Repo standard**:
A Veritas-governed expectation about a repository. Protected standards require attestation when changed.
_Avoid_: lint rule if policy is broader

**Policy class**:
A Flow Agents enforcement category such as workflow steering, quality gate, stop-goal-fit, or config protection.
_Avoid_: hook when discussing product behavior

**Governance surface**:
The Veritas artifacts, standards, evidence, and checks Station uses to govern itself.
_Avoid_: compliance folder

## Relationships

- A Flow run evaluates gates against evidence and writes reports.
- Veritas produces merge readiness records; Station maps those records into readiness evidence.
- Surface owns trust bundle and trust report semantics; Station renders them.
- Flow Agents policy classes shape process discipline before, during, and after agent work.
- Veritas shadow is the working-tree governance readiness check for Station itself.

## Implementation route

- [Flow policy](../../../src-server/services/orchestration/flow-policy-sidecar.ts)
  attempts a Session binding only for an explicitly selected, non-retired
  `metadata.flowDefinition`; a workspace definition alone is insufficient. The
  public start command does not accept it, so no chat or Task can be started
  with a Flow today.
  [Session attachment](../../../src-server/services/flow/orchestration-flow-gate.ts)
  resumes a saved run only when its Session ID, subject and definition ID
  match. A conflict emits a warning and leaves the saved run and its exceptions
  untouched. The Session can still start. Completion evaluates gates only for
  a binding recorded in Session history.
- [Readiness bridge](../../../src-server/services/flow/flow-readiness-bridge.ts)
  attaches the Veritas record using the claim semantics above.
- [Readiness service](../../../src-server/services/evidence/veritas-readiness-service.ts)
  shares a cached or running result only for the same workspace and check.
  A request for one check cannot supply full merge readiness to Flow.
  Refresh joins a matching run or starts a new one. Different checks run
  in sequence within a workspace. Full readiness requires a readable
  evidence record whose run ID matches the CLI summary. If the record is
  missing or mismatched, automatic attachment leaves the gate's missing
  evidence verdict in place and reports the error.
- [Merge readiness](../../../src-ui/src/components/readiness/ReadinessPanel.tsx)
  marks a previous Project's result during a switch and disables setup and
  refresh on that result. After a failed refresh, retry before relying on a
  verdict. [Trust bundles](../../../src-ui/src/components/trust/TrustPanel.tsx)
  show claims for a selected artifact. A verified claim alone does not
  authorize an action or satisfy a gate.
- The [Flow console](../../../src-ui/src/components/flow/FlowRunConsole.tsx)
  separates the original gate verdict from its current standing. Keeping
  an evaluation in a Task retains that specific run, gate and evaluation.
  Changing the Project, evaluation or authority closes an open Task picker.
- [Independent review](../../../src-server/services/evidence/review-evidence-module.ts)
  validates finding structure and exact Git locations. Reviewer confidence and
  reproduction labels remain declarations unless separate execution evidence
  supports them; a readable receipt is not an independent proof of the defect.
- [Stopped runs](../../../src-server/services/flow/stopped-flow-runs.ts) finds
  runs that are out of attempts by Project, with or without a chat. The
  [Inbox](../../../src-server/services/projects/attention-projection.ts) lists
  and counts them only for a person who may read that Project and accept the
  exception, until the run goes on or somebody accepts it.
- [Exception recording](../../../src-server/services/flow/flow-run-service.ts)
  forwards the gate, reason and authority to Flow. Its route and configured
  policy own access; the displayed authority label is not an identity attestation.
- [Command evidence](../../../src-server/services/flow/flow-command-evidence-bridge.ts)
  and [review attachment](../../../src-server/services/evidence/flow-review-evidence-attachment.ts)
  have separate input and attribution rules.

The [module map](../../architecture/module-map.md) links behavior tests. Read
the actual receipt and its source revision before interpreting a summary badge.

## Flagged Ambiguities

**Approval / review / gate**:
Approval authorizes an action. Independent review supplies attributable findings or assessments. A gate evaluates evidence under its policy; the review receipt itself has no gate verdict.

The [gate card](../../../src-ui/src/components/flow/FlowGateVerdictCard.tsx)
lists missing expectations reported with a wait, block or route-back. A
retained Task evaluation shows the original decision and any recorded
exception. Only a Session block that explicitly requires an exception
prompts for one.

**Done**:
For a gated completion claim, name the pass verdict, explicit exception or NOT_VERIFIED state and its receipt. A completed review request can contain failed reviewers, and a completed invocation is not proof a work gate passed.
