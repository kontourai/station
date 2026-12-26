---
'@kontourai/station-cli': patch
---

`station service install` works in an ordinary Windows terminal. Station now
starts when you sign in, not when anybody does, so Windows no longer asks for
an administrator. The service also works in the home of somebody with an
accent in their name; Station did not recognize it as its own there.
