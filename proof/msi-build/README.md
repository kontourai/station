# One Station .msi, made like the release makes it

Throwaway branch, never merged. TEST ONLY. It answers one question: does the real Station package pass
WiX's check once Tauri's `TAURI_CONFIG` is short? Before the change in the commit below this one, the same build failed there. Nothing is installed, started, signed with a real key, uploaded or published. The probe itself starts and changes no service; WiX and `msiexec` may start it.

**New against the earlier build:** the length of `TAURI_CONFIG` as the desktop build itself measured it (exactly one raw line, 1 to 16,000, no contents), the longest `File Source` in WiX's description (length and counts, no
paths; one above 259 makes the result fail, even if WiX succeeds), crash records
with program, module and code only (`crashes`), and each file below `node_modules` in the unpacked package against the staged runtime, by its bytes.

**Result:** 0 = everything worked, 2 = the build failed and the facts about it are complete, 1 = anything else. The step runs under bash, because GitHub's
own PowerShell step turns 2 into 1.

Like `desktop-windows` in `release.yml` at c671dd8092: `windows-latest`, pinned pnpm and Node, stable Rust without a cache,
`dependencies:ci`, `build:sdk`, `build:connect`, one build identity made once and staged, unsigned mode, `native-release-config.mjs` with
the Stable identity, `build:desktop` with both configurations in that order, all bundle targets, WiX's check on, `v1Compatible` updater
archive.

Different from the release:

- the version `v0.2.0` is only an input to the configuration; there is no tag
- the updater key is made here and deleted here; the update address is only written into the configuration
- the build identity is made on this machine, not in the release's own first job, and names this branch
- no stage admission, protected environment, attestation or upload; no look at the package's Authenticode state and no signing receipt
- the signing mode has to be unsigned, and its message for the run's summary is kept back, because this is not a release
- the updater archive is compared with the package; that its signature is right is not checked
- the output of the build stays on the machine; only phases, error numbers and values come out
- the service's state is read about every two seconds beside the build; anything shorter can be missed, and a reading with gaps makes the
  run red
- the end of `msiexec /a` is read (the release only waits for it), its paths are quoted, and it has a limit of ten minutes
- after a red package only: a package of one text file, to see whether WiX's check still works on the same machine.
  If it does, the service was not lost for good. That says nothing about size or time.
- WiX's errors reach the output only when `light` has ended, so `firstWixErrorSeen` is not the moment at which they happened
