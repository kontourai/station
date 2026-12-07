# Side chats captures (#5865)

Retention: source-pinned visual evidence for this pull request; retain with its
review history. Captured in headless Chromium from an isolated Station instance
in watch mode, with the `side-chats` Feature Preview on. Every engine was off;
the chat turn behind each capture ran on the free scripted model
(`scripts/dev-scripted-model.mjs`). Desktop captures are cropped to the chat
dock (or to the pane or dialog shown); phone captures are the 390 px viewport.
They show UI state only, not native shell rendering.

A side chat is an ordinary fork with a marker, opened from the composer menu's
**Open a side chat** row. It is saved under an ordinary fork's title (**Fork of
…**). Each set is at 1440 px and 390 px, light and dark.

- `composer-menu-row-*`: **Open a side chat** in the composer's **+** menu, with
  its cost as the row's hint.
- `side-chat-*`: the side chat that the row opened, with an empty composer. At
  1440 px its header links back to the chat it was asked from and the dock's list
  shows it under that chat ("1 side chat"); at 390 px the way back is the row of
  the **⋯** sheet below.
- `side-chat-back-row-390-*`: **Back to parent chat**, a row of the phone's
  Actions sheet.
- `side-chat-menu-*`: the **+** menu inside a side chat. It has no side chat row:
  one is not asked of another.
- `history-side-chats-*`: History lists the chat with its side chat under **Side
  chats**, with the **×** every History row has (on a phone its tap target is
  44 px); the side chat has no row of its own.
- `history-clear-all-*`: **Clear all** counts the unsent side chat folded under
  its chat ("Delete all 1 editable conversations"), as it would with the preview
  off.
- `history-sent-side-chat-390-*`: a side chat that something was sent in has run,
  and no chat that has run can be deleted (the route answers 409), so its nested
  entry has no **×**, as the row of a fork that has run has none. Deleting such a
  chat is not part of this change.
