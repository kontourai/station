---
'@kontourai/station-cli': minor
---

One data folder, one running Station. A second start says that Station is
already running with this data, how to open it and how to start another one with
its own folder; that one takes free ports by itself. A second container waits
and goes on when the first one ends. A lock file that was left behind no longer
stops Station. `--allow-shared-home` and the supervisor's `--break-lock` are
gone.
