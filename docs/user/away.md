# Finish while I’m away

Use this when the lead chat is already working on one Task and you want
your coordinator to check back as work progresses. Keep the computer
running. Each follow-up can spend model credits.

## Before leaving

1. On a personal Station, turn on **Coordinator chat** and **Project
   supervision** in **Settings → Advanced → Feature previews**. [Choose
   your coordinator](houston.md#set-up-houston) in a separate chat. Use
   a chat whose agent can read Station Tasks.
2. Open a Task you are working on. In **Plan**, save the goal and a
   **Done when** or **Checklist** list. Answer any open Task questions.
3. In **Details → Project supervision → Finish while I’m away**, review
   the goal, requirements, lead chat, coordinator and standing decisions.
   If supervision is already on, stop it before starting a new handoff.
4. Choose **Follow up for** and **Maximum follow-ups**, then **Start
   handoff**. The default is three follow-ups over four hours. You can
   choose 1, 4, 8 or 24 hours and between 1 and 12 follow-ups.

Station needs an active Task in progress, in review or in verification,
a lead chat with an available workspace, and an owner who can use both
chats. This action is unavailable for Automation Tasks. The plan must fit
in 16,000 characters. A plan read failure or an open question holds the
handoff. Choose **Refresh plan** after resolving it.

## What happens while you’re away

[Task supervision](../guides/agent-efficiency.md#retain-supervision-and-question-delivery)
checks for actionable progress. For example, when the lead finishes a
turn, Station can ask the coordinator to review the current work. The
coordinator uses its existing permissions. Starting the handoff leaves
Autopilot, approval rules and provider recovery settings unchanged.

Station checks the saved plan, Task, workspace and coordinator before
sending a follow-up. After a plan change or coordinator replacement, stop
follow-ups and review a new handoff. A pending approval or provider limit
can leave work waiting. A missing delivery confirmation calls for checking
the original chat before starting anything else.

## When you return

Open **Details → While you were away** and choose **Refresh report**. Expand
**Handed off** to see the original goal and requirements. The report also
shows follow-ups queued, the latest observation, outstanding questions
and current standing decisions. The Task summary can be written by an
agent or a person. A queued message can still be waiting for delivery.

Open the Task’s work chats to see what ran. With **Task review** enabled,
inspect **Verification evidence** in Details and open **Review** for the
results. For a fresh check, [ask a reviewer to try the requirements](task-acceptance.md).
Recheck missing or stale evidence against the current work. The
handoff itself never verifies requirements or closes the Task.

**Stop follow-ups** prevents new coordinator messages from this handoff.
The deadline and follow-up limits also apply only to those messages.
They place no cap on spending. Stop any running work in its own chat.
The last handoff stays visible after a reload and after Stop until you
replace it. Turning either required preview off hides the controls and
blocks delivery while it is off. Stop before disabling the previews if
you want the handoff to remain stopped when you re-enable them.
