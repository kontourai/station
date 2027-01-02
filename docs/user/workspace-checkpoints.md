# Restore workspace files from a chat checkpoint

When workspace checkpoints are enabled, Station can restore repository files
from snapshots associated with an earlier chat turn. The restore does
not change the conversation and cannot undo commands, network requests, or
other external effects caused by the turn.

Checkpoints cover tracked files and untracked files that Git does not ignore.
They are not a backup of ignored configuration, build output, or data outside
the repository. A turn without a captured checkpoint has nothing to restore;
checkpoints can also become unavailable after retention or Git object cleanup.

Both preview and restore require permission to change the chat. If someone
else started all or part of the chat, even the Station owner cannot restore
from it. Station leaves the files alone.

With the **Chat workspace** [Feature Preview](settings.md#feature-previews) on,
open the message or answer’s **⋯** menu and choose **Restore files to here…**.
The row appears only while you can continue the chat and the chat can take
changes; on a chat from another Station, only while that Station is current
and allows restoring. With the preview off, choose **Restore workspace to
here…** in a turn’s changed-files details.
A message uses the checkpoint before its answer. An answer uses the checkpoint
at the end of its turn. Review the affected paths and choose **Restore N files**
(the button counts them).
Cancel closes the preview with the files as they were.
The preview lists at most 200 paths and tells you when more are omitted.

With **Parallel worktree changes** enabled in **Settings → Advanced → Feature previews**,
expand a turn’s changed-file list and choose **Diff** to compare its two checkpoints.
With **Chat workspace** also enabled, choose **Open turn patch** to open
the patch in Changes. Use the line’s comment marker to open its thread.
**Comment and attach** adds feedback to the next message. Remove it in
the composer to send the message without that comment. A comment can show
**Sent** even when the chat has switched Agents since the reviewed turn.

To follow one file with **Chat workspace** on, open **Details → Work** in Chats
or **More → Jump to a turn… → Files**. Expand a path for the requests and
replies in order. Work marks the last observed change as added (A), modified
(M), renamed (R) or deleted (D). Station reads
one checkpoint list per execution session in the loaded turns. A missing
checkpoint leaves a gap. A file can change between checkpoints for reasons
outside the chat.

With **Parallel worktree changes** also on, choose **View patch** for the
whole turn. **Mark reviewed** remembers this patch revision on this device
for this person, Station and chat. A different revision shows **Changed since
review**. **Undo review** clears the mark. Neither action approves work,
changes a file or sends a message. Turning off **Chat workspace** hides these
views and leaves saved marks in place.

**Undo turn changes…** previews restoring the turn’s baseline. Station offers
that preview when the files still match the turn’s settled checkpoint. It
checks again when you confirm and keeps the replaced tree under a recovery
reference recorded in the restore audit.

Station refuses the restore if another turn is starting or active in the same
Git working tree, if its files changed after the preview, if your Station or
session authority changed, or if the short-lived preview expired. Create a new
preview after resolving the refusal. If the folder is busy, this restore
changes no files. Wait for work in the folder to finish, close the dialog and
open a fresh preview. If Station cannot confirm the outcome, inspect the
workspace before trying again.

Chats work without git. While git is missing or fails, Station can't tell which
chats share a repository. It then refuses a restore beside any chat that works in
one, and says so. While git hangs, that goes for a chat in any folder.

Capture is queued from turn-start and turn-terminal events. It does not block
engine execution while taking a snapshot, so the phase name is not a guarantee
of the exact filesystem state immediately before or after the turn. Review the
restore preview rather than assuming it undoes precisely that turn's edits.
The capture-timing contract is tracked in
[#2737](https://github.com/kontourai/station/issues/2737).

## Share a patch with a paired Station

With **Paired Station chats** and **Parallel worktree changes** enabled, choose
a paired destination for the chat and select **Review last turn’s patch**.
Check the diff for sensitive content, then select **Include patch as context**
to send it with the chat. Leave it unchecked to send just the conversation.
Both snapshots must be available. Station can refuse large or sensitive diffs.

The next turn can read the patch. The other Station’s files stay unchanged.

## Review and restore from the CLI

Request a preview from a running Station. Select the named Station you want to
restore on. The same target and credential must be used for confirmation.

```bash
station checkpoints restore --thread="$thread_id" --turn="$turn_id" --station=work
```

The preview lists affected paths, shows both tree hashes, and states when it
expires. Use `--phase=baseline` to preview the turn-start checkpoint. The
default is `settle`. After reviewing the paths, use the preview ID and current
tree hash shown in the output.

```bash
station checkpoints restore --thread="$thread_id" --turn="$turn_id" --station=work \
  --confirm --preview-id="$preview_id" --expected-current-tree-sha="$current_tree_sha"
```

Station checks the reviewed preview and workspace state again. If it refuses
the restore, resolve the reason and request a fresh preview. If the outcome is
uncertain, inspect the workspace before attempting another restore.

See the [CLI reference](../reference/cli.md#checkpoints) and
[restore owner](../../src-server/services/checkpoints/checkpoint-restore.ts).
