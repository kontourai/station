# Task update drafts

Save [Kontour milestone](kontour-milestone.md) for an outcome-first note
or [Private handoff](private-handoff.md) to lead with the next check.
Each file works on its own.

1. In **Customize › Skills**, choose **New skill › Import a .md file**.
   Select one file and choose **Import**.
2. Open the Skill and choose **Use**. Enter a verified outcome, the
   evidence with its revision or date, and the next check.
3. Choose **Preview instructions** and read the last four lines. Preview
   copies your inputs verbatim. If evidence is stale, change the claim to
   a question. Choose **Cancel** to finish without starting a chat.

To try a different format, edit the local copy or remove it and import the
other file. Both use the same inputs. Neither needs a linked Task, a tracker
login or a model for preview.

**Start chat** sends the prompt to an Agent and can incur model charges.
Use an Agent without shell or write access. Any later tracker write needs
separate permission and confirmation. See [Draft a Task update](../../docs/user/skills.md#draft-a-task-update).

The [route test](../../src-server/routes/agents/__tests__/task-update-skills.test.ts)
checks import, preview substitution, edits, replacement and Task memory
after reopening. It does not evaluate a model's response.
