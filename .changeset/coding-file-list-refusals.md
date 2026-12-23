---
'@kontourai/station-sdk': minor
---

`useCodingFilesQuery` and `fetchCodingFiles` keep the HTTP status and Station
code when a file list is refused, including `403 outside-project`. A reply
without a valid list is now an error; it used to read as an empty folder. File
list, file content and diff reads are cached separately for each Project and
explicit API base, and `useCodingFilesQuery` accepts `retry`.
