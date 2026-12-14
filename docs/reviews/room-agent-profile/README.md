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
