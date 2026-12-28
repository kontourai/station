---
"@kontourai/station-cli": patch
---

The open desktop app no longer takes the lock of the saved Stations every five seconds just to read the list. On Windows that started a new PowerShell process each time, on other computers it wrote a file each time.
