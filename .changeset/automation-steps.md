---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
'@kontourai/station-cli': minor
---

An automation rule can run in steps and wait for a person between them
(the `automation-steps` Feature Preview, off by default). A rule in steps
needs an Agent that runs on Station's own engine with a model from an Ollama
or Amazon Bedrock provider. Its run answers in text and cannot use tools: it
can draft, summarise and ask, and cannot change files or run commands. The
Agent's instructions and model reach the model; its tools, skills, memory
and workspace access do not. A rule whose Agent does not qualify is refused
when it is written (400 `automation_step_engine_unsupported`) and when a run
starts (`step_engine_unsupported`). A run stays on the provider it started
on (`AutomationActionIntent.stepEngine`, `AutomationStepEngine`): a provider
edited, turned off or removed while it waits ends the run. A stepped rule
states no `approvalMode` (400 `automation_step_approval_mode_stated`).

A `dispatch-task` action gains optional `steps` (`AutomationStep`,
`AutomationStepChoice`); `AutomationActionIntent.state` adds `waiting`, with
`stepIndex`, `wait` (`AutomationStepWait`, whose opaque `id` names the
question in every answer), `stepAnswers`, a write-once `firstTurnId` and
`slotReleasedAt` (set when a stepped run with an unknown outcome stops
holding an execution slot); a Task read's `automation` gains `steps`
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

A proposed rule's description keeps Station's sentences about steps apart
(`AutomationProposalDescription.opensSteps` and `authoritySteps`), so a
surface shows them only while the preview is on; with it off the server
leaves them out.

The automation tick now picks up the oldest pending run of every rule before
any rule's second, with the preview on or off. Before, pending runs were
read oldest first across all rules, so one rule's backlog could delay
another rule's run.

An automation action's turn limit (`budget.maxTurns`) is now enforced
whether or not its turns report token usage. Before, an engine that reported
no token totals had no turn limit at all, with or without steps.
