# Phone reader fragment evidence

An isolated Station at 390 × 844 ran two chats through a local scripted model.
Both builds used the same saved chats. The screenshots show cropped app
content from the original three-Back sequence. Each column names the commit
used for its images.

| Action | Baseline `472fe9e2f` | Fix `a8348354e` |
| --- | --- | --- |
| Open Chat A from Chats | [A shows its source message and the link to B](main-a.png) | [A shows its source message and the link to B](fix-a.png) |
| Follow **Read Chat B** in the transcript | [B shows its destination message and reply](main-linked.png) | [B shows its destination message and reply](fix-linked.png) |
| Navigate to the same address with `#anything` | [A replaces B while the address still names B](main-fragment.png) | [B stays in the reader](fix-fragment.png) |
| Back once | [The fragment clears and A remains visible](main-back-1.png) | [The fragment clears and B stays visible](fix-back-1.png) |
| Back twice | [A remains visible](main-back-2.png) | [A returns with its transcript link](fix-back-2.png) |
| Back three times | [Chats lists both finished chats](main-back-3.png) | [Chats lists both finished chats](fix-back-3.png) |

A second run on the fix opened A from the Agents page. B stayed visible with
the fragment and after the first Back. The next Back returned to A on Agents,
and the third returned to Chats.

The later re-check used the same saved chats at 390 × 844. The dock control
showed Chats after opening A, following the link to B, and adding `#anything`.
On `faa06b324`, both subsequent Back presses left Chats on screen. With the
follow-up fix, the first Back opened B without the fragment and the second
opened A. Forward from B showed Chats again, and Back returned to B.
