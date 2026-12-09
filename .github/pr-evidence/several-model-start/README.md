# Start on several models

| Viewport | Light | Dark |
| --- | --- | --- |
| 1440 × 900 | [Composer](desktop-light.png) | [Composer](desktop-dark.png) |
| 390 × 844 | [Composer](phone-light.png) | [Composer](phone-dark.png) |

The screenshots show the live composer after adding a second scripted model.
They crop to the message field and its controls.

The [desktop baseline](desktop-before.png) shows the same composer with the
preview off.

One Start produced two accepted chat requests. Both responses reported worktree
mode. Git listed two new worktree folders on distinct branches. The first chat
stayed selected. Station reported that two chats started. The shared Project
and the worktree Project with the preview off both hid Add model.

## Start outcomes

| Viewport | Evidence |
| --- | --- |
| 1440 × 900 | [Stop with a late worktree receipt](desktop-stop-settled.png) |
| 390 × 844 | [Middle chat refused](phone-refused-middle.png) |
| 390 × 844 | [Preferences loading](phone-preferences.png) |
| 390 × 844 | [Model cannot use the permissions](phone-permissions.png) |

The added scripted chat returned its worktree receipt in 3.836 seconds. Its
reply was held in the browser until after Stop. Station sent no third request.

On the phone viewport, the sample repository temporarily had no commit at
HEAD. Station refused the middle request. HEAD was restored before the browser
released that reply, and Station accepted the last chat in its own worktree.

The loading preferences and unsupported engine cases used controlled browser
state in the isolated instance. Neither case sent a chat request.
