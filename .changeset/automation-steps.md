---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
'@kontourai/station-cli': minor
---

An automation rule can run in steps and wait for a person between them
(the `automation-steps` Feature Preview, off by default). A `dispatch-task`
action gains optional `steps` (`AutomationStep`, `AutomationStepChoice`);
`AutomationActionIntent.state` adds `waiting`, with `stepIndex`, `wait`
(`AutomationStepWait`, whose opaque `id` names the question in every
answer), `stepAnswers`, a write-once `firstTurnId`, a write-once `posture`
(`AutomationRunPosture`: the approval mode and confinement the engine was
actually run under at the first turn) and `slotReleasedAt` (set when a run
with an unknown outcome stops holding an execution slot); a Task read's `automation` gains `steps`
(`AutomationTaskStepsProjection`) with the open question, its `waitId` and
every recorded answer. `AUTOMATION_OPERATOR_SURFACE` adds `answer-step`
(`POST /automations/runs/:target/answer` with `{ waitId, choiceId }`), which
only the operator in person may call; `AUTOMATION_REVOCATION_CAUSES` adds
`steps-preview-disabled`; `AUTOMATION_SUPPRESSION_REASONS` and
`AutomationStartFailure` add `step-wait-limit`;
`AUTOMATION_EXECUTION_LIMITS` adds the step limits and the caps on open
stepped runs (`maxWaitingRunsPerRule`, `maxWaitingRuns`). Task memory marks
a question an automation run wrote (`TaskMemoryRecord.automation`,
`TaskRecordAutomationMark`): an ordinary write to a marked question is
refused with the new `automation-question` refusal, and no other question is
affected. The SDK adds `answerAutomationStep` and `useAnswerAutomationStep`,
and the CLI adds `station automation answer-step <run-id> <wait-id>
<choice-id>`. A rule without `steps` is unchanged.

An automation action's turn limit (`budget.maxTurns`) is now enforced
whether or not its turns report token usage. Before, an engine that reported
no token totals had no turn limit at all, with or without steps.
