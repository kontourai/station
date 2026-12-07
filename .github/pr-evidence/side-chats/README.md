# Side chats captures (#5865)

Retention: source-pinned visual evidence for this pull request; retain with its
review history. Captured in headless Chromium from an isolated Station instance
in watch mode, with the `side-chats` Feature Preview on. Every engine was off;
the chat turn behind each capture ran on the free scripted model
(`scripts/dev-scripted-model.mjs`). Desktop captures are cropped to the chat
dock (or to the pane, row or dialog shown); phone captures are the 390 px
viewport. They show UI state only, not native shell rendering.

A side chat is an ordinary fork with a marker, opened from the chat's menu row
**Open a side chat**, in the same Project as its chat. It is saved under an
ordinary fork's title (**Fork of …**). Each set is at 1440 px and 390 px, light
and dark, unless noted.

- `composer-menu-row-*`: **Open a side chat** in the composer's **+** menu, with
  its cost as the row's hint.
- `side-chat-*`: the side chat that the row opened, with an empty composer. At
  1440 px its header links back to the chat it was asked from; at 390 px the way
  back is the row of the **⋯** sheet below.
- `side-chat-back-row-390-*`: **Back to parent chat**, a row of the phone's
  Actions sheet.
- `side-chat-menu-*`: the **+** menu inside a side chat. It has no side chat row:
  one is not asked of another.
- `cold-reopen-*` and `cold-parent-*`: a side chat opened from its Home row while
  the chat inventory could not be fetched (every list request aborted): the way
  back to the chat it was asked from is still there, the menu offers no side chat
  on it, and the way back opens that chat. At 1440 px the dock's list shows its
  "Couldn't refresh the chats" state; at 390 px the capture is the Actions sheet.
- `home-sent-side-chat-1440-*`: a side chat something was sent in is an ordinary
  row in Home's **Continue** list, not grouped under its chat.
- `picker-sent-side-chat-1440-*`: the same chat in the **Open chat** picker, an
  ordinary row that can be selected.
- `history-side-chats-*`: History lists the chat with its side chats under **Side
  chats**, with the **×** every History row has (on a phone its tap target is
  44 px and does not overlap the next entry); a side chat has no row of its own.
- `history-sent-side-chat-*`: a side chat that something was sent in has run, and
  no chat that has run can be deleted (the route answers 409), so its nested
  entry has no **×**, as the row of a fork that has run has none. Deleting such a
  chat is not part of this change.
