---
'@kontourai/station-contracts': minor
---

An iPhone gets alerts also while Live Activities are off, or below iOS 18. Switching
"Agent activity on this phone" on asks for permission and registers for both the
lock-screen card and alerts. `NativePushIosRegistrationRequest.token` is optional when
`alertToken` is given.
