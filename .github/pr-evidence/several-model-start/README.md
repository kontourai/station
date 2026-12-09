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

## Current scripted verification

| Viewport | Scenario | Result |
| --- | --- | --- |
| 1440 × 900 | Three models | Three requests returned worktree receipts. |
| 1440 × 900 | Stop | The third chat was skipped. The late worktree reply updated the notice. |
| 390 × 844 | Middle refusal | Station returned HTTP 400. The [refused chat kept the written draft](phone-refused-draft.png). |
| 390 × 844 | No answer | The browser simulated a network failure for the middle request. The [notice linked to the unconfirmed chat](phone-unconfirmed.png). |
| 390 × 844 | No commit | Add model was absent and the [first-commit reason](phone-first-commit.png) described Start. |
| 390 × 844 | Explicit permissions | A scripted model that could not use the choice was disabled. No request was sent. |
| 1440 × 900 | Preview off | Add model was absent. One ordinary request returned a worktree receipt. |

The new crops contain only the relevant draft, notice or reason. The sample
Project was restored to its original branch. The preview was turned back on
before the isolated instance was stopped.

## Start and reply controls after the Autopilot update

| Viewport | New chat with the preview on | Reply after Start |
| --- | --- | --- |
| 1440 × 900 | [Add model row and chip](desktop-start-controls.png) | [Autopilot, Model and Run setup](desktop-autopilot-reply.png) |
| 390 × 844 | [Add model row and chips](phone-start-controls.png) | [Two rows keep the controls reachable](phone-autopilot-reply.png) |

The Add model row and chips belong to the new-chat draft. Autopilot appears
in the reply after Start. With the several-model preview off, both viewports
sent one scripted request and kept the reply controls reachable.
