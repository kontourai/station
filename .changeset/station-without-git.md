---
'@kontourai/station-shared': minor
'@kontourai/station-cli': patch
---

Station runs more smoothly on a computer without git. On a Mac without Apple's
developer tools it no longer makes macOS ask to install them; `station doctor`
says what works without git and no longer fails an installed Station over it;
and a terminal opens in the first shell the computer has, or says that there is
none.
