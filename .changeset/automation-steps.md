---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
'@kontourai/station-cli': minor
---

An automation rule can run in steps and wait for a person between them
(the `automation-steps` Feature Preview, off by default). A `dispatch-task`
action gains optional `steps` (`AutomationStep`, `AutomationStepChoice`);
`AutomationActionIntent.state` adds `waiting`, with `stepIndex`, `wait`,
`stepAnswers` and a write-once `firstTurnId`; a Task read's `automation`
gains `steps` (`AutomationTaskStepsProjection`) with the open question.
`AUTOMATION_OPERATOR_SURFACE` adds `answer-step`
(`POST /automations/runs/:target/answer`), which only the operator in
person may call; `AUTOMATION_REVOCATION_CAUSES` adds
`steps-preview-disabled`; `AUTOMATION_EXECUTION_LIMITS` adds the step
limits. Task memory reserves the `automation-step-` record key prefix
(`TASK_RECORD_RESERVED_KEY_PREFIX`): an ordinary write to it is refused with
the new `key-reserved` refusal. The SDK adds `answerAutomationStep` and
`useAnswerAutomationStep`, and the CLI adds
`station automation answer-step <run-id> <choice-id>`. A rule without
`steps` is unchanged.
