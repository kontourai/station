# Skills

Open **Customize › Skills** to find reusable instructions for agents. **Your skills** includes skills you wrote or imported, skills added from Browse, and skills supplied by apps. Use **Has a command** to find skills with a slash command.

## Choose what an agent can look up

Open **Customize › Agents**, choose an agent and open **Skills**. A new agent
starts with no Station skills. Choose **Add skill** to pick individual skills.
On Station’s engine, **Inherit current skills** copies the current list.
Review the sources before saving. Later installs stay off. Remove the last
skill or choose **Use no skills** to clear the list.

If a source is unavailable, the agent cannot use that assignment. Restore
the original package, or remove the entry and add the replacement after
reviewing it. Editing a local skill in place keeps it attached.

An engine can supply its own skills. Older Claude agents may inherit defaults
from the connection. Choose **Use no skills** to override those defaults.
A global slash command is a separate choice you make in chat. It does not
add the skill to the agent’s lookup list.

## Write or install a skill

Use **New skill** to write one, import a Markdown file, or browse published skills. **Import from Codex…** appears when Station can read your Codex prompts.

Choose **New skill › Import a .md file** to add one or more Markdown files.
If a file is empty or unreadable, Station names it before sending any files.
Fix it or leave it out, then choose the files again.
Review the file names, then choose **Import**. If the request fails, you can
try again with the same files. Once Station reports a result for each file,
choose **Open** beside an imported skill or **Done** to return to the list.
If some files failed, fix them and use **Choose different files** to select
only those files.

A skill’s detail shows how often it ran, its word count, its command and inputs, and the agents that use it. **Readable** displays the instructions as Markdown. **Source** shows the text as written. Choose **Use** to supply any inputs, pick an agent and start a new chat. Choose **Edit** to change a writable skill. Agents that have the skill use the new version from their next message.

If the same skill is saved in another tab, by an agent or by another person while you edit it, what you typed stays. When you both changed the same field, Station says so. **Compare** shows both versions, and nothing newer is replaced until you choose **Replace with mine**.

**Browse** shows published skills from the sources used in **Apps › Discover**. Select a skill to read its instructions, then choose **Add to my skills**. Add keeps the skill in Your skills. To make it available to an agent, attach it in the agent’s Skills settings. If the skill has a command, you can edit the local copy and turn on **Offer to every agent**.

## Check the source before removing a skill

Station no longer lists every skill that ships with Flow Agents. Your own
skills, Project skills and separate installations stay in place. Flow checks
and Knowledge access work independently.

Open a skill from an app to see its package name, version and listed author
when available. The app supplies the author name. Check the source you
installed before trusting it. **Package** identifies a read-only source
that an operator configured.

Before removing an app, check which agents use its skills and which Tasks
refer to them. Removing the app withdraws all its skills. To stop using one
on a single agent, remove it in the agent’s Skills settings and save.
If a skill is missing after an upgrade, review and install the intended
package, then choose its skill in those settings. Check the instructions
even if the name looks familiar. See the [inventory and local installation
example](https://github.com/kontourai/station/blob/main/docs/design/skill-package-inventory.md).

To remove a local skill, open it in **Your skills** and choose **More skill actions (⋯) › Remove**. Save or discard any edits first. Confirming **Remove** permanently deletes the local skill and its files.

You can also remove a published skill from **Browse**. Select it and confirm **Remove**. Agents that use a removed skill lose it in new chats.

## Draft a Task update

Linking an issue to a Task never requests a post. To prepare a note, save
[Kontour's milestone Skill](https://github.com/kontourai/station/blob/main/examples/task-updates/kontour-milestone.md)
as a Markdown file and import it as described above. For a private shift
change, import the [private handoff](https://github.com/kontourai/station/blob/main/examples/task-updates/private-handoff.md)
instead. It puts the next check first. You can edit either copy or remove it
without changing the Task or its memory.

1. Check the latest Task summary and evidence. In a Task chat you can ask
   the Agent to refresh its context with `get_task_brief`.
2. Choose **Use**. Enter a verified outcome, a check with its revision or date,
   and what remains. Supply only facts safe to share with the selected Agent.
   If evidence is old or missing, enter “unknown” and phrase the outcome as
   a question.
3. Open **Preview instructions**. The last four lines form a draft you can
   review without running a model. The preview substitutes exactly what you
   type. Check for private details and unsupported claims yourself.
4. Choose **Cancel** to stop there. **Start chat** sends the instructions
   and inputs to the chosen Agent in a new chat and may incur model charges.
   It does not carry over the Task chat. Choose an Agent without shell or
   write access for drafting. A Skill cannot restrict an engine's permissions.

Neither example asks the Agent to contact anyone. Any later tracker write
needs separate permission and confirmation of the destination and text.
