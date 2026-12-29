# Does a long `TAURI_CONFIG` break the check of an `.msi`?

Test only, on a throwaway branch. It never merges, installs nothing, uses no keys and uploads nothing.

**Known:** a Station `.msi` built like the release fails in `light`: "The Windows Installer Service could not be accessed", with a crash record just
before it. A neutral package of the same size was clean, also with Tauri's emptied environment and a service that slept.

**Suspect, not proven:** the Tauri CLI (2.13.1) writes the merged `--config` files into `TAURI_CONFIG`, and `tauri-bundler` 2.11.1 keeps names that
begin with `TAURI` for `light`. On Windows, Station's staged file has one entry per package. From a runtime built on a Mac that is about 49,000
characters; the real length on Windows is unknown. The neutral test before had no such variable.

**Runs of `light`** with the pinned WiX 3.14.1, same objects, paths and options per package:

1. the big neutral package (17,112 files, about 486 MiB) with the longest text a program here can give itself, while the service still sleeps, then without;
2. the small one with 1,000 to 49,162 characters, each length twice, rising and then falling, with a run without the variable before and after each;
3. the small one with 32 variables of 1,000 characters each. That is 32,000 characters of values only; names and separators come on top.

`canBeSet` says which lengths this job's PowerShell could set for itself and read back. That is an observation about PowerShell, not about how
Tauri's Rust code sets the variable. The other lengths are still passed directly.

**What arrives:** before the comparison, a 32-bit .NET Framework program (as `light` is) gets each of these environments and lists the names in `TAURI*`
with the length of each. Anything else than asked makes the result incomplete, and so does a program that cannot be started; then no length is named as a
limit. As a control, 2 times 16,000 characters must not pass for 32 times 1,000 or once 32,000. This shows what a program started this way can find. It
does not prove what `light` reads.

**Controls:** a package that breaks ICE38 and ICE64 has to be refused for exactly these, by `light` and `smoke`, and by `light` also at the greatest
length that was clean. `smoke` checks the small package without the variable and with the longest one.

**Result:** 0 = everything clean, 1 = something is missing or a control did not behave, 2 = everything ran, with findings. Findings are printed in
every case. Of the variable only its length is printed; of crashes only program, module, code and time.

**What this does not show:** that Station's build fails for this reason, unless its real length and a real package are checked too. A clean result does
not clear Station's package. A release still needs the full check, unpacking, identity and archive on the real package.
