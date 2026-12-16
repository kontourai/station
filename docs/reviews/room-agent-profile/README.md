# Room Agent profile review

Retention: until 2027-06-13

The before captures use the room conversation from `8116c7e53f`. The after
captures show the profile opened from the same answer, with a matching
Project Agent that the fixture catalog marks unavailable. Both use the app
stylesheet and Chromium at 390 and 1440 pixels in light and dark themes.

| View | Before | After |
| --- | --- | --- |
| Phone, light | [Room](before-390-light.png) | [Profile](after-390-light.png) |
| Phone, dark | [Room](before-390-dark.png) | [Profile](after-390-dark.png) |
| Desktop, light | [Room](before-1440-light.png) | [Profile](after-1440-light.png) |
| Desktop, dark | [Room](before-1440-dark.png) | [Profile](after-1440-dark.png) |

The [browser test](../../../src-ui/src/__tests__/room-agent-profile.browser.test.tsx)
renders the production room list and profile with a fixture catalog.
It checks the 44px target, touch, keyboard focus, Escape, retry and refused
reads. The [channel](../../../src-ui/src/views/project-page/ProjectRoomLive.test.tsx)
and [Task](../../../src-ui/src/__tests__/ProjectTaskRoomConversation.test.tsx)
tests cover how the rooms choose the Agent. These checks use simulated
records and leave physical devices, providers and multi-account use unverified.

## Personal Project chats and team invitations

The Task comparison uses the composer from `80b247fa40` and the invitation
opened from the updated composer. The personal chat compares the same
answer with Task collaboration off and on. Its desktop glyph becomes a
button. The phone adds the button beside Copy. These Chromium fixtures use
the app styles, simulated records and a refused Project administration read.

| View | Task before | Saved team | Profile | Review | Chat off | Chat on |
| --- | --- | --- | --- | --- | --- | --- |
| Phone, light | [Composer](task-before-390-light.png) | [Team](team-390-light.png) | [Profile](team-profile-390-light.png) | [Audience](review-390-light.png) | [Original](chat-base-390-light.png) | [Avatar](chat-390-light.png) |
| Phone, dark | [Composer](task-before-390-dark.png) | [Team](team-390-dark.png) | [Profile](team-profile-390-dark.png) | [Audience](review-390-dark.png) | [Original](chat-base-390-dark.png) | [Avatar](chat-390-dark.png) |
| Desktop, light | [Composer](task-before-1440-light.png) | [Team](team-1440-light.png) | [Profile](team-profile-1440-light.png) | [Audience](review-1440-light.png) | [Original](chat-base-1440-light.png) | [Avatar](chat-1440-light.png) |
| Desktop, dark | [Composer](task-before-1440-dark.png) | [Team](team-1440-dark.png) | [Profile](team-profile-1440-dark.png) | [Audience](review-1440-dark.png) | [Original](chat-base-1440-dark.png) | [Avatar](chat-1440-dark.png) |

The [invitation test](../../../src-ui/src/__tests__/task-team-invitation.browser.test.tsx)
uses the SDK against controlled responses. It checks reuse across Tasks,
availability changes, lost access and the exact human message. It does
not exercise paid work or grant access to Agents.
