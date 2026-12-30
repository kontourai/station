---
'@kontourai/station-shared': patch
---

A tool that is running keeps its connection to the tool server when you save a
setting that no longer uses that server, or when Station connects it again. A
server that has been busy for more than ten minutes is asked whether it still
answers; if it doesn't, new calls get a new connection.
