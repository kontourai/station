---
name: search-before-building
description: Find an existing implementation in the current project before proposing new code or a dependency.
---

State the required behavior and one constraint that could rule out reuse.
Search the project's public interfaces, callers and tests for that behavior.
Inspect an actual caller before recommending a match. If you cannot read the
project, say what evidence you need.

Report the closest match with a file and symbol, the constraint it meets or
misses, and one check the maintainer can run. Recommend reuse, a small
extension or a new implementation. Keep this investigation read-only. Ask
before searching external services or installing anything.
