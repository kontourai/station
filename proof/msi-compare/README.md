# Why the check of a large `.msi` fails

Test only, on a throwaway branch. It never merges, installs nothing, uses no keys and uploads nothing.

A Station `.msi` built like the release fails in Tauri's `light` step: from the first rule on, "The Windows Installer Service could not be
accessed". A package with one file passed right after, in the job's full environment. That left two differences: the size and the environment.
This job separates them with neutral packages.

**Pinned:** `@tauri-apps/cli` 2.13.1 (the lockfile) contains `tauri-bundler` 2.11.1; WiX 3.14.1 with the hash Tauri expects. Before `candle` and
`light`, that bundler empties the environment except `SYSTEMROOT`, `TMP`, `TEMP` and names that begin with `TAURI` (none here, and the job checks that).

| Runs of `light` | big: 17,112 files, about 486 MiB | small: 1 file |
| --- | --- | --- |
| emptied environment | 1st and 8th | 3rd and 6th |
| the job's environment | 2nd and 7th | 4th and 5th |

The numbers count the comparison only; in the output `candle` comes first, so they start at 4. `candle` runs once per package. Contents, objects, paths and options are the same for each `light` of a size. The service's state is read
about every two seconds and before and after each run; nothing here starts, stops or changes it directly. Only the first run can meet a
service that has slept since the machine started, so a slept service and being first cannot be told apart.

Then the other way: `light -sval` makes the package without a check, and a fresh `smoke` process runs Smoke's
default validation on that finished file. That is not the same check as in `light`: both use `darice.cub`, but `light` leaves out ICE08, 33, 47
and 66 by default and `smoke` only ICE33 and 66. The hash of the
package is taken before and after each `smoke`, that of the objects before and after each `light`, and that of every packed file at the start and the end.

**Control:** a machine-wide package with a file in a person's own folder. `light` and `smoke` must both refuse it for ICE38 and ICE64, in both environments.

**Result:** 0 = everything ran and was clean ("not reproduced"), 1 = something is missing or a control did not behave, 2 = everything ran and
there are findings. A missing or empty package counts as
missing (1), a failed check as a finding (2). If the environment keeps even the control from being checked, the result is 1 and the pattern of
the eight runs is evidence only. Findings are printed in every case, also beside a 1. Printed are numbers, names of rules, times, memory and, of
crashes, only program, module and code from a fixed list.

**What this does not show:** the packages are neutral, not Station's (no shortcuts, icon, registry values or WebView part; WiX lies in the job's
own folder instead of Tauri's; the names beginning with `TAURI` are missing). A clean separate check proves neither the cause nor that a Station
package is right. A release still needs the full check, unpacking, identity and archive on the real package.
