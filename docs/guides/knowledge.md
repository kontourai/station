# Knowledge: stores and the retrieval index

Station's knowledge system has two layers. They are separate on purpose, and understanding the
split is the key to everything else in this guide — see
[ADR-0009](../adr/0009-treat-knowledge-stores-as-canonical-and-index-as-derived.md) for the full
rationale ("why sqlite-vec") and [docs/design/knowledge-foundation.md](../design/knowledge-foundation.md)
for the implementation contract.

## Agent tools

Add **Station Knowledge** in an agent’s Tools tab to read and capture records.
The Station role includes it by default. This small MCP contains
`list_knowledge_roots`, `list_knowledge_records`, `get_knowledge_record`,
`add_knowledge_record`, and `search_knowledge`. On personal Stations without a search
model, agents can search ordinary notes and eligible past chats by word.
[Scoped recall](#scoped-recall-preview) also supports connected Markdown
folders. Listing and reading records work without embeddings.
The default-off [S3 feature](#experimental-read-only-s3-prefixes) adds
`list_project_s3_sources`, `list_project_s3_objects` and `read_project_s3_object`
when enabled.

Station Control retains index rebuild and migration controls, plus its existing
search tool for compatibility. Capture creates a new raw record and never
replaces a record. A session’s owner must have access to the selected store;
Project writes also require edit access. Personal stores belong to the local
operator. Session-backed conversation stores remain read only.

An internally registered author-private root is readable by its recorded
owner and the owner's approved personal devices. Project membership and
delegation peers do not grant access. This classification is available in
personal mode; hosted reads fail closed. Existing root policies are unchanged.
Private-root mutations through these routes require the operator credential or
home-possession authority, and refuse agent calls;
Project Task learning and automatic Project tool discovery exclude these roots.
In personal mode, an authorized agent acts for the owner recorded in its durable
Session and may read that owner’s private roots. A pending start alone grants no
such access.
The operator must also be an authorized reader to rebuild a private root's
index. Private roots cannot be attached to a Project through legacy attachment.
Older Station versions cannot read a registry containing this new policy.

Claude receives an in-process server. Codex and ACP receive separate,
short-lived Knowledge credentials for the local HTTP endpoint; ACP requires
observed HTTP MCP support. Codex receives the selected built-in tools and
their transport together at thread setup. Native agents use a local HTTP connection only
inside an active, authorized turn. Credentials are scoped to the session and
server, and session stop revokes them. HTTP custody does not claim bound
session attribution; capture records its assurance and omits a session ID
unless the connection is bound. Per-tool restrictions retain the engine’s
existing support limits, including ACP’s refusal of individual selections.

The [data tool registrations](../../src-server/tools/station-knowledge-tools.ts)
and [native caller bridge](../../src-server/runtime/mcp/station-knowledge-native-tools.ts)
own these paths.

<a id="scoped-recall-preview"></a>

## Scoped recall

Agent Knowledge tools are limited to the current Project or your personal
stores, and you can search local records without a model. Open
**Customize → Knowledge**. You can start without a model.

- **Start notes** creates a local store when you have no file sources and can manage them. Choose **Add note** to type or import one.
- **Connect a source** opens **Your knowledge** for existing files. [Connect a read-only folder](#search-a-live-folder-or-obsidian-vault) to see edits where you already write.
- **Graph** shows your file sources. Pick one, then choose a title to explore its links. Use **Search** to return to your query.

Start in **Search sources** with a name, a question or a ticket number.
Station selects all searchable file sources when there are two to 100.
Choose a single source to narrow the results. Switch to **Tasks** or
**Chat messages** to carry your query into workspace search. These choices
keep conversations and work items separate from your file results.

**Text** reads current records directly. **Text + model** sends the query
to the configured embedding model and combines current text with indexed
matches. Live folders stay out of the index. If the model is unavailable
or the index is empty, look for the text-only notice. The results reflect
your access. A particular agent can have narrower access.

Scan the highlighted matches. Expand a result for the full excerpt,
**Source IDs** and **Copy citation**. An empty or outdated index can
miss records. Try **Text** on a file store or
run `./station knowledge reindex --root <id>`. After reconnecting a source,
choose **Refresh** and select it again. The file picker excludes conversation
records, author-private roots and older stores without registration IDs.
A changed selection clears the previous results. While you view matches,
Station periodically checks the connected sources without repeating your
search. If another device disconnects or replaces a selected source,
the next check removes those results and their citation controls.

You can also search a file store directly from **Your knowledge** or an
expanded Project knowledge store.

In **Customize → Knowledge** or **Your knowledge**, choose a default personal
file store. Use **Add note** to type a note or
select a Markdown or text file up to 64 KiB. Review and edit the copy before
saving. Station switches to **Text** and looks up the saved record ID
immediately, even if the index has not caught up. The original stays unchanged and later edits do not sync. This
is a searchable reference for agents with access. It does not add a rule
to future conversations.

**Explore the graph.** Dashed lines show which records belong to a source.
Solid lines show links. **Links to** points to a record the selected note references.
**Linked from** points back to a note that references it. Look at the selected record
for its origin and last change. Choose **All records** to return to the list.

Try **Add linked note** on a personal note, then save. The new note points
back to the original. A compiled record can also point to the records used
to create it. **Based on** and **Source for** show that connection.
A read-only Markdown folder can show `[[Launch plan]]` or
`[Plan](./Launch%20plan.md)` when the destination is unambiguous in that
folder. Use **Refresh** after editing files. Station never follows a link
out of the selected source.

The graph checks up to 1,000 records and shows up to 5,000 links.
A partial graph can omit records and links. A saved note stays in its
source even if it falls outside the graph.
It leaves out expired and retired records, private memories, chats and Tasks.
It shows saved references and supported inline links, so two notes about the
same topic can appear without a link.

Scoped recall also narrows the Knowledge tools. Project agents can list, read,
search and capture only in stores attached to their recorded Project ID, subject
to the existing permissions. Start a new chat if the old one only has a slug.
Agents without a Project can use permitted personal roots. The operator's own
source list stays unchanged. This restriction covers the registered store tools
and Project S3 reads. It does not isolate shell tools, external providers,
earlier transcripts or other context delivered to the model.

**Delegated work.** A local child agent receives no personal brief or personal
sources. It can use registered sources in its verified Project. Before sending findings to the parent, Station checks that both
sessions still belong to the same person and Project, that they have access,
and that the same sources are still connected. A disconnected source blocks
the result, even after restart. Reconnecting the same
folder creates a new registration. Start fresh work to use it.

This check covers automatic local delivery and the parent agent’s
`get_task` and `get_task_events` reads. It uses
[registration fingerprints](../../src-server/services/knowledge/delegated-knowledge.ts)
for the sources included in the child’s tool responses. For experimental S3
sources it checks the local connection, without contacting AWS again. It
cannot recall text already delivered or control shell access, remote agents
or other tools.

**Project and Task rooms.** Room agents use the Project recorded for the
session, including in named Project channels. They cannot read your
personal sources through Knowledge, receive a private memory brief or
contribute room messages to private memory.

When a Task is done, choose **Promote…** on a decision or dead end. Edit
the lesson, check the Project and destination, then choose **Promote**.
If a store disconnects or changes, the editor keeps your words and asks
you to choose again. A read-only folder cannot receive lessons. Create a
writable store in the Project first. Agents can find the published text
through direct search.

**Orbit.** Give the agent its own instructions and memory notes.
Each routine keeps a separate checkpoint. When you
[bind a Discord channel](discord-gateway.md#bind-an-orbit-agent), the
home chat and its routines stop using personal Knowledge sources and
private memory. Only the home's recorded Project can supply registered
sources. A personal home has none while bound. Earlier messages and
agent notes can still influence replies. Use a dedicated home chat for
a shared channel.

Without embeddings, the CLI and agent search read current default-file
records, Obsidian Kit records and connected notes folders. Exact IDs and
aliases come first. For partial matches, words that are unusual in the
selected sources count more. Station also considers nearby words, common
English word endings and adjacent characters in unspaced East Asian text.
Include a ticket, version or event name such as `INC-874`, `v3.10.1` or
`invoice.paid` to narrow the results.

Try **What time does the tram leave?** to look for a departure time.
Search **tram** to see related notes even if they omit the time. For some
questions about times, prices, counts, owners and other details, Station checks for
a possible answer in the excerpt. These checks work mainly in English.
For some questions, two excerpts from the same source can connect through
a shared identifier or name. This search match does not create a saved link.
They can miss paraphrases or match a value that belongs to something else.
Check the excerpt before relying on it.

Direct searches exclude retired and expired records.
They examine up to 1,000 records using up to 16 distinct query terms, with
a 1,024-character query limit and no metadata filters. When you search one
default or Obsidian Kit store by record ID, Station reserves a place for
that ID even in a larger library. It reads each candidate file at most once.
Skipped sources and a reached limit mean results are partial. Conversation history and author-private
records have separate access paths. Plain Markdown in an Obsidian vault
does not automatically become a Kit record.

With a search model, eligible unfiltered agent and CLI queries combine
direct Kit matches with indexed matches. The two rankings vote once per
record. Exact text IDs and aliases come first. Direct matches can use
tags, word proximity and links within a source. Try “latest release”
to favor newer updates among equally strong matches. The scan shares
its record budget across sources, so narrow a partial search and try again.

For repeated searches of one source with at least 64 current records,
Station can keep the last source’s text and word positions in memory.
It rereads the authorized records and compares their text and headings
before reusing positions. For large batches, Station builds the index over
successive searches and immediately scans any records it has yet to index.
Larger sources and complex queries can fall back
to scanning the text. This adds no files or separate index to maintain.

A folder-only search stays local. Mixed searches send the query to the
model. Filters and queries longer than 1,024 characters skip direct reads.
If only the index can search a source, text fallback cannot include it.
See the [rollout and evidence plan](../plans/memory-and-sources.md).

### Search a live folder or Obsidian vault

Choose a folder on the Station host. The folder
can coexist with a store for saved notes. Choose a dedicated notes folder.
People with access will see future edits and new files in its subfolders.

| Who should find the notes? | Where to connect |
| --- | --- |
| You and your personal agents | **Settings → Your knowledge → Markdown folders → Connect folder**. Check the folder, then choose **Connect read only**. |
| Project members and agents with access to that Project | **Project Files → Knowledge libraries → Connect an existing library on this Station**. Select **Markdown folder · read only**, check the source, then choose **Share folder**. |

Search for a distinctive phrase in the folder row. Expand a result for its
relative path and citation. A citation follows edits at the same path.
Renaming a file changes its ID. A missing or replaced folder requires a new
connection. **Disconnect** leaves the files in place. Earlier messages can
still contain excerpts.

Station reads UTF-8 `.md`, `.markdown` and `.txt` files up to 64 KiB each.
Each folder read stops at 8 MiB or 1,000 files and uses the directory scan's
entry, depth and local `.gitignore` rules. Hidden entries, links and build
folders are excluded. Partial results can indicate an unreadable file or
a scan limit. Narrow the folder or fix the files and search again.

Station checks the folder identity on each read, including after restart.
It refuses the user home itself and any folder containing or inside Station
data. The folder adapter never writes files or sends file bodies for indexing.
Agents can receive matching text through Knowledge tools. A read-only
connection does not restrict shell access or other tools. Connecting the
same folder separately to a Project shares those notes with that Project.
Each registration has its own audience and disconnect action.
Disconnecting it blocks future folder reads. An open chat may retain its
existing tools and previous results.

### Copy one item from another system

In **Settings → Your knowledge → Connect folder**, expand **Copy from
GitHub, Notion or another source**. Pick a source and copy the example.
Replace the reference and run it on the Station machine. The CLI creates
a new folder in your home directory. If you choose `--out` instead,
use a new folder outside any shared or connected directory.

```sh
station knowledge snapshot github OWNER/REPO/123
```

| Source | Reference | Environment on the CLI machine |
| --- | --- | --- |
| `github` | `OWNER/REPO/123` for the issue title and body | `GITHUB_TOKEN` for private issues |
| `notion` | Page UUID, with or without hyphens | `NOTION_TOKEN` with access to the page |
| `drive` | Google Doc ID for a plain text export | `GOOGLE_DRIVE_TOKEN` OAuth access token |
| `confluence` | `CLOUD_ID/PAGE_ID` for Cloud page text | `CONFLUENCE_TOKEN` OAuth access token |
| `linear` | Issue key or ID | `LINEAR_API_KEY` personal key |
| `qdrant` | `COLLECTION/POINT_ID` for the point’s `payload.text` | `STATION_SNAPSHOT_QDRANT_URL`, optional `QDRANT_API_KEY` |
| `mcp` | One resource URI without credentials, query or fragment | `STATION_SNAPSHOT_MCP_URL`, optional `STATION_SNAPSHOT_MCP_TOKEN` |
| `json` | Path to a UTF-8 file such as `{"title":"Handbook","text":"Doors open at nine."}` | No token |

Use a trusted HTTPS endpoint or local loopback for Qdrant and MCP.
MCP requires Streamable HTTP with JSON responses, protocol 2025-06-18
and one text result for the exact URI. The CLI reads the resource without
calling tools. It refuses redirects, responses above 1 MiB and copies
above 64 KiB including the source label and timestamp. Comments,
attachments, rich embeds and other pages are outside this copy.

Review the text file for sensitive information. Choose the printed folder,
check it and **Connect read only**. The command never registers a source.
The local copy remains after disconnect or loss of upstream access.
To refresh it, make a fresh copy in a new directory, review it and
replace the connection. Delete old files yourself when appropriate.

## Two layers: store vs. index

**Store records are authoritative.** File-backed roots use Station adapters
that implement the Knowledge Kit's published record and file-format contracts.
The default adapter writes Markdown records and indexes; the Obsidian adapter
uses a vault layout. A derived conversation root is different: it reads
Session history rather than owning another set of Markdown records.

Creation assigns a new identity. Station's optional caller-supplied `id` must
also be new: the default and Obsidian adapters refuse an existing ID, including
a retired record, instead of replacing its body, creation provenance, mutation
history, aliases or links. A duplicate create is an invalid input (HTTP 400).
For Obsidian, an index miss alone does not prove that an ID is unused. Creation
checks physical Markdown identities, including archived records, inside the
same file transaction. It refuses unreadable or inconsistent indexed records,
unindexed record-like frontmatter (both `type` and `provenance`), malformed
frontmatter, symlinked or unsupported directory entries, and occupied unindexed
destination paths. These identity checks refuse before publishing the create
and do not repair the path index. The shared transaction owner can still recover
an earlier interrupted write before checking the new request. The current reindex command rebuilds graph/alias indexes
from path-index entries and cannot recover a lost path index.

The physical inspection admits at most 10,000 directory entries, 16 MiB per
Markdown file and 64 MiB of Markdown in total. Exceeding a bound or being unable
to establish identity returns storage-unavailable (HTTP 503), rather than
creating over uncertain data. Ordinary unindexed notes can remain in the vault,
but creation will not overwrite them. These are coordinated transaction checks,
not a lock on edits made outside Station.

After an uncertain create response, read that exact ID and compare the intended
record before deciding what remains to do. Use the adapter's evidence-bearing
update/link operations for an intentional change, not another create request.

**The retrieval index is derived.** The store/index routes use the built-in
`sqlite-vec` provider at `<STATION_HOME>/knowledge-index/index.db`. It stores
vectors, chunk text, metadata, and references to source records. It is a copy
for retrieval, not the authority for record content. Search resolves each hit
through the owning adapter before returning it. It returns the indexed excerpt
only while the current record still contains it. When an edit removes the
excerpt, Station withholds it until the index catches up.

Station also retains the older per-Project document/namespace API through
`KnowledgeService`. That service uses configured embedding and vector
providers. It is not the same interface as the store/index routes described
here; the migration section explains how their data is related.

The [Enterprise Notes example](../../examples/enterprise-layout/README.md#knowledge-namespaces)
uses the older document API. Applying its layout registers `enterprise-notes`, the
same namespace its SDK calls use. An earlier `notes` registration remains a
separate Project namespace with its existing documents. Unscoped document
search considers registered RAG namespaces with indexed content. The same
holds for the Project-wide document list and status counts, so a directory
scan that names no namespace registers the `code` RAG namespace (labelled
Code) before writing the Project's first file into it. A scan with nothing to
write registers nothing.

Registering `code` makes indexed Project files retrievable, as indexing
promises. In a private chat of the Station owner, Station searches the
Project's RAG namespaces for the user's message and adds the best-matching chunks
(at most four, above a minimum score) to the turn's context. Station leaves
out Project rules and document matches in another person's chat or when
others can read the answer. Unscoped and
cross-Project knowledge search include them too. Retrieval needs an embedding
connection; without one, chats and search get nothing from them. A later scan
adds files new to the namespace and reads again a file that changed since a
scan indexed it. The stored hash of the file's raw bytes is compared with the
file's, so an edit to its front matter alone counts as a change and an
unchanged file costs a read and no embedding; when only the front matter
changed, the vectors already stored are kept. A rescan refreshes only documents
a scan wrote: a document uploaded at the same path is never overwritten, and
the scan counts it as already there. The result counts files added, refreshed,
unchanged and skipped, and what the walk left out, in exact numbers. A file
removed from the folder stays in the namespace until it is removed there.

On the Project’s **Files** tab, **Knowledge → Previously indexed files** keeps
documents from earlier directory scans available to open or remove. Changing
the Project folder does not change where those documents came from. To copy
files into the **Library**, choose **Add** and then **Files** or **A folder of
files**. This copies the selected files without starting a Knowledge scan.

Directory scans remain available through the API. Because indexed files can
reach Project chats, check what a scan picks up. The scanner follows the
`.gitignore` files at and below the
scanned folder, in git's order (the last matching rule wins, a deeper file
overrides a shallower one, `!` brings a path back unless a folder above it is
left out). It supports blank lines, `#` comments, `!`, a trailing `/` for
folders only, a leading or inner `/` to anchor, `*`, `?` and `**`, and the
escapes `\#`, `\!` and `\ `. Names match as git matches them in that folder:
without regard to case when the checkout's git config says
`core.ignorecase=true` (or says nothing and the folder's file system treats
`A.md` and `a.md` as one name), and by exact case otherwise. If Station cannot
tell which applies, it counts the folder as one it could not use and leaves it
out. A rule it does not interpret, a character class
(`[abc]`) or any other backslash escape, means Station cannot tell what git
would leave out, so the folder holding that `.gitignore` is left out and
counted. The same holds for a `.gitignore` that cannot be read, is a symbolic
link, is over 256 KB or has over 2,000 rules. The scan does not read a parent
repository's `.gitignore`, `.git/info/exclude` or a global ignore file. It also
skips every file and folder whose name starts with a dot, so `.env`, `.npmrc`
and `.secrets.yaml` are never read, and the directories `node_modules`, `dist`,
`build`, `.cache`, `__pycache__` and `target`, and picks files by extension,
including configuration types such as `.json`, `.yaml`, `.yml` and `.toml`,
which can hold secrets that no `.gitignore` names. A scan takes at most 200
files, reads at most 20,000 directory entries (each folder's entries are read
as a stream and charged as they come, so one huge folder costs no more than
that) and goes at most eight directories deep, visiting entries in name order;
when it stops at a limit the result says so, and when folders were too deep it
says that too. Files after a limit are not indexed until the include patterns
choose them. It skips empty files, files over 500,000 characters, and symbolic
links and Windows junctions, which it never follows. A namespace tied to a
named repository starts from that checkout's real path: if its folder path
passes through a link or junction that leads outside the checkout, the scan is
refused ("Station can't scan that folder") and nothing is listed or stored. It holds on to the folder
you chose while it reads: each file is opened once and checked against what
the walk saw, and its real location must still lie inside the chosen folder, so
a path swapped for a link after the walk is not read; a file that grows past
the size bound while it is read is cut off and skipped. To narrow a scan, pass
`includePatterns` or `excludePatterns` to the scan API or
`useKnowledgeScanMutation`.

For a concrete example, [browse Station's repository graph](repository-knowledge-graph.md)
or see [the captured Knowledge Library](../learn/walkthroughs.md#explore-repository-knowledge).
That journey uses canonical records and links without an embedding service.

[KnowledgeStoreProvider](../../src-server/knowledge-store/knowledge-store-provider.ts)
owns registered roots and adapters. [Runtime route composition](../../src-server/runtime/routes/runtime-routes.ts)
selects `sqlite-vec` for the store index, while
[KnowledgeService](../../src-server/services/knowledge/knowledge-service.ts)
resolves the older API's providers through injected functions.

```mermaid
flowchart LR
  Roots["Eligible file stores"] -->|"manual rebuild"| Build["Embed and replace a root partition"]
  Chats["Past chats on a personal Station"] -->|"check permission and changed text"| Auto["Embed changed pieces automatically"]
  Auto --> Index
  Chats --> Resolve
  Build --> Index["Derived sqlite-vec index"]
  Search["Search request and query embedding"] --> Index
  Index -->|"current-generation record IDs and excerpts"| Resolve["Check access and re-read source records"]
  Roots --> Resolve
  Resolve --> Result["Current title/category; excerpt still in the record"]
  Legacy["Older document / namespace API"] --> Service["KnowledgeService"]
  Namespaces["Registered Project RAG namespaces"] -->|unscoped document search| Service
  Service --> Providers["Configured embedding and vector providers"]
  OldFiles["Older document and vector files"] -->|"explicit migration"| Roots
```

The diagram shows indexed search. Each read still requires access. For
[past chats](#rootconversations-past-conversations-as-a-knowledge-root),
an outside search model also requires the Station owner’s permission.

<a id="private-memory-preview"></a>

## Private memory

**Private memory** is a Station setting in **Settings → Your knowledge**, off
by default (`privateMemory`; it replaced the Private memory Feature Preview on
2026-12-24, and a Station whose preview was on keeps it on). It covers both
collecting memories and the brief new chats start with. Rejecting a memory
keeps its text. You can [delete it](#delete-a-memory) in **Your saved memories**.
With the setting on, the host operator can create their private memory root through
`POST /api/knowledge/memory/root`. Turning it off hides the root and refuses
memory operations, answering `setting_disabled`; saved records and proposals
remain on disk. Only the Station operator in person can change it.
Project membership and delegation do not grant access to this root.

On Windows, Corpus can recover interrupted private memory writes when Station
restarts while Windows keeps running. Corpus flushes files, but Node.js cannot
flush directories on Windows. Recovery after a power loss or an operating
system crash is not guaranteed.

`POST /api/knowledge/memory/proposals` stages a candidate with an opaque
`requestKey`, and `GET /api/knowledge/memory/proposals` is the explicit proposal
query. Reusing a key for different input is refused. Pending proposals are not
records and are not indexed or returned by ordinary Knowledge search. Ordinary
record mutation routes cannot write directly into this root. Optional
`provenance.source_refs` identify transcript sources for attribution; they
neither grant transcript access nor serve as review evidence. Station checks
the Corpus adapter binding when opening a root and before cached reads, but does
not pin that identity across a Station restart. Replacing the store directory can
therefore cause a reopened registration to adopt a different store. Durable host
binding is tracked in [corpus#61](https://github.com/kontourai/corpus/issues/61).
For candidates submitted through this route, the operator is the proposer
and can reject the proposal but cannot approve it. Corpus keeps the content
of rejected proposals. They no longer appear in **Your saved memories**.

### Choose what a chat remembers

On a personal Station with **Private memory** on, choose **More start
options → Private memory** before you start a chat. The composer shows your
selection. Remove it to return to Normal. In an existing chat, choose
**More → Private memory**. Choose **Manage memories** to review or correct
what you’ve saved. Save any change to the chat mode first. Your choice
follows the conversation when you change engines or restart Station.

| Choice | Use confirmed private memories | Allow new private memories from this chat |
| --- | --- | --- |
| Normal | Yes | Yes |
| Don’t remember this chat | Yes | No |
| Temporary | No | No |

All three keep chat history. The choice applies to future private memory
requests. It cannot withdraw context already sent to an engine. Project
instructions, Task state, ordinary sources, shell access and the engine's own
history are separate. You can still write a memory yourself in Settings.

If Station cannot confirm delivery of the first message, it checks the
original send. After confirmed non-delivery, **Retry** keeps the same
choice and message key. A host that cannot use the choice cannot start the
chat with it.

### Review, recall and brief

In **Settings → Your knowledge → Your saved memories**, choose **Add
memory**, enter a topic and a statement, and choose **Send for review**.
Open **Review** and choose **Remember** or **Don’t save**. Station uses
your words as evidence and creates your private store on the first draft.
**Don’t save** and **Keep current** leave the proposed text in **Decided**.
Station excludes it from recall. To remove the text, open **Decided** and
choose [**Delete**](#delete-a-memory) on the proposal.

If Station can’t confirm a decision, choose the same action again while
the review is open. Station retries it without recording a second decision.
Changing the action or correction sends a new decision. After reopening
Settings, check **Decided** before trying again.

In a **Normal** direct chat on your personal Station, you can also send
one line such as `Remember that my timezone is UTC.`, `Remember I prefer
short answers.` or `Remember to run tests before committing.` You can
also use `Remember: Writing style = I prefer short answers.` Station
sends the message to the agent as usual. After the agent accepts the turn,
Station can queue your exact words for review. When **Ready for review**
appears, choose **Review** or open **Your saved memories** later. Choose
**Remember** to approve it. An agent reply alone cannot confirm a save.

This works for a fresh message typed by the host operator. It skips Project,
Task, delegated and Orbit work, quoted text, messages with recognized
credentials and duplicate facts. Station does not scan chat history
or schedule background extraction.

Say `Actually, my timezone is CET.` to propose a correction to one current
personal fact. If the topic is missing or ambiguous, use **Correct** in
Settings. Repeating an approved routine in a fresh message can offer
**Draft skill** in **Your saved memories**. Review the name and instructions
before choosing **Download SKILL.md**. The file is a separate copy.
Downloading it neither installs the skill nor shares it with other people.

### Delete a memory

In **Settings → Your knowledge → Your saved memories**, choose **Delete** on a
memory. Station first lists the memories that rest only on this one and go with
it, and those that also rest on something else and stay. Those may repeat what
you delete. If your memories change while the question is open, nothing is
deleted and Station shows you the new list.

If Station can’t confirm the result, choose **Delete** again to retry the
same request. Once Station removes the selected private memory, you can’t
restore it. New chats, search and recall no longer use that record. Station
overwrites its text, search entries and review in its own files. If a file is
in use, Station finishes cleanup later. A marker remains without the text.

Deleting a saved memory leaves your chats in place. Deleting a chat or
clearing its history removes its words from chat search. To remove a memory
you saved separately, delete it in **Your saved memories**.

Station can't take back what has already left the memory:

- Chats that already used the memory keep what they wrote.
- Backups can still hold a copy.
- A connected Neo4j graph can still hold a copy.

On an answer with a recorded context receipt, the lock indicates private
memory and the folder indicates project sources. Expand **Added context**
to see what Station included.
**Manage memories** opens your current settings. **Search sources** opens
Knowledge. The receipt describes the material Station supplied on that
turn. Search shows what you can access now. Neither proves which passage
influenced the answer.

To replace something, search for it and choose **Correct**. Edit the
statement, send it for review, then compare the two versions. **Keep
current** leaves the old version active. **Use new** changes what future
briefings include. Both versions remain searchable with links to each
other. Only the current reviewed version offers **Correct**.

For memories from other sources:

- **You check the doubtful ones.** Station asks you only when a new memory
  disagrees with an older one, replaces something Station remembers, came from a
  conversation Station wasn't sure how to read, or would be shown to more people
  than its source was. Each shows the words it came from, beside the older memory
  it conflicts with. You can remember the new one, keep the old one, correct it,
  or choose "Not sure", which leaves it in the queue.
- **You can search.** Each result shows the sentence it came from, whether
  anyone has reviewed it, and what it replaces, was replaced by or disagrees
  with. Memories nobody flagged show up in search right away, marked "Not
  reviewed". Press **Confirm** on one to add it to new chats.
- **New chats start informed.** Station-engine chats and your first typed turn
  in a new local Claude Code, Codex or ACP session receive the confirmed brief.
  The external session must have a recorded owner that matches your signed-in
  identity. Station labels the brief as background. It leaves out unreviewed,
  rejected, superseded, inferred and hidden claims. The entry budget is 6 KB.
  Before sending the first turn, Station checks your access again and
  compares the brief with the current reviewed entries. If access changed,
  or the entries changed, your message goes ahead
  without the reserved brief. Earlier turns remain in the engine’s history.

Only the owner at the host or on a qualifying paired device can confirm a
memory. An agent’s review is recorded as a note and the memory keeps
waiting for you. A replacement reaches new chats only after you confirm it. The exact list of who
counts is in the [threat model](../security/remote-access-threat-model.md).

How it works, for integrators:

| Need | Route (all under `/api/knowledge/memory`) | Owner of the meaning |
| --- | --- | --- |
| The queue | `GET /queue` | Routing rules: Knowledge Kit `routeMemoryChange` |
| Open an item (starts its review clock) | `POST /queue/:itemId/open` | Station |
| Decide | `POST /queue/:itemId/decision` | Survey `ReviewDecision`, with a host-attested `reviewerKind` |
| Recall | `GET /recall?q=` | Knowledge Kit `presentMemoryClaims` |
| The brief | `GET /brief` | Knowledge Kit `presentMemoryClaims`, plus the Kit's marker |
| Measurement | `GET /measurement` | Knowledge Kit `deriveMemoryRunMetrics` |

Claims arrive as Corpus create proposals whose body is the Knowledge Kit's
distilled-claim envelope (category `memory.claim`). Station reads that claim,
checks it against its own content-addressed id, and compares it with the claims
proposed before it. When two disagree, the earlier one stays searchable and the
later one goes to you. An explicit chat request retains its source Session
and turn so you can distinguish it from a note typed in Settings.

**Project memories.** A memory with a `projectSlug` qualifier or a workspace
file anchor stays in that Project. Station records the Project ID when you
confirm it. Only chats with that recorded ID and current access receive the
memory or its file warnings automatically. A new Project with the same slug
doesn’t inherit it. Older confirmations without an ID remain available in
your private search and brief. Confirm them again to use them in Project chats.

**Workspace file anchors.** When confirming or correcting a memory, the owner
can pass `fileAnchors` with a Project slug and up to four workspace-relative paths
to the decision route. A claim can also provide a `workspace:<relative-path>`
source reference with its `projectSlug` qualifier. Station stores a SHA-256
fingerprint of each local file up to 256 KiB in the Project's configured
working directory. The brief checks the session's local workspace when Station
has a verified binding for the same Project. If a file changes, disappears or
becomes unreadable, the result asks for a workspace check. Automatic anchors
that cannot be fingerprinted still allow confirmation and prompt a workspace
check. After checking the files, submit a new acceptance or correction with
updated anchors.

**Pitfalls at tool use.** In a Station-engine Project session, a confirmed
`pitfall` or `rule` claim with a matching Project ID and `projectSlug` qualifier can pause a
matching tool call once per session. Write an exact shell command in backticks,
or write a tool pattern such as `tool:read_file` in backticks. The agent sees a
short warning to check the workspace before reissuing the call. The warning uses
Station’s own wording and keeps the matched memory text private. Station
evaluates its normal policy first and continues to apply it on every retry.

Known limits:

- **Merges and splits of "the same thing".** The Kit and Survey can review them,
  but nothing yet produces those proposals into a memory root, so none reaches
  the queue ([#4612](https://github.com/kontourai/station/issues/4612)).
- **A restart forgets which chats were briefed.** A conversation is briefed once,
  when its first message reaches the model; a message that is refused or replayed
  does not use that up. After a restart a long-running chat can be briefed once
  more, still marked as background.
- **Other people's sessions.** The brief follows the person a session belongs
  to. A session another person started on this Station gets no brief from your
  memory, and Station does not yet brief them from theirs. Station also
  leaves out your private memory when others can read the answer.
- **Surface accumulation.** Station does not run Surface's projection (it needs
  custody records Station does not hold), so a conflict is found by comparing
  claims in the same subject and property. The Kit reports these as
  `not-evaluated` ([surface#361](https://github.com/kontourai/surface/issues/361)).
- **Who could see a source.** Station treats a memory root's owner as the only
  person who could see the sessions its claims came from, so a claim meant for
  anyone else is queued as widening the audience. A claim distilled from a session
  several people could see is therefore queued too: you decide it, and it still
  shows in search meanwhile. The envelope's own record of its source is ignored,
  because it cannot be checked. Real source custody is the Surface work above.
- **Corrections.** Owner-written replacements must target a current reviewed
  claim. An external producer’s proposed link alone cannot confirm a correction.
- **External engines.** Station attaches the brief to the model input for a new
  local session. The typed message, Station's replay input and repository files
  exclude the brief. Station redacts known credential formats before delivery.
  Engines may retain their own model input in their native
  history. Resuming a native transcript does not deliver a fresh brief. Hosted
  stations and delegated or background external sends receive no brief.
- **Recall is a plain word match** over claims, titles and excerpts, and the
  brief applies a smaller version of the Kit's rules. Flow Agents 9.14 publishes
  the Kit's question-answering recall, brief compiler, envelope decoder and marker
  (`@kontourai/flow-agents/memory-recall`, `/memory-brief`, `/memory-envelope`,
  `/memory-marker`; [flow-agents#1611](https://github.com/kontourai/flow-agents/issues/1611)),
  and Station takes the brief's markers from `/memory-marker`. It still decodes
  envelopes, compiles the brief and matches recall with its own code.

### Compare retrieval on synthetic notes

Run `node --import tsx scripts/knowledge-retrieval-bench.ts` in a development
checkout. The [scorer](../../scripts/knowledge-retrieval-bench.ts) registers
a temporary Markdown folder and checks each citation against the source.
Choose one set per run.

| Option | Notes | Answerable | Unanswerable |
| --- | ---: | ---: | ---: |
| [Default](../../scripts/fixtures/knowledge-retrieval.json) | 30 | 28 | 5 |
| [`--holdout`](../../scripts/fixtures/knowledge-retrieval-holdout.json) | 20 | 20 | 5 |
| [`--field`](../../scripts/fixtures/knowledge-retrieval-field.json) | 30 | 25 | 10 |
| [`--independent`](../../scripts/fixtures/knowledge-retrieval-independent.json) | 48 | 54 | 20 |
| [`--final`](../../scripts/fixtures/knowledge-retrieval-final.json) | 38 | 54 | 18 |
| [`--confirmation`](../../scripts/fixtures/knowledge-retrieval-confirmation.json) | 30 | 60 | 25 |
| [`--challenge`](../../scripts/fixtures/knowledge-retrieval-challenge.json) | 48 | 60 | 36 |
| [`--replication`](../../scripts/fixtures/knowledge-retrieval-replication.json) | 40 | 47 | 27 |
| [`--missing`](../../scripts/fixtures/knowledge-retrieval-missing.json) | 66 | 86 | 71 |

All nine sets are synthetic. Separate authors prepared the last seven.
The first four informed development. The last five were first scored after
freezing successive versions of the ranking code. Once inspected, use them
for regression checks. For a fresh blind comparison, set aside new notes
and questions before changing the ranking.

To compare engines, install the `py3-none-any` wheel from the
[KiroCrew 0.15.0 release](https://github.com/kirodotdev/KiroCrew/releases/tag/v0.15.0)
in an isolated Python 3.13 environment. Use the same option for both commands.

```sh
work=$(mktemp -d)
HOME="$work" python3 -IB scripts/knowledge-retrieval-kiro.py --confirmation > "$work/kiro.json"
node --import tsx scripts/knowledge-retrieval-bench.ts --confirmation "$work/kiro.json"
```

Compare first place, top five, excerpts containing the expected evidence
and unanswerable questions that returned any result. Related notes count
against that last measure even if an agent would decline to answer.
Station checks live files on every query. The [KiroCrew adapter](../../scripts/knowledge-retrieval-kiro.py)
searches a preloaded SQLite database without a model or graph enrichment.
Their timings include different work. Neither test measures generated
answers, access isolation or review effort.

### Compare retrieval on public collections

Extract [Glasgow ADI](https://ir.dcs.gla.ac.uk/resources/test_collections/adi/adi.tar.gz)
and [BEIR SciFact](https://public.ukp.informatik.tu-darmstadt.de/thakur/BEIR/datasets/scifact.zip)
into one directory. Set `data` to that directory, with `ADI.ALL`, `ADI.QRY`,
`ADI.REL` and the `scifact/` directory at its top level. The
[public scorer](../../scripts/knowledge-retrieval-public.ts) verifies file
hashes and uses the published relevance judgments. The export gives the
other engine the same documents and ordered questions without answer keys.

```sh
work=$(mktemp -d)
node --import tsx scripts/knowledge-retrieval-public.ts "$data"
node --import tsx scripts/knowledge-retrieval-public.ts "$data" --preloaded
node --import tsx scripts/knowledge-retrieval-public.ts "$data" --export > "$work/corpus.json"
HOME="$work" python3 -IB scripts/knowledge-retrieval-kiro.py --public "$work/corpus.json" > "$work/results.json"
node --import tsx scripts/knowledge-retrieval-public.ts "$data" "$work/results.json"
```

The default run searches the live folder. `--preloaded` ranks the same
records already in memory, skipping permission checks and file reads for
each query. Use this offline mode to compare lookup costs. `firstQueryMs`
includes any initial word indexing during that search. The first query also
counts toward `p50Ms` and `p95Ms`. KiroCrew builds its SQLite index before
timing begins. Compare on the same machine and repeat runs under similar load.

ADI uses all 82 documents and 35 queries. SciFact uses all 300 test claims
but only 900 of 5,183 papers to fit the live scan. Both engines see all
283 judged relevant papers plus the first 617 other papers by SHA-256 of
document ID. Compare this subset only with runs on the same subset.

`hit5` counts questions with any relevant document in the first five.
`recall5` averages the fraction of relevant documents found per question.
`mrr5` rewards finding the first one early and `ndcg5` rewards ranking
all relevant documents early. These judgments cover whole documents.

### Measuring whether review is worth it

`GET /api/knowledge/memory/measurement` returns `station.memory-measurement/1`:
the figures for the whole memory root, plus one entry in `runs` for each run
that produced claims: claims proposed, claims no rule flagged,
claims routed (and the share), routed claims by rule, decisions by outcome
(confirmed, corrected, rejected, held, annotated, pending), and review time. A
review is timed from opening the item to submitting the decision, only from the
reviewer's own events, and is `null` rather than estimated when it was not
observed. `lineages` has one row per change with whether it was routed, its
rules, its standing outcome, who decided and how long it took.

The [task-eval driver](../../scripts/memory-task-eval.ts) compares the same
sequence of tasks in fresh workspaces with memory on, memory off, and
`AGENTS.md` notes. It reports task passes, corrections avoided relative to
memory off, rounds and model-reported token usage alongside the review service’s
`station.memory-measurement/1` record. Run it with
`node scripts/memory-task-eval.ts <scenario-module>`. The scenario exports task
prompts, acceptance checks, workspace setup, the model turn function and an
owner-authorized memory root. The driver reads the brief and measurement from
that root. The scripted fixture runs offline.

This is what the [evals lane](https://github.com/kontourai/evals/blob/main/docs/measurement.md)
needs for *defect escapes per human-review-minute*: review minutes per lineage
(`reviewSeconds / 60` for its first human review, zero when never routed) and the
routed set.

## Check where the search index is stored

Open **Customize → Knowledge → Advanced**. Station's built-in store needs no
setup. If a saved vector store appears instead, you can edit its **Data
directory**. **Test connection** checks the saved directory, so save an edit
before testing it. Saving clears the earlier result. If a save fails, your edit
stays in the field so you can choose **Save** again.

If the index switches stores while you edit, Station keeps the edit separate.
Choose **Discard edit** and confirm to work with the current store. A connection
test applies only to the store and directory you tested.

## `./station knowledge reindex` — (re)build the index

When past chat indexing is allowed, a personal Station with a search model
checks for new or changed chats, newest first. It pauses on battery and
while the same local server is answering. During other active turns it makes at most one request
a minute. A turn waiting for approval does not slow it down.

When idle it sends up to 32 changed pieces every two seconds, one at a
time for models that take only one piece. Each running Station limits
background indexing with an outside service to two million characters in
a rolling hour. Station retries temporary failures. If the model refuses a single
piece, Station checks whether it accepts the word “Search” before trying
that piece again and setting it aside. **Settings → Your knowledge** shows progress and
whether a graph needs reconnecting for cleanup.

For searches by meaning, Station sends the text of notes, documents and
files you add to Projects, and what people and agents search for, to the
configured search model. In a Project with indexed documents, that includes
messages people send in its chats. Station can't take back text already sent.
The provider decides what it keeps.

The CLI can also rebuild eligible file stores on demand. Chat history
updates automatically and is excluded from manual rebuilds.

```bash
./station knowledge reindex
```

Attempts the registered roots. An inaccessible author-private
root is omitted from an all-roots rebuild; naming it explicitly is refused.
Private-root rebuild requires host-operator mutation authority and access under
the root's owner rule. A rebuild holds the registration lease while reading
records and while publishing index rows, but releases it during embedding. A
recheck immediately precedes embedding. A changed registration or lost authority
prevents publication; an embedding call
already sent to a provider cannot be recalled. A private rebuild is refused when
the lease is unavailable. When the store offers revision leases, rebuilds require
an index provider that supports revision checks. A registration change, including
a rename, during embedding can fail that root's rebuild; retry after the change.
Example output:

```
Reindexed root root:personal: 42 record(s), 118 chunk(s).
Reindexed root root:project-station: 17 record(s), 53 chunk(s).
Knowledge reindex complete: 2 root(s), 59 record(s), 171 chunk(s).
```

Scope it to a single root with `--root`:

```bash
./station knowledge reindex --root=root:project-station
```

```
Reindexed root root:project-station: 17 record(s), 53 chunk(s).
Knowledge reindex complete: 1 root(s), 17 record(s), 53 chunk(s).
```

Rebuilding is safe to run repeatedly — it always walks the store from scratch and replaces the
root's index partition, so re-running it on an already-current root just re-derives the same
result rather than erroring or double-counting.

### The rebuildability property

Use `reindex` to rebuild from the registered roots with the currently selected
embedder. The provider reads and embeds a root before replacing that root's
rows, so an embedding failure does not first erase the existing partition.
When Station stops during a read or while waiting for the model, the last
completed index stays in place. A late answer cannot reopen or replace it.
A write failure can still leave a rebuild incomplete. Inspect each root's result.
A multi-root request can return HTTP 200 with some failed roots,
and the CLI prints their failures alongside successful counts. The CLI does
not set a failure exit code solely because some roots failed; inspect the
per-root report rather than treating exit zero as an all-roots success.

The index is rebuildable when its source records and an appropriate embedder
are available. Migration still requires an explicit request. Do not remove an open
SQLite file from a running Station. If corruption prevents a rebuild, stop the
processes using that runtime home before an operator archives the derived database and its
sidecars; preserve the source stores. `STATION_HOME` alone does not retarget a
CLI API call—check `./station target` or pass `--station=<name>`.

The [lossless-rebuild tests](../../src-server/knowledge-index/__tests__/lossless-rebuild.test.ts)
compare results with stable fixture records and embeddings. They do not promise
identical ranking after source edits or a model change.

### Changing the embedding model

Every indexed chunk records the embedding generation that produced it: the
provider kind, model and vector width. Credentials and endpoints are not part
of it, so the same model served from another endpoint counts as the same
generation. Search embeds the query with the current connection and reads only
chunks of that generation. A root indexed under another generation is left out
of the results and named in the response's `index.staleRoots`, with reason
`embedding-changed`. `./station knowledge search` prints a warning on stderr
that names the root and the reindex command.

A rebuild is per root. After a model change, rebuilding one root makes that
root searchable again while the others stay reported until you rebuild them, so
two embedding spaces are never ranked together. Run `./station knowledge
reindex` without `--root` to rebuild eligible file stores at once.

A write with a different vector width still drops and recreates the shared
vector table, emptying every root's partition and clearing their rebuild
timestamps; vector width is fixed when the table is created. A search with the
wrong width fails rather than rebuilding automatically.

An index written by a Station release from before generations were recorded
has no generation for any chunk. Search reports each of its roots as
`unknown-generation` and returns nothing from them. The first rebuild replaces
the old table. After upgrading, rebuild eligible file stores. Past chats
update automatically when allowed. A third-party embedder
that does not declare `embeddingIdentity()` is identified by its provider id
and width alone, so its model changes are not detected; every built-in Station
embedder declares its model.
[The index implementation](../../src-server/knowledge-index/sqlite-vec-index-provider.ts)
and [the identity rule](../../src-server/knowledge-index/embedding-identity.ts)
own these rules.

## `./station knowledge migrate` — bring in pre-store knowledge

Before knowledge stores existed, per-project knowledge lived in an older, project-scoped vector
store (`{dataDir}/vectordb/<namespace>/vectors.json`) paired with a document tree
(`{dataDir}/projects/<slug>/knowledge/<namespace>/`). If you have any projects from that era, use
`migrate` to bring that data into the new store + index world.

```bash
./station knowledge migrate
```

Example output when there are pre-index documents or vectors to migrate:

```
Knowledge migrate complete: 12 document(s), 34 chunk(s) across 1 namespace(s) (project-acme).
```

Or, if no pre-index content is found (the common case for a project created after knowledge stores
shipped, or a fresh `~/.station` home):

```
Knowledge migrate: no pre-index documents or vectors found (no-op).
```

Scope it to a single project with `--project`:

```bash
./station knowledge migrate --project=acme
```

Migration never reuses the pre-index vectors. `vectors.json` does not record
which model produced them, and a matching width is not proof. Each migrated
root is rebuilt from its records with the current embedder, so a migration
costs one embedding pass over the migrated documents.

A folder under `projects/` without its `project.json` isn't a Project, so its
documents aren't moved and stay as they are. The command names it, and moves the
others:

```
Failed to migrate namespace acme-old/default: Knowledge namespace migration failed.
```

Put the `project.json` back from a backup and run the command again.

### The non-destructive guarantee

Migration copies records into a project Knowledge store and builds its index.
It leaves the source corpus in place and does not switch the older API to the
new root or clean up the old directories.

Reading the source first enters its normal transaction-recovery gate. If an
earlier write was interrupted, that read can restore or remove files from the
pending operation and clean up its journal. Thus source snapshot acquisition
is not a zero-write inspection. The migration's own writes target the new
store and derived index; healthy source files are retained.

Migration requires revision support from the index provider when the store offers
revision leases; an older provider is refused before the source snapshot or root
registration. A discovered namespace is refused even if it contains no documents;
use a revision-aware provider before retrying. Migration refuses a destination that
overlaps an author-private root. It also
refuses when any registered root path cannot be resolved, because Station cannot
rule out an overlap; repair or remove the unavailable registration before retrying.

Re-running migration skips destination record IDs that already exist and can
copy newly discovered records. It may write index rows again, allowing a
record-create/index-failure boundary to recover without another record write.
It does not synchronize later edits to an already-migrated record. Keep the
older data until you have checked the imported records; any later cleanup is a
separate operator action.

## Local vs. project scope

A root is tagged `personal` or `project`; a Project root names its Project slug.
The registry can allocate suffixed IDs such as `root:personal:2` or
`root:project-example:2`, and the runtime's read-only conversation root also has
personal scope. The current Settings card displays the first personal root;
its one-card UI is not a server-enforced uniqueness guarantee.

The vector table partitions entries by root ID. A scoped query restricts that
partition, but authorization is a separate boundary. Conversation-backed reads
recheck the caller's Session access. Agent-originated searches also check
whether the Session owner may read the root before resolving its records.
On a personal Station, the background indexer updates eligible past chats.
A manual rebuild skips them. An explicit request to rebuild
`root:conversations` is refused.

## Searching: `./station knowledge search`

Search from the CLI with the same access you have on the connected Station.

```bash
./station knowledge search "release pipeline failure" --top-k=5
```

Use `--root` to search one source. For example, to search eligible past chats, run

```bash
./station knowledge search "release pipeline failure" --root=root:conversations
```

Each result names the matched record's root, title, category, score, and a text excerpt — the same
`POST /api/knowledge/index/search` route the Ask tab (below) and the `search_knowledge` station-control
MCP tool both call. With no embedder, the CLI reports a local text search on standard error and warns
when sources were skipped or the record limit was reached.

For an indexed search, the route re-reads each record through its adapter
and returns the current title and category with the indexed excerpt and score.
The following rules apply to indexed hits.

- A missing or inaccessible record is omitted.
- An excerpt is returned only while the re-read record's body still contains it
  as a chunk. A title or category edit keeps the hit; a body edit that removes
  the indexed text withholds it. Withheld records are counted in
  `index.staleRecords`, and the CLI warns about them. Reindex for current
  semantic matches. Live text results can include the edited version.
- Station excludes retired and expired records from indexed results too.
- Hits the caller may not read, and withheld hits, do not shrink the answer.
  The route reads further down the ranking, up to 1,000 hits, until it has
  `topK` results. If it stops at that bound first, `index.scanLimitReached` is
  `true`.

Both `search_knowledge` MCP profiles retain the results array in `data` and
return the report alongside it as `index`. Read that report before treating an
empty or short result as complete. `index: null` means an older host did not
report health; it does not mean the index is current. The Ask tab still returns
only results.

## `root:conversations`: past conversations as a knowledge root

On personal Stations, **Settings → Your knowledge → Past conversations in Knowledge**
shows how agents find earlier chats you can open. Use ordinary Search (⌘K)
to find a chat yourself. Hosted Stations skip this source. A saved
`knowledgeStores: false` keeps past chats out of Knowledge, including local
word search. It leaves ordinary workspace Search available. Importing or
resetting other preferences preserves this choice.

Without a search model, Station checks up to 80 matching messages for up
to 20 distinct chats and reads the current chat text. For older file-based
chats, it searches a limited number of files directly. Station can index
chats automatically with a local Ollama model. An Ollama cloud model or a
server on another computer requires permission. Each search checks which
chats the caller can open now. The source is read-only.

An outside search model requires the Station owner's permission. Other people
can see the choice and destination. The old switch for adding conversations
to Knowledge never grants that permission. Changing the connection, provider,
address or region requires a new choice. Changing only the model at the same
outside destination keeps the choice.

To search past chats by meaning, Station sends the text of all messages in
chats on this Station, and what people and agents search for, to the named
provider. This includes system text and agent names in role headings.
The chat index stays on the computer Station runs on. Turning this off stops
new sends of past chats and removes them from the index. Station can't take
back text already sent. The provider decides what it keeps. Deleting a chat
removes its index entries too. If the file is busy, Station retries removal.
Deleting or clearing a chat overwrites its indexed words and title even when
search is off.

When you sync a graph, Station sends titles, categories, IDs, record types,
hashes, sync times and links with their labels to Neo4j. It doesn't send the
text of messages or notes, but a chat's title can contain words from its first
message. For deleted chats and when you turn off outside chat search, Station
also asks Neo4j to remove the entries. Until the database confirms removal,
entries stay there and Station withholds the chat graph. Station retries while
connected to that database. After restarting Station, reconnect it for retries
to resume. This cleanup covers chats only. Entries for deleted notes and
documents stay in Neo4j.

See [docs/design/knowledge-foundation.md](../design/knowledge-foundation.md)'s "Derived read-only
roots" note for the implementation detail (canonical source, the `READ_ONLY` error code, and how
this differs from a Kit-format file-tree adapter).

## Optional setup in Settings

Everything above describes the store/index model once it exists. This section covers how a new
Station user actually gets a knowledge store in the first place, without reading any of it.

### Settings: Your knowledge

**Your knowledge** in Settings is an operator-managed personal store on
the connected Station. Settings search and the published registry identify
this row as personal. The card displays the first ordinary personal store alongside connected [Markdown folders](#search-a-live-folder-or-obsidian-vault)
returned by the server. It skips author-private memory roots and the read-only
`root:conversations` root. The registry permits multiple personal roots, and
the card keeps using the first eligible one. Agent access still depends on
the caller's authority, tools, engine, and adapter. Store setup and imports
start only when the operator chooses them.
The same section holds **Past conversations in Knowledge**, the
[`root:conversations`](#rootconversations-past-conversations-as-a-knowledge-root) setting.

**Creating one is a single click.** If you don't have a personal knowledge store yet, the section
shows a "Create recommended store" action. There's no path to type: the server defaults the
location to `{dataDir}/knowledge/personal` (typically `<STATION_HOME>/knowledge/personal`) and uses the
built-in Kit default-store adapter. Once it exists, the section shows its location, display name, and
adapter instead of the create action.

**Connecting an Obsidian Kit store.** For ordinary notes, use [Markdown folders](#search-a-live-folder-or-obsidian-vault). For a writable Kit store, connect a vault
you already keep in Obsidian, via **Connect a writable Obsidian store**. This is only
offered until you have a writable personal store. Enter the vault's path, then run "Validate" before "Connect" becomes available. Validation
checks that the path exists, is a directory, and looks like a real vault (it has an `.obsidian/`
folder, or is simply non-empty). An honest failure — a missing path, a path that isn't a directory,
or an empty directory with no `.obsidian/` marker — is shown as a named error with the real reason
(e.g. "This folder is empty. Choose your Obsidian vault."), never a generic "something
went wrong" message and never silently creates a fresh store instead. The answer
takes the place of the hint under the path. Only after a good check does **Connect** register the
vault as your personal knowledge store.

**Changing a registered store is not migration.** The current registry contract has separate
create and deregister operations but no atomic replace operation. Settings therefore does not offer
a change action that could briefly remove the active store or register two personal stores. A future
redefinition flow must validate and atomically switch the registered target while preserving the
old store and every file. Copying records between stores is a separate migration operation and must
not be implied by a registry switch.

Note the noun: the thing Station manages is a **knowledge store**; "vault" is reserved for the
Obsidian-specific folder structure you're pointing it at.

### Project Files → Folder and repositories

On the Project's **Files** tab, **Folder and repositories** includes
repository setup, S3 prefixes and Learning review. To register a source, go to
**Knowledge libraries → Connect an existing library on this Station**. Choose
a format, enter its path on the Station host and select **Check library**.
Review the result before you connect it. Changing the path or format requires
another check. The server also applies the adapter's check at registration.
For adapters without a validation hook, including the default adapter, a
successful check does not confirm that the directory exists or contains
readable records.

To start without a folder, choose **Knowledge libraries → Create library**.
This action appears when you can manage sources and the Project has no
libraries or only read-only Markdown folders.

**Refresh libraries** rereads the registry. If that read fails, the same button
becomes **Retry libraries**. Registration does not prove successful indexing,
live reads, or Agent access. **Disconnect** confirms the exact observed source
and removes its registry entry while retaining files. If the source changed,
refresh and review it before disconnecting again.

New Project registrations carry the durable `projectId`. Member access, Project
recall and automatic Knowledge-tool delivery match that identity, so a rename
retains the store and a replacement Project with the same name does not inherit
it. New managed stores live at
`{dataDir}/knowledge/projects/<projectId>/store`; older paths remain unchanged.
Legacy registrations without a Project ID stay unavailable to members. The
operator can review their displayed path and **Attach to this Project**, which
confirms member visibility and atomically binds the exact observed registration.
Attachment keeps its files in place; it is not a copy or migration.

Source registration, host-path checking and HTTP mutations require the Station
operator. The Knowledge libraries section reads the current connection's capabilities before offering
management actions; failed permission reads withhold cached controls. Account-bound people can list and read stores for Projects they may
view, including graph and canonical-record reads. Personal file stores remain
operator-only. HTTP member writes stay denied until the registry can bind
current authority to publication. Project recall captures the active account's
request scope and withholds retained data when a fresh read fails. Root listings
and canonical record/graph reads recheck registration metadata and current access
before response delivery. The provider also replaces its cached adapter when a
root's registered target changes. Newly created and explicitly attached registrations
receive a server-issued `registrationId`, so reconnecting is a distinct generation
even under the same clock and path. Legacy registrations can omit it. This is not
a record-content version or an execution grant; restoring metadata can retain
its identifier.

Deleting a Project removes its knowledge documents and their search index. A
document that is still being uploaded at that moment isn't kept, and Station
answers `Project not found`. Its registered libraries stay, with their files.
**Customize > Knowledge** lists them under **Libraries of deleted Projects**,
where the operator can disconnect them.

Files in a repository or a folder you chose stay there. With **Write files** off,
the only text of a document is in the search index, so it goes with the Project,
and the question before Delete counts it. If the index folder is outside the
Station home, other Stations may use it too: Delete then removes only this
Project's documents from it.

Delete also removes reviews, proposed changes, Factory runs, tool choices, agent
teams, S3 connections, sign-ins made for this Project only, its Discord access,
and open invitations. Tasks stay, with their files, plans and recordings, but the
app shows only their title and status without the Project.

Some other places keep traces of a deleted Project. An earlier Station could
leave the search index of a Project behind; its words stay under `vectordb/` in
Station's folder. Text that an earlier Station
edited or deleted in a channel can remain in unused space of its files. Station's log files contain its
name until they are removed by age. Its Tasks stay linked to their pull
requests. An agent that was suspended or lost its maintainer stays on hold.
Backups and exports made earlier still hold everything. Alerts already sent to
a phone can't be called back.

### Import documents from your computer

In **Files → Knowledge libraries → Import documents**, choose a registered default-format
Project store and select Markdown (`.md`, `.markdown`) or plain-text (`.txt`)
files. Preview text, byte counts and SHA-256 hashes before importing. A selection
admits up to eight nonempty UTF-8 files, 256 KiB per file and 1 MiB in total.
If a file is empty, contains binary data or appears twice, correct the selection
and choose the files again. Nothing is sent before you confirm the preview.
No repository, host folder or embedding connection is required.

The operator imports files into canonical raw records. Station retains exact
original bytes and provenance under its home, independently of the generated
record body. Deleting a document from the library doesn't remove its original;
deleting the Project does. Importing does not rebuild the retrieval index. Agents with
authorized Knowledge tools can list and read the records without embeddings;
registration and import alone do not establish a successful Agent answer.

Before sending, the app or browser saves a recovery pointer scoped to the Station,
account and durable Project. It contains request/source identities and file
hashes, without document content. Starting an import in another tab leaves your
local selection in place while Station reads the files and shows the preview.
If you leave the page, Station asks before discarding the selection. After you
import your files or discard the selection and return, **Saved imports** still
lists the other tab's import.

A lost response or reload checks the saved receipt without resending documents.
You can continue pending work explicitly. Uncertain publication needs
a separate retry confirmation. A confirmed record that later disappears is
unavailable and is never recreated by recovery. A replaced source registration
cannot inherit a saved import. If the original registration is gone, Station
stops checking the receipt. You can still set the saved import aside.

**Set aside** clears only the selected reminder in the app or browser you’re
using. Keep the displayed import ID for recovery. The originals and records
remain on the Station.
Receipt observation is operator-only and may repair existing store indexes or
record a publication witness. These effects recheck current authority after
lock waits. Original downloads require current root visibility and registration
identity. After disconnect, a saved original link returns 404 and the old
operator receipt returns 409. Reconnecting the same directory can make
the records readable again under a new registration. It does not restore
the old download links or transfer the import.

The [import service](../../src-server/services/knowledge/knowledge-document-import-service.ts),
[HTTP routes](../../src-server/routes/knowledge/knowledge-document-import-routes.ts)
and [Sources UI](../../src-ui/src/views/project-settings/ProjectDocumentImport.tsx)
own this journey. Focused service and UI tests cover bounded input, restart,
lost acknowledgement, revocation at real file locks and separate tab pointers;
they do not establish browser rendering or a live model's cited answer.

### Experimental read-only S3 prefixes

S3 sources are **disabled by default pending real AWS acceptance**. An operator
may set `STATION_EXPERIMENTAL_S3_SOURCES=1` before starting Station to expose
**Files → Folder and repositories → S3 prefixes** and the three S3 Knowledge tools. Local
SDK/transport fixtures do not establish real AWS verification.

Choose a named AWS profile already configured on the Station host, the expected
12-digit bucket-owner account ID, region, bucket and a nonempty prefix ending
in `/`. Confirm that this Project's members and Agents may read that prefix
using the host profile. This is an explicit shared source grant, separate from
a person's connected-tool account; Station never falls back to another profile
or the AWS default credential chain. Profile names are shown to the operator;
secret values stay with the AWS credential provider. An attachment records the
selection and does not claim successful AWS access.

**Browse prefix** requests one page of at most 50 objects. Continue pagination
explicitly. **Read** fetches one selected nonempty Markdown/plain-text object,
at most 256 KiB, conditional on its listed ETag. Each operation allows one SDK
attempt and a 20-second deadline, including a bounded object body. Only valid
UTF-8 text is returned. Changed/deleted objects, permission failures and expired
credentials are errors; a failed refresh withholds cached text. The source
enforces the prefix and expected bucket owner at the AWS request seam. It does
not accept custom endpoints or follow region redirects.

Readers need current Project view access. Attachment, host-profile discovery
and disconnect require the operator. Agent requests retain their session owner;
caller revocation and membership changes are rechecked before HTTP dispatch,
during body reads and before response delivery. Read results include observed
ETag, optional returned version ID and content SHA-256. The citation string
names the bucket/key and pins either the returned version or the ETag. An ETag is a
conditional object identity, not a claim that it is a SHA-256 digest.

No S3 write/delete, whole-bucket scan, local mount, execution root, import or
index follows from attachment. **Disconnect** invalidates the registration and
retains its tombstone, so retrying an old attachment UUID cannot reconnect it.
S3 originals and any copies saved elsewhere remain intact. The registry admits
at most 1,000 retained registrations and 2 MiB serialized bytes; a capacity
rejection preserves existing sources. Prepare a new registration explicitly
if reconnecting is intended.

For least privilege, the selected profile needs `s3:ListBucket` on the bucket
restricted by `s3:prefix`, plus `s3:GetObject` on the selected prefix's objects.
It needs no S3 write permission; encrypted objects may also require the bucket's
configured KMS decrypt permissions. Configure any required profile sign-in outside
Station, then use the Sources listing/read to check current access. For a
non-production acceptance run, use a dedicated bucket/prefix containing small
UTF-8 `.md`/`.txt` objects, verify pagination and ETag changes, then disconnect
and confirm reads stop. This procedure remains unexecuted against real AWS.

The [service](../../src-server/services/projects/project-s3-sources.ts),
[route boundary](../../src-server/routes/projects/project-s3-source-routes.ts)
and [Sources UI](../../src-ui/src/views/project-settings/ProjectS3Sources.tsx)
own this feature. These sources can coexist with repository and canonical
document sources; their readiness and permission checks remain independent.

### Project Files → Knowledge

The **Knowledge** section holds document upload, indexing and migration.
Open **Knowledge libraries** on the same tab to register or attach a store.
Choose **Add documents** under **All** to upload to Documents, or select
a category first to upload there. The upload reports each failed
file and continues with the rest. Select a document's name to read it.
To remove several documents, select their checkboxes, check the count on
**Remove** and confirm. Switching categories clears the selection. Removing
a single document also asks for confirmation. You can retry a failed removal
in that dialog.

Only custom categories have storage settings. Check the folder and **Write
files** choice before selecting **Save storage**. Clear the field and save
to return to the default folder. A folder change leaves the old files in
place. It does not move or copy them.

With **Write files** off, the search file holds the only copy of the text.
If that file is damaged, Station keeps every document it can still read. One
it can't says **Text lost**: remove it, then add it again. Until none is
missing, the damaged file stays beside the new one as `vectors.json.damaged`,
under `vectordb/` in Station's folder. With **Write files** on, documents come
back by themselves at the first search after a start.

In **Rules & Steering**, **Save Rules** updates only `project-rules.md` or
creates it if absent. Other files stay separate. If saving fails, the editor
keeps your draft. For instructions that apply to new sessions, use **Project
settings → General → Instructions**. Editing an old rules file does not
update instructions you already copied.

When earlier document storage contains files, expand **Migrate existing
knowledge** and select **Copy and index**. [Migration](#the-non-destructive-guarantee)
keeps the original files in place. If an embedding model is missing, enable
one in **Customize → Providers**. For other failures, check the destination
library before retrying.

An unbound migration registration still needs explicit operator attachment before members
or automatic Project tool delivery can use it.

### Project tools and automatic store detection

Project Settings → Tools adds configured MCP servers to Agents working in that
Project. The default **Use Knowledge** setting adds `station-knowledge` when a
registered Project store or enabled attached S3 source exists; disabling it
removes the Project's addition.
An Agent can still carry Knowledge independently in its own configuration.
All delivery, including automatic Knowledge additions, is subject to the
Project's [Tool permissions](agent-configuration.md#shared-projects) and operator sharing.
Defaults cannot broaden the Owner's selected source ceiling.

The [Project Knowledge panel](../../src-ui/src/views/project-page/ProjectKnowledgeStores.tsx)
shows **Browse knowledge libraries** once the Project has a connected library.
The Knowledge libraries section reports loading, failed and empty reads. Expand a
store to browse its derived record graph; selecting a record reads it through
the canonical store adapter. Detection never creates, imports, or migrates a
store automatically, and records are not added wholesale to Agent prompts.

[Project tool defaults](../../src-server/services/projects/project-tools.ts)
preserve the Agent's tool selections, disabled tools, approval policy, and
explicit harness replacement choice. With no authored server list or mode,
Project additions keep inherited harness discovery. External engines capture
defaults when a new session starts; native chats read them on the next turn and
use an [Agent-owned tool view](../../src-server/routes/chat/project-tool-context.ts)
that preserves its prompt, memory, and hooks. An unavailable Agent recovered only
with a temporary model and no approval hooks cannot receive Project additions;
a Project with no additions keeps the existing recovery behavior.

Knowledge MCP access retains the session owner's store permissions. Adding it
because a Project store exists does not itself confine access; Scoped recall
limits each session to its verified Project or the owner's personal stores.
Project MCP choices are delivery defaults, not new approval or credential grants.
`list_knowledge_roots` returns each Project store's durable Project ID and, when
the verified session has a recorded Project identity, marks matching stores
with `isCurrentProject`. The current Project ID and slug accompany that marker.
For a question about this Project, use its marked store rather than a similarly
named policy from another accessible Project. The marker is a hint. [Scoped recall](#scoped-recall-preview) separately enforces Project scope. Legacy sessions without a recorded Project ID receive no
current-Project hint. A caller revoked during hint resolution receives a refusal
instead of the already-read roots.


## Knowledge Library: general, read-only recall

**Knowledge Library** (`examples/knowledge-library/`) is the general Station surface for browsing
registered Knowledge Kit roots. It is an installable plugin, not a new store or a replacement for
the Knowledge Kit. Use it when you want recall without entering a domain app such as Meeting Notes.

The plugin deliberately keeps the two-layer authority boundary visible:

- its record list comes from the root-derived graph and is labeled as derived navigation;
- selecting a node resolves the canonical record again through that root's adapter;
- lifecycle, expiry, body, provenance, and links come from that canonical record response;
- it sends no knowledge mutations, index rebuilds, root changes, or Neo4j synchronization requests.

It shows personal roots plus roots for the active project only. Root choice stays explicit, so the
surface does not invent an automatic recall-routing policy. If there is no relevant root, it links
to `Settings → Your knowledge` instead of showing an empty successful graph. A graph failure and a
canonical-record failure remain distinct visible errors.

From the repository root, build and install it like the other examples:

```bash
npm run dependencies:ci
npm run build --prefix examples/knowledge-library
./station plugin install examples/knowledge-library
```

The final public product label may later become **Learn** as part of the unified Task experience.
`Knowledge Library` names this standalone pilot; it does not ratify the cross-product navigation
label.

## Meeting notes: capture and recall

For the [Kontour AI app](./plugins.md#kontour-ai), install **Meeting Notes**
from **Apps → Discover**. In **Library → Graph view**, choose a knowledge
store. **Station (built in)** shows the store's records and links. An empty
store shows how to add the first transcript in **Capture**. Select a record
by title to open it. The first two records show a connector only if they
are linked. Larger graphs also support selection directly on the graph.

**Graph source → Neo4j® database (optional)** reads a separate copy.
If the database is disconnected, choose **Use Station graph** to return to
current records. With a connection, **Sync to database** copies record IDs,
titles, types, categories and links for the selected store. Titles can be
private. Switching stores returns to Station. See the
[versioned app guide](https://github.com/kontourai/station-plugins/blob/meeting-notes-v1.2.0/README.md#graph-view)
for recording, the browser companion and sharing choices.

The rest of this section walks through the older **Meeting Notes** developer
example in `examples/meeting-notes/`. It uses the same plugin ID as the
catalog app. Use a separate development instance to try it. Its text capture
and graph controls differ from the catalog app.

### Install it

From the repository root (see [plugin authoring](./plugins.md)):

```bash
npm run dependencies:ci
npm run build --prefix examples/meeting-notes
./station plugin install examples/meeting-notes
```

Once installed, open the **Meeting Notes** layout in a project (or your personal workspace). It
needs at least one registered knowledge store — create your personal one first via
**Your knowledge** in Settings if you haven't already (see
["Optional setup in Settings"](#optional-setup-in-settings) above). The layout has
three tabs: **Capture**, **Library**, and **Ask**.

### Capture: transcript → raw record → compiled note

In **Capture**, choose a registered personal or active Project Kit store and
paste a transcript or upload a `.txt` file. Read-only folders and stores
without a registration ID are excluded. Both writes check the selected
registration. If a store is removed or replaced, your draft stays in the
open tab. Choose the destination again and save before compiling. Live recording is
currently unavailable through the public SDK: the optional recording component
requires `useSTT`, which this checkout does not export. Browser speech support
alone cannot enable it.

- **Save transcript** writes the submitted text as a `raw` Kit record
  (`provenance.agent: 'station.meeting-notes.capture'`).
- **Compile** sends that transcript to a plugin-contributed agent (the same "extract the key action
  items, decisions made, and any important points" prompt already dogfooded by
  `examples/meeting-transcription/`), then writes the structured result as a `compiled` record whose
  `links` includes `{ target_id: <raw record's id>, kind: 'source' }` and whose
  `provenance.source_ids` names the same raw record. The ordinary workflow saves
  first, then compiles using the retained ID. Each request keeps its submitted
  root, text and source ID. Editing or switching roots clears the saved IDs;
  late responses cannot enable Compile or label the changed draft. A pending
  compile can still finish writing its originally submitted note. The compile
  call does not re-read or lock the stored source, so external edits or deletion
  remain outside this guarantee. Inspect the raw record when checking provenance.

Loading a transcript file names it in a status notice and asks you to review
the transcript before saving. Loading does not save a record.
An unreadable transcript upload shows an error and preserves the current text.
Reading a file does not overwrite edits made while that read was pending.

Both writes go through the K2 store seam described above — nothing about capture bypasses the
adapter contract or invents a parallel storage format. See
`examples/meeting-notes/src/CaptureModal.tsx` and `examples/meeting-notes/src/compile.ts` for the
exact record shapes.

### Library: the wikilink graph

The **Library** tab renders the selected knowledge store's records as a wikilink graph — one node
per Kit record (grouped in rings by type: raw, compiled, concept, snapshot, person), one edge per
forward link. Click a node to see its title, type, category, a body excerpt, and its own outgoing
links; clicking a linked node re-selects it, so you can walk a provenance chain (compiled note →
its raw transcript, and onward) without leaving the pane. Narrow panes show
the records as a list with connection counts. Select a record to follow the
same links. When the store registration changes, select a store again.

**Files vs. Neo4j: which graph you're looking at.** Every knowledge store root has a file-based
graph view for free — `GET /api/knowledge/roots/:rootId/graph` derives it directly from the store's
own records and their `links` fields (`src-server/routes/knowledge/knowledge-record-routes.ts`), no extra
setup required. This is what the Library tab renders today
(`examples/meeting-notes/src/GraphPane.tsx`'s `useKnowledgeGraphQuery(rootId)`).

Separately, a root can also be synced into a real **Neo4j** graph database as an opt-in, read-side
"graph view" — the same graph data, materialized in Neo4j for genuine graph queries (a shortest-path
provenance-chain lookup between two records, for example) rather than a re-derivation from files
each time. The graph connection is registered in the server process. It must be registered
again after a restart; it is not a durable Settings connection. Its graph is a
derived copy of record data: your
knowledge store's files stay the single source of truth on `kit-default-store` or
`kit-obsidian-store`; Neo4j only ever mirrors what's already there. The relevant server routes
(`src-server/routes/knowledge/neo4j-graph-routes.ts`: `POST .../graph/neo4j-sync`,
`GET .../graph/neo4j`, `GET .../graph/neo4j/shortest-path`) are wired into the Library tab as a
**Files / Neo4j view** toggle (`examples/meeting-notes/src/GraphPane.tsx`) — switching to "Neo4j
view" calls `useKnowledgeGraphNeo4jQuery(rootId)` (only once you actively select that view, never
alongside the file-based graph by default) and a "Sync now" button triggers
`useSyncKnowledgeGraphNeo4jMutation()`, reporting the returned node/link write counts. `curl`/script/
Kit-CLI access to the same routes remains equally valid — the toggle is a UI convenience over the
same API, not a replacement for it.

Neo4j reads require current view access to the selected root. Synchronization
requires edit access for writable roots; non-Project conversation roots require
current view access and the operator. The server checks the same registered
root incarnation, rechecks authority after driver setup before sync, and guards
graph, shortest-path and sync-stat delivery. Conversation projections still
filter nodes and paths to the caller's readable Sessions. These checks cannot
recall bytes already delivered or undo an admitted sync.

**What "Neo4j graph view isn't configured" means.** For an authorized request to a current root, those Neo4j routes return
`503` with that reason when no connection is registered — which is the default, out of
the box, on every Station install. Nothing about knowledge stores, capture, or the file-based
Library graph requires Neo4j; it is purely optional. "Not configured" specifically means no process
has called `registerNeo4jGraphViewConnection(...)` (`src-server/knowledge-store/neo4j-connection.ts`)
yet — there is no Settings toggle for this in this landing, so registering a connection today is a
per-process programmatic/operational step (see `neo4j-connection.ts`'s `Neo4jGraphViewConnectionConfig`
shape below), not a user-facing form.

**How to configure it.** Register a connection with (server-side; module path
relative to the Station repo root — this is not something a plugin or
browser client calls, it runs in-process on the Station server):

```ts
import { registerNeo4jGraphViewConnection } from './src-server/knowledge-store/neo4j-connection.js';

registerNeo4jGraphViewConnection({
  uri: 'neo4j://localhost:7687', // or bolt://, neo4j+s://
  username: 'neo4j',
  password: process.env.NEO4J_PASSWORD, // never hardcode credentials
  database: 'neo4j', // optional; defaults to the driver's own default database
});
```

Then, for a given root, trigger a sync and read it back:

```bash
# Set the selected Station origin and an authorized credential first.
# These variables must describe the same Station you configured above.
curl --fail-with-body -X POST \
  -H "Authorization: Bearer ${STATION_BEARER:?set an authorized credential}" \
  "${STATION_API_BASE:?set the Station origin}/api/knowledge/roots/root:personal/graph/neo4j-sync"
curl --fail-with-body \
  -H "Authorization: Bearer ${STATION_BEARER}" \
  "${STATION_API_BASE}/api/knowledge/roots/root:personal/graph/neo4j"
curl --fail-with-body --get \
  -H "Authorization: Bearer ${STATION_BEARER}" \
  --data-urlencode 'fromId=<compiled-record-id>' \
  --data-urlencode 'toId=<raw-record-id>' \
  "${STATION_API_BASE}/api/knowledge/roots/root:personal/graph/neo4j/shortest-path"
```

Sync projects record type, title, category, and links—not record bodies. It
writes nodes before edges so forward references can resolve. Hash checks avoid
rewriting unchanged projected fields. It does not prune old nodes or edges when
source records/links disappear, so a Neo4j view can retain stale graph structure.
The [sync implementation](../../src-server/knowledge-store/neo4j-graph-sync.ts)
also performs sequential per-record/link queries; large stores can need many
round trips. See
[the example's optional Neo4j developer surface](../../examples/meeting-notes/README.md#optional-neo4j-developer-surface)
for its connection-registration and live-test prerequisites. A running database
alone does not configure the Station process's graph connection.

### Ask: retrieval-grounded Q&A

The Meeting Notes example starts with all personal and active Project
stores. Choose one under **Search scope** to narrow the search. **Ask**
returns excerpts with a title, category and relevance score. When the
submitted phrase occurs on just one line of a longer excerpt, Ask shows
that line first. Choose **Full excerpt** to see the surrounding text.
Ask quotes the source without generating an answer.
**View source record** waits for a fresh read before
showing the full text. If the read fails, choose **Retry** to check again.

Changing the scope clears the results and closes the record. When
[Ask](../../examples/meeting-notes/src/AskPane.tsx) refreshes the list of
stores and sees a registration change, it also drops pending results and
keeps your question. If your selected store was disconnected or replaced,
choose a scope before searching again. Changes made elsewhere can take
until the next refresh to appear. The
[search route](../../src-server/routes/knowledge/knowledge-index-routes.ts)
checks access independently.

**Search without a model.** [Scoped recall](#scoped-recall-preview) can
return direct matches from eligible file sources. Without a model, Station
searches ordinary notes by word. On personal Stations, agents can also
search past chats by word. They can only find chats you can open.
To find your own chats, open **Search** with ⌘K on Mac or Ctrl+K on
Windows and Linux. With a search model, Station updates past chats
automatically when allowed. Run `./station knowledge reindex` after
capturing, compiling or editing ordinary notes to update their semantic index.

## Where Knowledge Kit comes from

Knowledge Kit ships inside the `@kontourai/flow-agents` npm package, in its
[Knowledge Kit directory](https://github.com/kontourai/flow-agents/tree/9696ff6844ca21f81d95efe0885f1bd43dbe02b1/kits/knowledge).
It is not a separately released npm package. Its
[manifest](https://github.com/kontourai/flow-agents/blob/9696ff6844ca21f81d95efe0885f1bd43dbe02b1/kits/knowledge/kit.json)
declares flows, adapters, provider entry points, tests and skills. The package
release identifies the bundled Kit bytes; the manifest's `schema_version`
identifies the manifest format. Neither should be treated as a promise that
Station implements every addition to the store contract.

There are three separate parts to an update:

| Part | How it changes |
| --- | --- |
| Bundled Kit | Upgrade the pinned Flow Agents package to obtain that release's Kit. |
| Workspace Kit copy | Run that version's `flow-agents kit install knowledge --dest <bundle-root> --update`; inspect `kit status knowledge --dest <bundle-root>` for the recorded and observed content hashes. |
| Station adapters | Change and test Station's implementation of the published contract through the normal Station release process. A Flow Agents upgrade does not replace these adapters. |

The [Kit installer](https://github.com/kontourai/flow-agents/blob/9696ff6844ca21f81d95efe0885f1bd43dbe02b1/src/cli/kit.ts)
resolves `knowledge` through its bundled catalog. A first install uses the same
command without `--update`. Use an explicit destination: it is a Flow Agents
bundle root, not the directory holding your knowledge records. Installation
copies the Kit and records its content hash; activation of agent/runtime
projections is a separate operation. See the
[Kit authoring and installation guide](https://github.com/kontourai/flow-agents/blob/9696ff6844ca21f81d95efe0885f1bd43dbe02b1/docs/kit-authoring-guide.md).

Station's normal store path is **UI or agent → public SDK/API →
KnowledgeStoreProvider → Station adapter → records and indexes**. The
[runtime bootstrap](../../src-server/runtime/bootstrap/runtime-service-bootstrap.ts)
creates the provider, and the
[store routes](../../src-server/routes/knowledge/knowledge-store-routes.ts)
call it. These requests do not launch the Flow Agents CLI. The Kit supplies
the shared storage contract; Station owns request authorization, registered
roots and its adapter behavior.

A separate consumer can load an installed Kit's manifest-declared provider
entry. The [repository graph interoperability check](repository-knowledge-graph.md#kit-consumer-dogfood-and-release-boundary)
records dated local candidate checks and subsequent Flow Agents 6.5.0
publication and consumer evidence. It does not make the Kit provider a Station
runtime dependency or replace current Station adapter or live provider qualification.

## Store formats and external edits

The [default file adapter](../../src-server/knowledge-store/adapters/default-store.ts)
and [Obsidian adapter](../../src-server/knowledge-store/adapters/obsidian-store.ts)
are Station-owned implementations of the published Knowledge Kit format.
They do not import the Kit's private adapter modules. The checked-in
[record contract](../../packages/contracts/src/knowledge-store.ts) and
[shared conformance tests](../../src-server/knowledge-store/adapters/__tests__/contract-suite.ts)
define the behavior Station tests; this is not a promise of compatibility with
every future Kit version.

| Adapter | Records and indexes |
| --- | --- |
| Default file | `records/<id>.md`, plus `graph-index.json` and `alias-index.json` |
| Obsidian | Person records under `people/`; concept/snapshot records under category paths; raw/compiled records under the category's sources directory; superseded records under `archive/`; graph, path, and alias indexes |

The default file adapter rejects unsafe IDs on create, with `MISSING_EVIDENCE`
before writing records or indexes. Create IDs must be at most 200 ASCII
characters, start with a letter or digit, contain only letters, digits, dots,
underscores or hyphens, and contain no `..`. The `.md` filename is therefore at
most 203 bytes. Omitted IDs receive a UUID.
Category-scoped slug aliases can still contain `/`; they are lookup handles,
not record filenames.

Other adapter operations do not apply this create-ID validation. The transaction
owner prevents paths from escaping the store root. Legacy path-shaped records
inside that root remain readable through `get` when their persisted identity
matches the requested ID, but records outside `records/` remain absent from
listings. This change does not migrate those files.

Obsidian record bodies can contain arbitrary Markdown. A structural delimiter
separates the body from generated Sources/People/Related sections. Preserve
these rules when changing the adapter:

- If the body contains the usual delimiter, the writer selects another and
  records it in `_body_sentinel`. That bookkeeping field is not returned as
  part of the public record.
- Reading uses the last exact delimiter line. A pasted delimiter inside the
  body therefore remains text while the original trailing delimiter exists.
- If the trailing delimiter is removed, reading continues to the end, warns,
  and a later Station write restores a delimiter.
- Unrecognized text after the delimiter is retained as body text with a
  warning. A familiar section heading is treated as generated only when the
  record's links justify generating it.
- Link labels are reduced to one line, and delimiter-shaped lines in generated
  sections are neutralized. Otherwise an authored label could create a false
  boundary after the real one and corrupt the body.

A known external-edit limit remains: deleting the real delimiter and inserting
a look-alike elsewhere in the same edit can fool last-match selection. The
[Obsidian regression tests](../../src-server/knowledge-store/adapters/__tests__/obsidian-store.contract.test.ts)
cover ordinary delimiter collisions, reserved fields, external edits, and
label injection. These reasons replace the former long source-header history;
the parsing rules and regression references remain beside the code.

Store mutation notifications cover operations through `KnowledgeStoreProvider`.
Station checks the current file before returning an indexed excerpt and
withholds text the edit removed. Rebuild the file index to include new text
in semantic results. Direct word search can find it sooner. Eligible past
chats update automatically on personal Stations.

## Code and evidence

| Behavior | Implementation | Evidence |
| --- | --- | --- |
| Past chat permission and automatic updates | [Destination](../../src-server/knowledge-index/search-destination.ts), [automatic index](../../src-server/knowledge-index/automatic-index.ts) | [Consent and index tests](../../src-server/knowledge-index/__tests__/conversation-root-index.test.ts), [Settings tests](../../src-ui/src/__tests__/settings-catalog-completeness.test.tsx) |
| Index partitions, vector width, and replacement | [sqlite-vec provider](../../src-server/knowledge-index/sqlite-vec-index-provider.ts) | [Provider tests](../../src-server/knowledge-index/__tests__/sqlite-vec-index-provider.test.ts), [partition tests](../../src-server/knowledge-index/__tests__/partition-scoping.test.ts), [rebuild tests](../../src-server/knowledge-index/__tests__/lossless-rebuild.test.ts) |
| Migration reads and vector reuse | [Migration](../../src-server/knowledge-index/migrate-pre-index-knowledge.ts) | [Migration tests](../../src-server/knowledge-index/__tests__/migration.test.ts), [path-boundary tests](../../src-server/knowledge-index/__tests__/migration-path-traversal.test.ts) |
| HTTP outcomes and caller-visible search | [Index routes](../../src-server/routes/knowledge/knowledge-index-routes.ts), [runtime composition](../../src-server/runtime/routes/runtime-routes.ts) | [Route tests](../../src-server/routes/knowledge/__tests__/knowledge-index.routes.test.ts) |
| Root creation and validation | [Store routes](../../src-server/routes/knowledge/knowledge-store-routes.ts), [Settings](../../src-ui/src/views/settings/KnowledgeStoreSection.tsx) | [Store route tests](../../src-server/routes/knowledge/__tests__/knowledge-store.routes.test.ts), [Settings tests](../../src-ui/src/__tests__/KnowledgeStoreSection.test.tsx) |
| CLI flags and reporting | [Knowledge commands](../../packages/cli/src/commands/knowledge.ts) | Follow the authenticated SDK call and inspect per-root results; the displayed summary can include failures |

Fixture-backed tests do not establish live embedding-provider compatibility,
Neo4j service availability, or browser speech-recognition behavior on a device.
Those require their own configured service or device observation.

## See also

- [ADR-0009](../adr/0009-treat-knowledge-stores-as-canonical-and-index-as-derived.md) — why
  sqlite-vec was chosen as the built-in index, and the evaluation of the runner-up (real LanceDB).
- [docs/design/knowledge-foundation.md](../design/knowledge-foundation.md) — the full
  `KnowledgeStoreProvider`/`KnowledgeIndexProvider` interface contracts and landed file references.


## Reviewed learning lifecycle

Lessons need a Station on Mac or Linux. On Windows, Station doesn't offer them.

With **Learning lifecycle review** enabled, open a done Task and find
**Lessons for the Project**. Choose **Review as learning** on a standing
decision or dead end. **Promote** writes a separate raw knowledge record.

Edit the title and instructions, describe the expected effect and choose
**Review proposal**. Check the Task, record key, version, source revision and
destination Project. Remove private details before choosing **Propose to owner**.
Only the Station operator can review proposals. If the source changes, close
the draft and start again from the current record.

Leave **Publish to Project members on activation** off for operator-only
briefs. This also applies to earlier proposals without an audience choice.
To publish a standing Task lesson, select it before **Review proposal**.
Include the decision, alternatives and checks in the edited instructions.
Members will see the title and instructions exactly as written. Remove any
private text, including details copied from the original Task. Rated responses
can only be used for operator guidance.

In **Project Files → Folder and repositories → Learning review**, expand a
proposal to review its evidence. The list shows the decision for each item.
For an approval or rejection, **Decision reason** shows the reviewer’s recorded
words when available. The expected effect describes the goal of the proposal.
Review reasons stay private to the operator, even for a published lesson.

To use a proposal, evaluate and approve it. Choose **activate**, check the
Project and audience again, then
choose **Publish to Project members**. For operator guidance the button reads
**Activate for Task briefs**. Publication grants no access. A member needs
current access to the Project and the shared source Task.

In a later Task, open **Plan → Read Project lessons**. Members on the Project
page can open a shared item under **Shared work** and look under **Project
lessons**. Native relay connections do not support Project lessons.
In **Find a lesson**, enter title text or paste a complete `Source:` line
from a Task brief. The filter runs locally against readable titles and
references. A citation must match the Station, lesson ID and exact revision.
Choose a result to check access again and read the published wording.

To connect a decision to an alternative or a check, publish the supporting
lesson first. Open **Citation and revisions** and copy the **Task brief
citation** onto its own line in the decision's proposed instructions.
Review the whole text for the destination audience. Anyone who can read the
decision can see the reference. Under **Cited lessons**, readers can open
the exact revisions they still have permission to read. Each lesson needs
its own publication and access check.

The reader shows the source Task, record type, version, source digest,
author and publisher. An Agent author
appears as **Agent session**. The original Task memory and transcript stay
private. The reader does not generate an answer or verify the stated checks.

To correct a lesson, publish a new proposal and choose **supersede** on the
old lesson with the new revision. The replacement lists prior revisions the
reader can still trace. To withdraw a lesson, choose **retire** and give a
reason. Retired and superseded wording leaves the reader and future briefs.
A changed source needs fresh review. Inspect recorded contributions in Learning
review for earlier Task turns. Coverage is limited to 100 recent turns and
does not count every reader or prove the lesson influenced an answer.
The [sharing guide](deployment-authentication.md#invite-and-manage-people-from-a-project)
explains how Task access affects delivery.

Knowledge Kit's public lifecycle API tracks review. A raw record marked
`active` still needs review before it can become approved guidance. Sources, evaluation, decision, activation,
effects and retirement retain distinct owner receipts. See
[bounded agent work](agent-efficiency.md#review-and-use-a-learning) for the
operator flow, current consumer and platform limits.
