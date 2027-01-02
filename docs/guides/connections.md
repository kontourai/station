# Connections Guide

Connections power Station's chats and agents. A **Provider** is what agents run on: a
subscription you signed in to through an engine, or a key or local model server that Station keeps.
An **Engine** is an agent app such as Codex or Claude Code that runs its own loop. They appear on the **Customize** page
(`/customize`) under **Providers** and **Engines**, each with one clear readiness label and one
next action. Tools and Knowledge are Customize items too. Connections is no longer a page of
its own; its old addresses open the matching Customize item. The **Station** page (`/station`) holds
the devices with access, the people who use the Station, other Stations and the Stations this
browser saved; it is opened from the Customize landing, from **Settings → Pairing → Open the
Station page**, from the Station menu's **Manage Station** and from the command palette. Computers is not listed in Customize, the palette or Settings (SSH computers and
broker routes are hidden for the first release), but two screens still link to its address,
`/connections/computers`: the Project page's relay sign-in prompt and an open remote chat. The
address also opens for the relay invites that name it. The Customize landing also links to Apps (`/apps`),
which finds screens built for one job and manages the ones you added; Apps is not a Customize
item.

**Customize → Providers** also lists **Speech services**. Follow the device row
to select recognition and playback. On a personal Station the operator can
inspect and install [local speech tools](local-speech.md). Speech services stay out of the chat
model picker and do not change the engine or its account.

For the precise vocabulary used below, see [docs/glossary.md](../glossary.md).

---

See the [application walkthrough](../learn/walkthroughs.md#connections) for a captured example and its evidence limits.

## Integration capability status

The status is read from the API. Customize does not show an **Integration
status** strip, and the page that will show it is not built.

**Works** requires a computed probe; **Unverified** means the observation did
not establish that the action will succeed. **Failed** includes the failure;
**Not configured** and **Not available yet** identify different next steps.
The GitHub check sees the host's `gh` sign-in. It cannot verify repository
permissions. Changing a Task does not update or close the GitHub issue.
On a personal Station, the operator can
[review an update](../user/getting-started.md#send-an-update-to-github)
from a linked Task. The account and issue are checked again before sending.

Discord gateway state and webhook configuration do not prove delivery.
Slack is unavailable. On a personal Station, the [Jira and Linear](../user/getting-started.md#connect-jira-cloud-or-linear)
Station-wide probe reports **Unverified**. Select the provider
in **Project → Tasks → Trackers** to verify your login and board. Check
the destination and each proposed action on the linked Task. A pasted URL
gives Station no access to the linked tracker. Status alone grants no permissions. See the [API reference](../reference/api.md#integration-capability-status-and-task-write-back).

## S3 source profiles

Experimental Project S3 sources use an explicitly selected named AWS profile on
the Station host. They remain default-off pending real AWS acceptance and are
configured in Project **Sources**, separately from providers and personal
connected-tool accounts. Sharing a prefix explicitly lets current Project readers
use that host profile for bounded reads; it does not copy its credentials to
members or choose a person's account by fallback. See [the S3 source guide](knowledge.md#experimental-read-only-s3-prefixes).

## Read the connection list

Each provider and engine row shows one readiness badge beside its name; the line
under the name describes the connection. An engine whose first add failed is
listed as **Not connected yet** or **Slow to answer**. Providers distinguish saved
settings from a check that actually reached the provider:

- **Ready** — the current readiness evidence permits selection; it does not prove every model or tool capability.
- **Sign in required**, **API key required**, or **Credentials required** — complete the named authentication step.
- **Saved — not verified** — settings exist, but no qualifying provider check or chat result is recorded.
- **Check failed** — the provider refused the last applicable check; fix the settings and test again.
- **Reachable — no model catalog** — the endpoint answered, but its model list did not establish a usable selection.
- **Unreachable — retrying** or **Cannot reach provider** — the latest reachability check failed; the former retains a recent pass within the retry grace period.
- **Found, not connected** — Station observed a service-specific setup signal; connect it to Station.
- **Not installed** — install the engine's program on the Station computer. This resting state stays out of Customize's attention count.
- **Setup required** — finish the remaining setup.
- **Slow to answer** — the engine was still running when its check ran out of time. Station checks again automatically.
- **Unavailable** — the engine failed a check or missed two deadlines in a row. A successful check clears the streak.
- **Limited** — reduced capabilities; review the details. An engine in this state does not run agents until it reports ready again.
- **Disabled** — configured but turned off.
- **Not allowed** — the managed policy does not allow this engine. It is its own state, not **Disabled**, because there is nothing to turn on.
- **Unreachable** — configured, but Station cannot reach it.

The engine page's status chip and readiness notice show the same state as its row. If a saved ACP engine is still checking access, wait for
the check to finish and retry. The current list describes the latest observation.
Starting a Session checks readiness again. A live model catalog alone does not
verify a completed turn.

A server that accepts connections but never answers does not stop Station from starting
or hold up the list. Station goes on asking it by itself, and you can turn it off there. If it is the engine you chose for Station's own Agent, your choice stays saved
and Station uses the engine again once it answers.
A CLI shown in system diagnostics is a separate PATH observation. An unavailable
check retains the last observed presence or reports it as unknown.

The Customize landing shows one card per item with what is there (the Engines card names what can
run, Station's own engine as "Station ready" among them once a provider passed its check), and a banner on top.
The banner is "N things need you", naming each problem and saying the sidebar
dot clears when it is fixed (one problem) or when these are fixed (several); or "Ready to go. Nothing needs you." with
**Start a chat**, naming the engines Station found signed in; or, when nothing needs you but nothing
can start a chat either, "Nothing can start a chat yet." with one link, **Open Engines**
(once a provider is added it says Station's own engine runs once a provider passes its check; the
Providers card keeps its own **Add a provider** link, so the banner does not repeat it).
Station's own engine counts as a place to chat only when it can run, by the same rule the card and the
Engines list use, so a provider that was added but never checked does not turn the banner to "Ready to go".
That last one is not a problem and raises no dot. If a read behind the dots failed, the banner shows
that with **Retry** beside whatever is already known. A line under it reads
"New chats start on …" with the Agent Station recorded as the default for new chats (and its model when
it records one), why (signed in first, or chosen), and **Change**, which stays on the line with the
sentence's last word. A remembered or recent Agent can
still outrank it in a chat's composer. A card with a problem shows it with its fix. **Connect again** or **Check again**
(an added engine), **Check connection** (a tool server) and **Reconnect** (a provider) run on the card
and show "Checking…". A fix that needs a key, sign-in or program path opens the connection's own page.
**Turn off** beside an engine's fix moves that engine to **Off** and clears its attention mark.
The **Elsewhere** cards open **Apps** and **Station**. The other cards
without a problem show **Open** and one next step. Every card has a pin in its top-right corner
(**Pin Providers to sidebar**, for example) that keeps the item in the sidebar as a row of its own, with
the item's own dot; a pinned card's pin is filled. Pins are saved with the signed-in person's account, and
where pins cannot be saved (no signed-in person, preferences that did not load, a Station too old to store them, or 32 pins already) the pin stays on the card, unavailable but focusable, and says why. The Unpin and Move controls in the sidebar and an item's header follow the same rule and do nothing until pins can be saved. **Ask Station to set something up** opens a new chat
with a request written in the composer for you to send; nothing is sent until you press Send. If a
draft with text or an attachment is already open, pressing it again shows that draft and keeps it; an
empty draft is filled. The chat pane that takes the request decides from its own draft. Station's Assistant reads what is set up and does what its tools allow, and opens the page where you finish a
provider, a key or a tool server, which it cannot add for you. When the Assistant cannot start a chat, the
draft stays on it and says what it needs; no other Agent answers in its place.
Station also starts when an Agent's provider can't be reached, refuses the sign-in or no longer offers the model: every chat and
the other Agents are there. The Agents left out, the Assistant included, say what is the matter; the Assistant's chat has
**Open provider settings** beside it. Station tries them again after a second, then less often, at least every 5 minutes, until they are back.

An item in the Customize list, its card and the Customize row in the quiet sidebar carry an
attention mark for unfinished setup on an engine you added or a failure Station recorded.
Examples include an engine that failed a check, couldn't start or became limited, a provider missing a
required key or sign-in, refused by its last check, or unreachable after retrying; or a tool
server whose last probe failed. Turned off on purpose, found but not connected, saved but
untested, missing an engine program, unfinished setup on an engine Station adopted,
reachable without a model catalog, engines the managed
policy refuses, and Knowledge (it records no readiness) carry no mark, and Agents and Skills
never do. The rows, the engine page, the cards and the marks share one [readiness
derivation](../../src-ui/src/views/connections-hub/connection-health.ts).

Select the action on the row. Station keeps transport, process, and connection-kind details
out of the overview; they remain available only where setup or diagnosis needs them.

For an unavailable ACP engine such as OpenCode, open
**Customize → Engines → the affected engine** and choose **Connect again** to
retry its startup handshake. Engine repair actions
in Agents and New Chat open that connection directly. A past successful chat
check does not hide a concrete failure observed in the engine's current state.

**Add provider** (**Customize → Providers → Add provider**) checks first and saves
after. Choose a service, then paste its key: the catalogue is grouped by service, so a
Claude subscription and a Claude API key sit side by side under Anthropic, a way already
added is marked **Added**, and the long tail of OpenAI-compatible services is folded. A
subscription is signed in on its engine's page, because the engine owns the sign-in. For a
key, **Check and add** asks the provider with exactly what you typed, and only a check that
passes creates the provider. A refused, unreachable or model-less answer saves nothing and
says why in words, with the provider's own reason kept as Technical detail. The address and a
default model are under **Advanced**. When the check passes, Station saves the provider and
checks it once more; the page says what was proved (it answered, the models it listed, and a
short test message only when one was sent) and **What can use it** names Station's own engine
with the models it adds to the picker, and shows Claude Code and OpenCode as **Not offered**,
with the reason. If the check after saving does not pass, the page says the provider is saved
but not confirmed, never "Connected". Leaving the page while a check runs cancels it and saves
nothing. If a save's answer is lost, Station never decides from a provider it finds afterwards that
this attempt added it: it says "Station couldn't confirm whether {name} was added. Check
Providers to see if it's there." with a button that opens Providers. It reads the saved list a
few times, only to choose the sentence: a provider found under the new id reads "{name} is in
your providers now. Open it to check it." and links to it, and nothing about this attempt's
check is reused for it. The key you typed is cleared from the page once
the check has finished, whatever it found, so a retry means pasting it again. Ollama with more than one model asks which to use; Amazon Bedrock asks for
a region and one of default AWS credentials, a named AWS profile or a Bedrock API key. A
provider added as **Hub or proxy** is stored as a proxy, so it is tagged **Proxy** before
anything uses it. It comes first on the page, a search for hub, proxy, gateway, CLIProxy, CLIProxyAPI, LiteLLM or LM Studio finds it, and it wears a plug, as every address you added does in the list and on its page. Each one is a provider of its own, so you can add several; one you don't name is called "Hub", then "Hub 2". A hub or **Custom endpoint** asks for its name, then its address (an empty one is refused under the field, with what goes there, and the button waits with the reason beside it), then a key that may be left out because a local server may want none; the page says, before the check, that the computer Station runs on opens the address (so `localhost` means that computer, not the device in front of you) and that Claude Code and Codex can only be routed through an address that has a key. Behind **Advanced**, "What the server speaks" is "Detect when I check" (the default), "OpenAI format" or "Anthropic format", saved as `apiFormat`. Detecting asks the server's chat, Responses and Messages routes one empty request each (and a path that cannot exist, to tell a served route from an address that answers everything alike), so no model runs, and the saved-provider step then lists Claude Code, Codex and OpenCode with whether each can use it, and offers the route where it can. The detected answers are kept with the provider, for the address, format and key they were asked of. Choosing "Anthropic format" checks Anthropic's own model list and Messages route, so an endpoint that serves only Messages can be added. The check is the `POST /api/connections/check` route: only the Station
operator can run it, it uses only the key you typed (never a saved one), it refuses link-local
and cloud metadata addresses, connects only to the address it checked (so a name that changes after the check cannot reach a refused one), and does not follow a redirect, and it stores nothing. When it does not pass, the reason it gives is one of Station's own sentences for that kind of failure (the key refused, the address not found, no answer in time, and so on), never the error's own text, so a host name, a file path or a token in a network error is not shown. If the provider's model list only repeats the key you typed, Station hides the list, does not call the check passed, and asks for a default model to finish. A save that fails after the check says "nothing was saved" only when the Station itself said it stored nothing, and it says so as the Station refusing the save with the reason it gave ("Station refused to save …"), never as the provider refusing the key; that answer is final, and the saved list is not read to second-guess it. Any other failure leaves the outcome unknown, and a provider found afterwards never completes the add. Deleting a provider from its header menu says the result on the provider's page, not under Advanced. When the Station refused ("persisted: false") it still reads the provider by its id before saying anything is still set up: a 200 reads "Station didn't delete {name}. It said: \"…\". The provider is still set up.", quoting only that refusal's short reason after credentials, addresses and paths are scrubbed; a 404 means another client already deleted it, so the page returns to Providers with no message; anything else reads "Station didn't delete {name}, and couldn't confirm whether it's still set up. Refresh to check." with a **Refresh** button and no quoted reason. After any other failure Station reads the provider by its id the same way: a 404 means it was deleted, a 200 reads "Station didn't delete {name}. The provider is still set up.", and anything else reads "Station couldn't confirm whether {name} was deleted. Refresh to check." with a **Refresh** button. **Refresh** repeats that read by id, so a delete that could not be confirmed stays on the page until a read settles it. A provider's absence from the model list is never taken as proof of a delete, as a partial read leaves out the rows it could not read: the page keeps the provider's last-known row and says "This provider isn't here" only when a read by its id answers 404. An address that names an engine, or any connection that cannot serve a model, reads "This provider isn't here" too (with **Open it in Engines**, a link to that engine's own page, for an engine) and offers no provider action, so a deep link cannot delete one. A read by its id that fails otherwise reads "Couldn't read this provider" with the failure's own sentence (on this page only, a refused read says "Station refused this device access.", not that a message was not accepted; every other screen keeps the shared sentence), and **Retry** only when asking again could help; a saved provider whose record could not be read answers 503 from the Station, never 404. Settling a delete never reuses a read that began before the delete was answered, even one begun while the delete was pending, and a 404 found after a refusal takes the provider out of the saved list before the page returns to Providers. The text of a 500 or a failed request is never shown. A Station
too old to have the route says it needs updating; it does not save the provider unchecked.

**Test connection** first requests the model catalog. If no usable catalog is
available, it can send one minimal chat request using the connection's default
model; that request may be billable. A successful catalog check alone does not
prove chat, tool calling, images, or other model features. See the
[readiness projection](../../src-ui/src/views/provider-settings/providerCatalog.tsx)
and [connection form](../../src-ui/src/views/provider-settings/ProviderConnectionForm.tsx).

---

## Sign an engine profile in from a device

Open **Customize → Engines → Codex**, **Claude** or **Muse**. The account picker shows
saved accounts and marks the account currently in use. Picking an account changes
what you view; it does not change the account used by runs. Existing account
application controls remain under **Advanced**.

If you pick a saved account, Station uses that account, also when an API key is
set in the shell it was started from. For Claude that covers
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and the
switches for Bedrock, Vertex and Foundry; for Codex, `CODEX_ACCESS_TOKEN`. A
value set in the connection's own `env` still applies. The
default account uses whatever that shell provides.

Choose **Add account**, name it, and select **Sign in**. A signed-out default
account of Claude or Codex has its own **Sign in** as well; a device without
sign-in permission reads "Sign-in access is disabled for this device." for every
account that is not signed in; a signed-in account says nothing about it. An
engine's own sign-in panel says the same sentence, then how the Station's
operator can allow it, with **Device access**. Codex displays a code:
open the OpenAI page, enter the code, and approve access. Claude opens its
subscription sign-in page: finish there, paste the returned code into Station,
and select **Finish sign-in**. Station reports completion only after the engine
confirms authentication. **Cancel** stops a pending login. Returning to the
account resumes status checks. Login capabilities come from the installed CLI;
unsupported or unreadable installations remain unavailable.

A login can also expire while the engine still reports the account signed in. The
engine then refuses the next message. The chat says **Claude Code’s sign-in has
expired** with **Sign in** right there, Engines and the Agent say the same, and
the Inbox shows one row for the engine however many chats and automations met it.
After signing in, the refused message is one press away (**Send again**), or
**Continue** when the Agent had already begun. Messages that were waiting stay
in their order and go out after it, unless the chat has moved to another Agent,
engine or folder. Signing in anywhere else works too: just send a message, and
the engine's answer clears it.

If Station cannot confirm that a device-code sign-in process stopped, it keeps
the host slot reserved. Ask the Station host operator to verify that the
launcher and all its descendants have stopped before restarting Station. If the
operator cannot verify the whole process tree, restart the host before resuming
device-code sign-in. Check the selected profile's sign-in status before
starting another attempt.

Muse Code (#1942) signs in with a device code too: Station runs the bare
`muse login`, offered only while `muse login --help` still says "approve a code
in your browser", and relays its link and code. Sign-in state comes from
`muse usage --json`: its JSON answer is signed in, "not logged in" is signed
out, and anything else is unknown. API-key sign-in is not offered for a
profile, and a profile never inherits `META_API_KEY` from Station's
environment: Muse honours that key under any config home, so Station keeps it
for the default account only. A Muse profile is an XDG config root: sessions, `muse serve` hosts
and exec turns run with `XDG_CONFIG_HOME` set to the profile, where Muse reads
its `muse/` folder, and a named profile that cannot be prepared refuses the
start. Import copies `settings.json` and `skills/`, `auth.json` only when you
tick the credential box, and never `trust.json` (folder trust is your decision,
not the profile's). `XDG_DATA_HOME` is not moved, so sessions resume under any
profile. Because `XDG_CONFIG_HOME` is not private to Muse, tools a profile
session runs inherit it: a tool that reads its configuration from
`XDG_CONFIG_HOME` when that is set (for example the GitHub CLI's
`gh/hosts.yml`) looks in the profile instead and does not find it there. Per-profile
allowance for Muse reads unavailable: the account it was observed on reported
no allowance, so Station has no real shape to map. The device-code relay was
checked live against Muse Code 1.4.18 up to the code, then cancelled before
approval.

Relayed login signs in saved credential profiles from this page, and the default
account of Claude Code and Codex, here, from Home's first run, and wherever a refused
sign-in is shown: the chat, the Inbox, the Engines list and the engine's page (the
account-login routes with no profile reference). Station starts the engine's own
login only when the engine reports the account signed out, or when it refused a
message on that account because its login has expired. It runs the program
Station resolves for the engine under Station's own scrubbed environment plus
the credential namespace Station derives (the engine's own default home, or
Station's app home when the connection uses it), so the credential lands where a
chat reads it. A connection's saved environment is never an input; a connection
that keeps a config home of its own, or moves Claude Code's credential store with
`CLAUDE_SECURESTORAGE_CONFIG_DIR`, is not signed in from here, nor is one whose chats run on a proxy's key (chosen under **Runs through**) or an
explicit credential in its environment (the engine's own account is not what they use;
the sheet says which, and points to the engine's own sign-in (for example **Claude subscription**) under **Runs through**;
when a connection has both a config home of its own and such a key, the sheet gives
the key's reason, since the chats do not use that home's login),
its status is not
read by running anything, and its sheet offers no terminal command either, since
the bare command would sign in another account: it says to sign in the way the
connection was set up and then choose Refresh. Every step of a sign-in belongs to
the attempt that started it: a code goes to that attempt's own login, a second
window that meets a running sign-in is told one is already running (it never
answers or cancels it), and the sign-in page opens only at a provider's own
sign-in address. Customize › Engines acts on the default account the same way
(it keeps the attempt it started and reads and cancels by that id), and asks the
server for each account's own permission. Changing where an engine keeps its
sign-in (the app-home switch, a config home, or the same selector as a variable)
needs the permission to sign engines in, waits for a sign-in that is running or
starting, and cannot overlap one: the write and the sign-in start take turns on the
connection. A sign-in start names the namespace it was shown, and is refused with a
reason if the engine's sign-in was moved since the sheet opened. Muse keeps its own sign-in. Station reports completion only when the
engine confirms it, never replaces an account that is already signed in, and
stops the whole login process tree on Cancel before it accepts a retry. A paired
device needs **Start
engine sign-in** (`engine:login`), granted under **Change access**. That grant
permits existing profile names and login status, not account creation, manual
commands or account allowance reads. These require credential-management
access. Refused starts retain their reason; after a transport failure, check
status before starting again because the server may still be running the login.

**Allowance** shows limits reported by the Codex or Muse engine for the
selected account. If a refresh fails, Station can show the last available
reading with its age. When no reading is available, the account page shows
**Not visible to Station**. Turning off a private provider reading also stops
the account card from substituting readings from its allowance history.
Selecting the default account leaves the active profile in use for runs.
See
[Provider honesty](../decisions/provider-honesty.md).

The operator can turn on **Show allowance from Anthropic** for a Claude
account or **Show allowance from OpenAI** for a Codex account. The switch
starts off for each account. Read the notice beside it before enabling it.
Station uses that account's saved sign-in to read an undocumented provider
endpoint, which the provider may change or block. Turning the switch off
returns the account to official engine readings.

**Activity** initially shows 7 or 30 days of all engine runs on this Station, so
older activity remains visible. **Activity for** switches
between the selected credential profile and all accounts of this engine. New
Claude and Codex sessions record an opaque account key from the profile actually
resolved for the process; Muse sessions record none yet, so their receipts stay
unattributed. Raw profile references are not published in runtime
events. Source-home continuations and older events without this observation
remain unattributed. A process restart does not inherit a previous process's
account observation. Account filtering excludes unattributed receipts; it never
assigns old costs to today's active account. Capture counts still describe the
engine, and account results disclose this attribution gap. Engine activity is
selected inside Station's bounded observation window, so a busy engine does not
crowd a quiet one out, and an engine with no usage in the window reports unknown
capture rather than another engine's coverage.

Reported costs and estimates remain separate. **Tokens**, **Reported cost** and
**Estimated cost** select the daily chart measure. The chart groups activity
by UTC day. Capture times, allowance observations and resets use your
device’s local time. A cost measure with no values
shows unavailable observations, never a token chart labeled as cost. Mixed
currencies retain separate totals and a currency selector; Station does not
convert or combine them. Missing days keep their place and are marked unreported.
**Token breakdown & capture coverage** expands cache/input/output totals, pricing
provenance and observed-versus-usage-reported turn counts. Missing values are not
added as known zeros; reported subtotals can be incomplete. Subscription allowance
and engine-reported costs are not billing statements. Activity requires
credential-management access, even for this Station alone.

The component/transport tests exercise both account pages and the login relay
with controlled provider responses. An isolated Claude CLI probe confirmed the
browser-code prompt on macOS; these checks do not prove a completed live OAuth
exchange, every provider plan or Windows secure-store behavior.

## Manage telemetry companion access

An operator can enable **Manage telemetry companion** in a paired device's access
editor, then choose **Apply**. This explicitly grants `telemetry:manage`; presets
and default device grants do not include it. The caller must also be a currently
verified human operator. Agents and delegation credentials cannot use the
companion controls. The permission admits archive preparation and the conditional
qualified installation, explicit start/stop APIs and incident-link creation/removal;
it does not enable telemetry sending
or personal analytics access. Home continuity permissions do
not substitute for it. See [Monitoring](monitoring.md#developer-diagnostics) for
preparation, conditional install/start/stop controls and recovery. A complete
official companion profile and installed-release acceptance remain unfinished.

## Invite a device to a relay Station

Under **Computers** (`/connections/computers`, hidden for the first release), the **Devices**
list and its **Invite device** action appear when the selected
Station has a configured connector and the caller can manage relay access. A
Station operator can explicitly promote a paired Device with **Manage remote
access** (`relay:manage`). This permission is absent from presets and default
grants. It permits only the closed relay-management and Project access
management routes; Project membership and its `manage-members` action remain
independent requirements. It grants no Agent, terminal, or Task publication
(share/unshare) authority.

The app choices are Stable and Nightly. Legacy Beta approvals and pending
requests from an older host are retained there and excluded from actionable
lists after Station-scope validation. The panel shows their excluded count;
malformed or foreign-Station records still make the read fail.

**Invite device** opens three steps:

1. **Send the app link.** Choose the recipient app and copy its setup link. The
   link supplies routing intent; it does not approve a Device or a Station
   signing key.
2. **Approve their phone.** The recipient opens the link and returns their setup
   info. Paste it (surrounding message text is ignored); setup info for another
   Station is refused before any write. **Approve and invite** approves that
   exact installation and then creates its invitation. If the invitation's
   outcome is uncertain, the action stays disabled instead of retrying; check
   with the recipient before starting again.
   This protection survives **Change** and closing/reopening the dialog only
   within the current Devices panel and Station/account authority. Navigation,
   reload, or an authority remount resets it. There is no durable invitation
   deduplication or broker-status reconciliation; manually check with the
   recipient before creating another invitation. Only choose **Allow another**
   after that check.
3. **Send the invitation.** Copy the invitation link and share the Station code
   and key ID by a separate call or message so the recipient can confirm the
   Station. Invitations are single-use. The default lifetime is 24 hours; choices are
   5 minutes, 15 minutes, 1 hour, 24 hours, or **Never expires**. A non-expiring
   invitation still permits only one redemption.

After the three-step dialog, review the pending account-bound Device request
in **Devices** and approve or decline it. Project access is a separate
invitation and membership decision. Removing an installation approval is also
a separate action and requires confirmation.

Native registration and Project invitation acceptance accept a full Project
invitation link or its code. They extract the token without switching the
selected Station; the selected Station still validates it. Details about the
separate approvals are available through the information controls.

The desktop and native views use the same selected-Station authority. Native
Project access controls require the Project's `manage-members` action, and
writes are disabled without a current management or operate scope. The server
rechecks Device authority, the actual human actor and account-provider
currentness, plus the exact target approval before committing a decision.
Connector issuer credentials stay in the runtime; these controls expose no
issuer secret. See [the broker operator path](self-hosted-broker.md#station-invitation-controls)
and [native verification limits](native-shell-verification.md#relay-management-source-integration).

This is source integration with diagnostic checks, not a released Nightly or
physical-device delivery receipt. For account-bound Devices, the gate admits only
the exact native relay-management leaves with current Device proof and account
binding/session. Management separately requires explicit `relay:manage`; a
credential-only account-bound Device remains refused. The capabilities read
returns `canManage: false` without management authority and grants nothing.
Project access administration still requires Project IAM. See the
[exact admission inventory](deployment-authentication.md#native-relay-management-admission).

## Saved Station addresses

Open **Stations you can open** on the Station page and add one with **Open
another Station**. In a browser, if you only want to use the other Station from
this device, **Open that address** opens its page in a new tab so you can ask
there. Use a pairing code to add it to the current page’s saved Stations.
In the Stations dialog, **Connect to another computer** groups
**Connect a Station**, **Scan a QR code** and **Enter a pairing code**. To invite
another device or review existing devices, use the access section headed with
the Station’s name. A phone with no saved Station also offers **Enter Station address** on its welcome screen, beside
**Enter a pairing code**, with **Find nearby Stations** and **Manage Stations**
under **More ways to connect**. Enter its address, a pairing code,
or scan a QR code. Scanning is offered only where the browser has a camera
API, which a plain HTTP page lacks. The scanner and the pairing-code field take
any code a Station shows: the QR shown by **Connect a device** (an app link for
the Stable or Nightly app, read the same in either app), the raw pairing payload,
or a copied browser pairing link. A code that has expired, is damaged or needs a
newer Station app says so instead of being ignored. Return in the address field continues. Without a controlling
Station there is no peer option to weigh, so the destination goes straight to
its one Device request instead of a second **Request selected access** step.
When that request is handed to the application shell, the dialog's status line
follows it: waiting for approval, then saved. Station checks compatibility and displays the destination's
reported identity. That public response is not a signing-key trust decision.
In a browser, the destination must permit the current page's exact origin
through its existing `--allowed-origin` startup setting, or list it under
**Allowed addresses** on the destination's Station page. A page on a listed
address can read which Station answers, its version and what it supports, and
connect with a code there; everything else it does needs the device's own
access.
HTTPS pages may also block an HTTP destination. If identification fails, no access request has been
submitted. Use the native app or open the destination directly for Device
pairing when the browser cannot read its response. The current receiver also
checks browser pairing-request provenance separately: Chromium requests from
another page origin are refused even when discovery is allowed. That refusal
does not create a pending request. Use the native app to request Device access,
or open the receiver's own page; peer setup still belongs to the sending
Station's trusted session.

If the Station approves a request but this device cannot save the access, the
request is held for review rather than retried automatically, because its
one-time proof is spent. Choose **Connect again**: it retires the held request and
sends a new one from the same per-origin client instance, and the Station's
approval of that request supersedes the unsaved grant. Nothing needs removing
on the computer. A phone's first Station, including a plain-HTTP loopback
address, saves its approved access even though saving it selects that Station.

On the sending Station, operators can choose either or both requests. On a
personal Station, a normal sign-in on that computer can also do this: open
Station in the desktop app or start a browser with `station open`. Other
sign-ins can still connect their own device.

- **Use the destination from this device** saves this device's approved access.
- **Let the current Station send work to the destination** requests a separate,
  server-held delegation grant.

Already paired this device? Stay on the Station that should **send** the
work. In **Stations you can open**, expand the destination’s saved direct
address and choose **Connect for tasks**. Check the direction and the
address before continuing. Station checks that the saved identity still
matches. This shortcut leaves your device pairing alone. If the sender
already has a connection, choose **Review task access** to see what it
allows. A connection saved for room mirroring alone cannot send tasks.

For a tunnel or broker address that only this device can use, open **Other
Stations → Connect for tasks** and enter an address the sender can reach.

Use **Fleet name** to give the task connection a short, familiar name.
Leave it blank to use the destination address. Another address for the
sending Station cannot become its own destination. When a connection is
already saved, review it in **Other Stations**. Starting setup again keeps
the saved connection, even if another request finishes during approval.
Check the receiving Station and revoke any unused grant before trying again.

With the preview, choose **Review in the desktop app** or **Review in a new tab**.
Check the sending Station, the receiving Station and its address. Choose
**Request task access** and return to setup. Only then does the sender ask the
receiver. After a reload or a Station switch, use the same sign-in and
destination address in this tab to resume the request. Each review opens
independently, so check the destination in that window before approving.
The operator can still request
access directly and is the only one who can replace or remove a saved connection.

Each request has its own six-digit number. Ask the receiving Station’s
operator to approve task access and match its number. A device sign-in
alone cannot approve delegation. If the browser can’t approve it, the
operator can run `station environment access list` on the receiving computer,
then `station environment access approve <request-id>` and enter the number
at the prompt. A different number turns that request down. On the sender,
choose **Check approval** to save the task connection.
**Request access for this device** remains available independently.

To end a task connection, check both Stations.

- On the **receiver**, open **Manage Station → Devices with access**. Find
  the **Incoming Station** entry and choose **Change access → Revoke access**.
  This stops future use of that grant. If you see a message to ask the
  operator, have them revoke it on this Station. To keep the connection but
  hide how busy this computer is, turn off **Share machine load** there.
- On the **sender** (a personal Station), the operator can choose **Manage
  Station → Other Stations → Remove**. Check the name
  and address before confirming. This forgets the stored credential here.
  The receiver's grant, saved SSH profile and this device's own sign-in
  are separate.

Running tasks can continue. Check their status where they started before
sending the same work again.

Peer enrollment presents the receiver's own address as its `Origin`. A receiver
published through a local Tailscale Serve HTTPS mapping to its own API or
UI-proxy port trusts that origin with no setting, in every distribution
(desktop sidecar, service, CLI). This reads the same daemon facts as the
[endpoint-suggestion resolver](#suggested-tailscale-endpoints), through its own
read trusted for at most 1 second, with stricter conditions: the mapping must be on the node's own MagicDNS name, every handler
on that origin must proxy to this Station, Funnel must be off, and no foreground
`serve` session or raw TCP forward can replace it. Any other Tailscale endpoint
(for example one that also serves another app), or a receiver older than this
behavior, still needs the exact HTTPS origin in `--allowed-origin=<endpoint>`
(`ALLOWED_ORIGINS`). An `origin_forbidden` refusal creates no approval request.
The sender's error names the refused address. Changing Device scopes or minting
another code cannot fix it. Fix the receiver's Serve mapping or its launcher
setting, then start a new peer request.

Device access saves without replacing an existing selected Station. From a
Project's Delegate dialog, setup preserves the draft and resource selection and
returns there without submitting work. Peer approval and completion do not grant
Project execution: the receiver must offer the exact resource, and its Agent
must be available. Foreground peer threads remain unsupported in the Project
default picker.

Once the sending Station confirms a peer request, **Check approval** completes
that existing enrollment. Before confirmation, **Retry this same request** keeps
its retained identity and destination. The live request offers cancellation.
If the number didn’t match, **Ask again** creates a new request for the same
Station and shows its new number. If an exchange outcome is unknown, inspect or
revoke the receiver's grant before starting again. Cancelling a local pending
request does not revoke an already approved receiver grant. After confirmed
cancellation, **Choose another Station** returns to destination selection.

Open **Runs on** to check the route from the current Station. **Online**
means the expected Station answered a recent public check. The check sends
no credential. The receiving Station still verifies access and Project
readiness when you send work. The list refreshes every five seconds while
open. **Not checked** means there is no recent result. **Unreachable**
means this route failed. If you see **Identity changed**, confirm the
address with the owner before reconnecting.

Once a second Station exists, choose **Manage fleet** from this list or the Station menu. [Add a Station](machine-relationships.md) for this device
or for sending work, then choose **Return to New Chat** to resume a draft
you brought from **Runs on**.

Open the Station menu from the Station chip (a bordered button: its dot, the
Station's name and a chevron on a desktop; the dot and chevron on a phone,
where only **Offline** and a lasting **Busy** are also said in words), or press **Switch Station** (⌘⇧S, Ctrl+Shift+S elsewhere) once two are saved. A
state word follows the name only while the Station is not connected:
**Reconnecting…**, **Busy**, **Offline**, **Awaiting approval**, **Needs access**
(this device's credential was refused) or **Station changed** (the address now
answers as a different Station). The chip says a state, never a verb: it opens
the menu. When the Station has notices, a triangle replaces the dot and
appears beside **Review** in the menu. Screen readers announce the Station's
name, any state, then **needs a look** if there are notices, then **Station menu**.

The menu's header names the Station in use, with its state, how it is reached
and when it was last checked ("Connected · over Tailscale · checked just now").
When Station stops answering, choose **Read saved copies** if this browser
has kept any. With a network connection, focus starts on **Retry**. When
there’s a reason for the failure, **Copy diagnostics** copies the status,
reason and check time. Without a network connection, focus starts on the
menu itself and those two actions are unavailable. A local Station that
still answers stays connected even if this device loses internet access.
When the Station has notices, **Review N Station
notices** opens the Station details dialog, where each notice and its
recovery actions are; the Station page has a **Review Station** action for the
same dialog. **Switch to**
lists the other Stations this browser saved (**on this device · n**), most
recently used first. Without a network connection, the menu leaves out the
status of remote Stations it cannot check. When connected, focus normally
starts on the previous Station, so the shortcut and Enter flip back. With five or more saved
Stations a filter (**Find a Station**) appears: type to filter, and Enter
switches to the first match. Stations that do not match fold into one line,
"n more don't match", with a link to the Station page. **Connect a device**
opens the [Connect a device](#the-connect-a-device-screen) dialog. **Manage Station** opens the
Station page. On a phone that is itself a paired device the header reads **This
phone’s access: Standard** (its own level, as the Devices page words it) in
place of how it is reached, or **Offline · This phone’s access:
Standard** while it cannot connect. A paired phone has no **Connect a device**
action. Without a network connection to a remote
Station, the header reads **Offline · this device has no network**. The
menu offers **Connect a device** only once the Station has confirmed, since the
menu opened, that this browser may invite another device (the operator, or the
browser signed in on the Station's own computer), never while that answer is
still on its way, while the browser is offline and cannot ask, or when the
Station cannot be asked. Only a refusal puts the
phone's access line in the header; an unanswered check says nothing about the
level. The same browser sees the same menu at any width. Holding the phone's
chip shows the full name without opening the menu. Forgetting a Station and
a Station's details live on the Station page, not in the menu.

Each Station keeps its own place. Switching remembers where you were on the
Station you leave (the page, the open chat, the last Project and the dock's
Project) and returns you to where you left the Station you switch to, or to
Home the first time. The chats open in the dock belong to the Station they
were opened on: switching puts them away, not closed, with any text you had
not sent, and they come back when you switch back. Each tab keeps its own. A
notification that switches Station opens its own conversation instead of the
remembered place. Pages you visited before a switch stay in the browser's
history, so Back can return to one of them on the Station you switched to.

For the current Station, one or two missed health checks show yellow
**Reconnecting…**. A third consecutive timeout or unreachable check turns the
chip red (**Offline**). Pairing and identity problems show their remedy
as soon as Station detects them.

Opening the menu checks each other Station's public handshake, from this
device, without credentials, and checks again every 15 seconds while it stays
open. Each row reads **Checking…** until its answer arrives, then **Online**
only when a Station handshake answered; **Needs access** when this device was
refused, or when something answered but not as a Station this page can read
(its address does not admit this app, or something else answers there); or
**Unreachable** when nothing answered, when the Station's own proxy answered
that its server is down or restarting, or when its local server is not running.
**Unreachable** rows are greyed out and cannot be chosen until a later check
finds them answering. **Online** proves only that the server is serving, not
that this device still has access. Stations reached through a broker route are
not checked, nor, from an HTTPS page, a plain-HTTP address other than loopback,
which the browser would block; those rows show the last failure this device
saved, or **Not checked**. A Station that refused this device keeps its
needs-pairing mark even when its handshake answers. The Station page's saved
Stations use the same words and say why; a row that needs access draws the same
marker and offers **Request access** as its one action. Station checks the current Station
every 10 seconds while it is healthy; while it is failing it retries sooner,
backing off to every 10 seconds, except after a refused credential, which waits
for a manual retry, a credential change or the network returning. It also
checks whenever the app returns to the foreground. The app's own supervised
local Station is not probed, so its row has no check time.

After you choose a Station, the app shows the launch screen's mark and
animation with "Connecting to" the Station's name, its address, and the step it
is on: checking access, then (in the desktop and phone apps) loading its data,
then any later preparation such as loading your preferences, each named as it
starts. If checking access takes longer than six seconds, it says it
has had no answer and offers **Try again**, **Back to** the Station most
recently used before it, and **Manage stations**, instead of waiting out the
request deadline. In the desktop and phone apps, a Station that answered but is
still loading its data says so after six seconds and offers **Back to** and
**Manage stations**. If your preferences take that long, **Try again** cancels
the pending read and asks the same Station again. You can also choose
**Manage stations**.

While the app checks Station recovery, **Back to** is available when there is
a previous Station, and **Manage stations** opens your saved Stations. If the
check fails, **Retry** runs it again. When both **Back to** and **Retry** are
shown, **Manage stations** is under **More Station actions**.

Forget a Station on this device from its row's **More actions** menu under
**Stations you can open** on the Station page, and confirm. If you forget
the Station in use, this device can switch to another saved Station. On the
desktop app, you can forget Stations left by other channels or development
instances in the shared profile file. The app protects its own local Station.
If the app cannot identify its own local Station at startup (for example,
if its local service did not start), every local-service profile stays
protected until the app is restarted.

Open **Stations you can open** on the Station page, or **Manage Stations** from a
connection notice, to inspect saved connections. Tap a row to see details
and **Edit Station** without switching. On the page, choose **Switch** on
the row of an available Station. In the dialog, expand the row and choose
**Switch to this Station**. Switching respects unsaved-work decisions.
Each address wraps on narrow screens so its port stays visible. The row's
**More actions** menu provides **Copy address** and **Check reachability**.
Expand the row's details to select its address text, or use **Copy address**
to copy the full address directly.
For the current saved Station, **Reconnect** opens its access-request flow
even when this device is already paired, so you can request fresh approval.
It is not offered for an inactive Station or a connection managed by the
native host. Completing reauthorization still requires Station approval.
A row with an open access request reads **Waiting for approval** rather than
**Offline**, shows the request's number and countdown, and offers **Stop waiting**;
the request keeps polling while the manager is open and connects on approval.
The page checks saved Stations when it opens and keeps the current Station's
status up to date. In the dialog, inactive rows show **Not checked** until
you choose **Check reachability**. Connections with valid saved access do
not prompt for another access request. A rejected or missing credential
shows **Needs access** on the current Station even if it responds. Choose
**Request access** to restore access on this device. If the Station identity
changed, check the address before choosing **Connect again**. Use **Connect
a device** to invite a different device.

Use an HTTPS address when connecting another device. An HTTP address requires
**Allow an unencrypted connection** before requesting access, including a
`localhost` address in a native app. The exception is numeric loopback
(`127.0.0.1` or `[::1]`), or the browser session on the Station that served its
page. The choice applies only to that exact origin on this device; approval
and pairing are still required.

Native clients save edits through the shared profile store. A name change
preserves pairing and updates references to that profile, including its default
and project selections. Changing the address requires connecting the device
again: the previous credential is never sent to the new origin. Concurrent
changes to the same name or address are rejected for review rather than
overwritten. The app-managed local Station is not editable through this form.

Clients without the profile owner's editing capability keep shared profiles
read-only; they can still display and copy the complete address. Ordinary
browser-local saved Stations retain their existing edit and endpoint-verification
flow.

On native clients, **Add computer → Save an encrypted broker route** records
public Station and broker addresses and the exact Station enrollment. Saving
this record does not connect, sign in, pair a Device or grant Project access.
**Your Stations** exposes separate Station signing-key approval, routing
grant redemption and Device setup. The host keeps routing and Device
credentials in OS custody, outside the saved public record.

On a native client with no saved Station, open the Station manager from Home
and choose **Set up a broker route** in the list footer. This opens the same
saved-route setup used by **Add computer**; the address, QR and pairing-code
actions remain available in the manager.

On iOS, a public setup link opens **Connect to your Station**. Give the Station a
name with **Save this Station → Save Station**. The address comes from the link
and is not yet verified; inspect it under **Connection details**. Saving does
not connect, sign in, approve a Device, or grant Project access.

Copy this device's details from the setup and send them to the person who runs
the Station for approval. These are public installation details, not a
password or private key. This action is available even when the Station is
already confirmed. It does not rotate trust or issue an invitation.

The owner’s later bound invitation requires that exact saved Station and its
matching device details. The host retains the secret; the UI receives public
metadata and an opaque handle. Choose **Check this Station**. Compare the code
and full key ID with the owner through a separate trusted channel, enter both,
and explicitly **Confirm Station**. Both values and the separate-channel check
remain required. Setup shows the current step first; connection controls appear
after confirmation. The form asks for **Owner’s code** and **Owner’s key ID**.
The received values, route identifiers and deadline are collapsed under
**Station identity details**. An expired check asks for a new invitation.
After confirmation, inspection and removal are under **Confirmation details**.
Info icons explain Station confirmation and device approval on demand. Hover
or focus gives the icon’s label; tap or click opens the explanation. Escape
closes help before the surrounding setup dialog. Setup uses the shared theme
for controls and statuses; the setup-link expiry remains visible.


**Continue to device approval** is a separate action. A confirmed routing grant
opens Device setup. The consumed invitation’s expiry no longer closes that
setup; grant and Device deadlines remain unchanged. Account sign-in and
Project membership are still separate. Opening or cancelling a link does not
select a Station or retire an existing account session. Cold intake precedes
the operator and member roots; warm intake covers their mounted owners.
If a connection is already saved, the next invitation stops before redemption
and offers a review of those saved connections. Removing them requires an
explicit confirmation; the new invitation is not consumed during review.

Station confirmation and connection changes made in the invitation dialog
refresh **Your Stations** automatically. The card rechecks native host state
after setup operations settle, including an uncertain or late reply. Closing
the dialog preserves the mounted application and its selected Station and
account session. A refreshed card does not select a Station, approve a Device
or grant account or Project access.

The saved Station card shows that the connection invitation is stored on this
device. Its collapsed **Access** section gives the local credential's expiry.
While the credential is valid, it can also name the relay and offer **Remove**.
It does not show whether the Station is online or the connection will work.

These links use separate iOS schemes for each installed channel. Android
secret-link intake is unsupported. The d956 development simulator observed
nonsecret public cold and warm intake, cancellation, unchanged saved profiles
and confirmation, and error-free empty grant status. Bound secret delivery,
actual grant storage writes/deletes, account/application traffic, store
releases and physical acceptance remain unverified. The UI owners are the
[root intake](../../src-ui/src/platform/native/NativeRelayLinkIntake.tsx) (with its iOS-only [controller](../../src-ui/src/platform/native/NativeRelayLinkIntakeController.tsx)) and
[opaque native adapter](../../src-ui/src/platform/native/nativeRelayLinkAdapter.ts).

**Approve this device** verifies a supported account, presents the exact Device
candidate for operator approval, then requires explicit activation. Reopening
setup recovers an existing attempt from the host journal; an uncertain
activation is checked before the UI reports **Device configured**. That label
establishes Device configuration only, not an account session or membership.
See [native enrollment](../design/native-relay-enrollment.md) for the separate
Station, routing, Device and account owners and current qualification limits.

If a Device request expires, close the expired request before starting another.
A newer connection can close an old expired candidate when it still points to
the same Station and installation with unchanged trust. It does not restart
account submission or renew the old Device request. Staged delivery or an
uncertain activation needs its own status recovery; keep that setup open.


Station never chooses a saved relay route for you. A configured route shows
**Not in use** until you select it. If no Station is active, choose
**Use this Station** or **Other ways to connect**. The app remembers your
choice across updates if you reopen the last Station on launch.
**In use · sign in needed** asks you to sign in with your Station account.
**In use** means you’re signed in. Neither status confirms a live workspace
connection. Signing in does not approve a Device or create Project membership.

Before account sign-in, the native member shell shows Station setup on the
page. After sign-in, shared Projects come first and **Stations** opens the
connection controls in a dialog. An empty Project list offers **Use a Project
invitation** through that same dialog. Technical setup and the outbound
delegation command stay behind **Advanced** disclosures; they do not supply
additional authority.

To accept a Project invitation, sign in to the invited account on the selected
route first. Station returns a typed Project membership receipt with the exact
Project scope and `grantsDeviceAccess: false`; the UI invalidates the Station
Project-list cache. Device approval remains separate. **Sign out of this
Station account** asks Station to revoke the account session and reports
revocation only after the host validates Station's typed confirmation. If the
response is lost or invalid, the UI reports the remote outcome as unconfirmed.
**Forget account session on this device** only clears the host-held local
continuation; it does not revoke the remote Station session. Either action
also hands this device back its own appearance (mode and color theme) in
place of the signed-out account's
([color themes decision](../decisions/user-color-themes.md)).

The ordinary native transport obtains fresh ICE and verifies Station proof for
each encrypted application peer. Its current resource surface is health,
authority and member Project reads; operator Workspace features and writes
remain unsupported. The member Project view is available only when Station
returns its member-safe Project shape. It lists published shared work, as Home
does for a person who isn't the owner; opening an item reads its current publication, bounded human-message history and
published document through the member-read SDK. History and document content
stay hidden while publication is being rechecked, after it is unshared, or when
the current request scope is unavailable. The member detail view does not load
operator layouts, Git status, knowledge, or workspace panes; an operator
Project response does not mount those Project detail panels. Member Project
icons follow the same icon rule as every other surface: one that points to a
URL or a path is omitted, so the native relay view does not issue raw image
requests outside the broker, while an uploaded image icon is inline data and
is shown.

The UI owners are [saved relay routes](../../src-ui/src/views/connections-hub/RelayRouteProfiles.tsx),
[Project detail](../../src-ui/src/views/ProjectPage.tsx), and the
[member Project view](../../src-ui/src/views/project-page/MemberProjectPage.tsx).
Its [shared-work hooks](../../src-ui/src/views/project-page/useMemberProjectSharedWork.ts)
read the list and detail with the captured Project scope through the
[shared-task SDK readers](../../packages/sdk/src/client/project-shared-tasks.ts).

No direct HTTP fallback is used. The CLI continues to refuse these routes as
defaults or explicit `--station`/`STATION_TARGET` targets. Focused source and
mounted UI checks do not establish installed Nightly or physical iOS
acceptance. The mounted journey checks live in the
[relay-route tests](../../src-ui/src/views/connections-hub/__tests__/RelayRouteProfiles.test.tsx)
and [Project/member view tests](../../src-ui/src/__tests__/ProjectPage.test.tsx)
and [member reader tests](../../src-ui/src/views/project-page/__tests__/MemberProjectPage.test.tsx).

After you redeem an invitation, the app keeps access at that relay valid
while the window is visible, even when the route says **Not in use**.
Open **Access** to see the relay’s name or choose **Remove** to stop
renewals. Removing a route also tells the relay that this app’s access has
ended. If you’re offline, that happens later. Saving a route or approving a
Station key alone does not start renewal. The app rechecks saved grants when
it wakes or comes online and before renewing a single matching grant with
12 hours or less left. Retries are bounded. More than 64 saved routes pauses
renewal for all routes and displays a notice. Renewal does not select a
Station, sign you in, pair a Device, or grant Project access. The same code
runs on mobile. Physical iOS wake behavior still needs verification.
The [host renewal and supervisor](self-hosted-broker.md#native-routing-grant-foundation-v2)
keep credentials and durable retry identity out of the renderer.

Before redeeming a linked invitation, Station checks saved grants for the same
route and installation. If even one belongs to an earlier routing generation,
it keeps the invitation unconsumed and asks you to review the old connection.
The same review is available for multiple saved grants or pending cleanup.
**Review saved connections** opens a preview. **Remove saved connections**
confirms the cleanup. Technical routing details appear only when expanded. The host first
tries to retire each broker grant and clears eligible local records only after
cleanup is established. This does not change Station
trust, Device approval, account sign-in or shared Project access. For an older
routing generation only, the host can use the still-unconsumed invitation to
establish that the old scope is no longer admitted. If observation or local
storage fails, cleanup remains pending and the invitation stays available.
After cleanup, continue to device approval; account sign-in and shared Projects
are separate steps. If device setup still finds multiple connections, it asks
for a new owner-issued setup invitation; use that invitation’s review and
confirmation before retrying the saved setup check. Diagnostic details report
`native_enrollment_saved_connections_ambiguous` without raw host errors. A
same-generation saved connection does not trigger older-generation cleanup.
Operational status continues to refuse multiple grants until cleanup resolves;
it never chooses one silently. This native journey still needs installed-shell
qualification, as described in
[native shell verification](native-shell-verification.md#qualify-native-relay-link-intake).

Once **Request device access** opens the account form, submit it within the
five-minute Device request. If the request expires, choose **Close expired
request**. Station verifies and closes the saved attempt before offering a new
**Request device access** action. Closing the dialog alone does not remove a
saved Device setup.

For a native signing-key approval, select the saved broker route and choose
**Share device details**. Station creates or reopens this install's
proof key in the OS keyring and shows only its public key, thumbprint, client
instance, app/channel, and selected route. Choose **Copy device details** and
send this public installation proof to the Station operator. On the operator's machine, with the self-hosted connector
configured and online, save that JSON to a private file and run:

```sh
npm run connector:invite -- /absolute/station-home /absolute/private-connector-config.json /absolute/prepare.json /absolute/private-directory/new-invitation.json
```

Invitations default to 24 hours. Add `--expires-in 5m`, `15m`, `1h`,
`24h`, or `never` to choose another expiry. Each invitation remains single-use
and bound to the receiving installation. Routing withdrawal or rotation
invalidates an invitation even when it has no time expiry.


The command uses the Station-owned broker credential internally and writes one
surface-bound native invitation to a new 0600 file in a private directory. It
does not print the invitation secret. Send the file's contents to the intended
client through a private channel; the invitation alone grants no Station,
account, Device, or Project authority. The client expands
**Advanced: paste a setup invitation** and pastes it into the saved
route's **One-time Station invitation** field, then chooses **Check this Station** and independently compares the
candidate's 16-character code and full key ID with the operator using a
separate channel. The operator can read those values with
`npm run --silent connection:key -- fingerprint --home=<absolute-home-path>`.
Only after entering both independently obtained values and confirming that
separate comparison does **Confirm Station** store public trust on the
client. Under **Confirmation details**, **Revoke Station key trust** requires the current full key ID and a
successful keyring write; an error leaves revocation unresolved. Approval and
revocation do not start a native broker route or sign the client in.
When a Station rotates its signing key, expand **Confirmation details** and
choose **Review new Station key** to open a new
invitation and comparison without discarding the currently approved key. The
replacement must advance the generation and use a different key; cancelling
the review keeps the existing approval. A revoked key likewise needs a newer
generation and different key before trust can be restored.

In the browser, open Computers (`/connections/computers`), then **Broker routes → Advanced:
broker setup**, to start the **Station signing key** step. This disclosure stays
closed for ordinary direct-address and pairing use; saved route actions remain
outside it. A fresh browser with no Device cookie can reach the same
setup from the broker invitation entry (hidden from the connect screen for the first release, and reached from the Station page). The operator can run
`npm run --silent connection:key -- inspect --home=<absolute-home-path>` and
send its public JSON report through a separate trusted channel. Compare the
complete SHA-256 JWK thumbprint shown by the browser with the operator before
checking the approval box. A broker invitation, its URL, or its contents cannot
approve this key. The browser records only public trust metadata in its
origin-local trust store. Rotation requires a higher key generation for the
same enrollment; revoked trust stays revoked until a higher-generation key is
independently approved. A different enrollment cannot be reset from this form.

For a shorter independent comparison, the Station operator can also run
`npm run --silent connection:key -- fingerprint --home=<absolute-home-path>`.
It prints the full key ID and an 80-bit, 16-character confirmation code derived
from the Station ID, enrollment, key generation, and public key. Compare both
values through a separate channel. The browser's Station signing-key form now
shows the code alongside the full key ID from the public report; compare both
with the operator before approving. The broker has a bounded pre-grant courier
for a Station-signed, short-lived candidate bound to the selected broker and
one client challenge. The signature proves possession of the included key;
it does not approve the Station. The native verifier checks the signature,
challenge, route, client key, key ID, and confirmation code; the explicit
native approval ceremony stores public trust in the OS keyring but does not
itself select or connect a native relay route. The recipient must compare the code and full key ID through a
separate channel and explicitly record trust in its own trust owner. Courier
delivery does not consume the invitation, enroll a Device, or grant account,
Project, or compute permissions.

After that separate approval, the browser can accept a one-time invitation
link or the operator's private JSON invitation. Enter the Station application
origin separately. For a route that must cross networks, enter the operator's
**TURN server URL**, **TURN username**, and **TURN credential** with the
invitation. The fields are optional for same-network host-candidate testing;
when supplied, all three are required and the browser uses relay-only ICE. The
versioned credentials live in a separate origin-local IndexedDB record bound to
the exact broker, Station enrollment and generation, application origin, and
browser origin. They do not enter the saved Station entry, invitation, broker
grant, account or Device authority. **Forget route** removes that record.
After a route is saved, its **Configure TURN** action can add, replace or clear
these settings without another invitation. Station retires the active browser
peer before changing the credentials, then reconnects the selected route. To
avoid replacing live route settings with an invitation that may fail, an
already-saved route cannot be accepted again; use **Configure TURN** to change
its ICE service.

Then select the saved route. The routing grant stays in browser IndexedDB,
outside the saved Station entry. A selected route uses an encrypted browser
channel for the Station handshake and application requests; a missing grant,
retired key or failed peer connection refuses instead of falling back to direct
HTTP. After selecting the route, **Verify account and
Device** offers a fresh username/password account flow where the Station's
provider supports pending Device enrollment. The Station operator must approve
that Device; only a signed activation completes the account continuation.
Unsupported providers refuse, and Project access remains a separate grant.
If you also have a Project invitation, enter its token in that dialog before
verification. After the operator approves the Device and Station activates its
account session, the browser accepts the invitation through the encrypted
channel; the response must confirm Project membership without granting Device
access. Close the dialog to open the newly permitted Project.
The local/free `--station-ui` acceptance drives this ordinary browser flow on
two distinct HTTPS Origins on one host. It verifies operator key approval,
invitation acceptance, TURN relay selection, fresh account login, explicit
Device approval, Project access, and a published Task through the Station UI;
the unpublished Task remains hidden, and the browser sends no direct Station
`/api` requests after accepting the route. This fixture does not prove Internet
NAT traversal, a second physical machine, or the real two-person journey.
Cookie-session adoption, installed native route selection, and the full account
and revocation matrix remain separate acceptance checks. Browser broker
routes also disable attachment staging uploads, interactive terminal WebSockets
and Nova voice sockets for now: those features still require direct browser
XHR, fetch or WebSocket access, so Station reports them unavailable before
sending attachment bytes, upload grants, terminal input or voice audio.

One broker can serve several Stations, and one Station can be reached through
more than one route. A broker route belongs beneath the Station it reaches; it
is not another Station or a person. A short-lived invitation can enroll one
Device's separate routing grant without sharing the operator's long-lived
broker credential. That grant permits signaling only. The Device must still
approve the Station signing key independently and complete Station account,
Device and Project authorization. The Station operator must explicitly allow
the Device's application Origin; possession of an invitation does not change
that allowlist. See the [local broker lab](local-collaboration-lab.md#separate-self-hosted-broker-and-production-browser-consumer)
for the source-level pilot and its current UI/native limits.

Native Desktop and the CLI share a strict saved-profile file. An older build
that predates broker-route metadata refuses the updated file instead of
discarding fields it does not understand. Update both clients that use the
shared profile root before saving a broker route; [#2404](https://github.com/kontourai/station/issues/2404)
tracks a mixed-version migration. Removing the route in the newer Desktop
removes its metadata without changing the Station or its trust record; other
newer profile fields may still require an updated reader.

## Providers

Saved provider tests and the checks shown on the connection list use fixed
messages for failures. A network error can contain private details. When a
provider supplies only text, Station may only be able to suggest checking
the address and key. The local operator can inspect debug logs for details.

**Customize → Providers** lists every provider in two groups.

- **Subscriptions** are sign-ins an engine owns: Claude Code, Codex and Muse Code. Station
  reads what is left on each account and draws one bar per account. Accounts are never added
  together. The summary shows the account-wide limit with the least remaining
  allowance and its reset time when reported. Limits for individual models and
  features appear on the subscription page. When
  Station cannot read an allowance, the row says so and draws no bar. A subscription row opens
  its own page, where the account is chosen. Only an engine whose sign-in Station verified
  is listed. An engine set to connect through a saved provider's key shares its sign-in check
  with that key, so it is listed only when Station reads its own accounts and finds one signed
  in; a person who cannot read accounts does not see it, and it is not counted. When that read
  fails for any other reason, the page says "Accounts could not be loaded." and "Station could
  not ask <engines> who is signed in." (naming each engine whose read failed) with **Retry**. It
  does not say nothing is signed in, and the count is hidden until the read answers. The Customize list and a
  subscription's own page read these accounts. Home and the Agent overview show
  a weekly percentage only when the provider reports an account-wide week. A
  refresh that fails shows words ("Limits could not be loaded.", "Accounts could not be loaded.") instead of
  the earlier numbers, an account whose sign-in could not be checked reads "Status unavailable",
  and a long account label is cut with an ellipsis.
- **Keys and local models** are providers Station keeps, with one key or one address each:
  "1 key", "localhost · 1 key" or "This computer · no key needed". Station never shows
  accounts under a key. Ollama carries a **Local** tag, and a provider an engine is set to
  connect through, or one added as a proxy, carries a **Proxy** tag. Each row also says which models it offers and what
  uses it (Station, an engine connected through it, or Knowledge's search). A provider that
  needs attention shows the fix as its action, for example **Update key** when the provider
  refused the saved key it uses (the Customize landing card says the same, and Bedrock on AWS
  credentials has no key to update), and a failed or unreachable
  provider's status reads in red. A row with no fix shows a chevron on a computer; a phone taps the
  whole row. A subscription whose engine goes through a proxy says which proxy, and a person who
  cannot manage sign-ins is told they can't see the accounts.

Each provider has a page of its own. Opening a provider row moves focus to the
**Providers** breadcrumb. Browser Back returns focus to the row you opened.
A subscription's page shows each limit the provider reports for each account.
The solid part of a bar shows what remains. The hatched part shows what was
used. The countdown uses the provider’s reset time. A missing or elapsed
reset time does not imply a refill. These percentages describe an allowance
and do not measure tokens or cost.

Station tags the account the engine is using and offers **Use for <engine>**
on another signed-in account when switching is supported. **Check and switch**
sends one test message that may be billed. **Cancel** sends nothing. After a
successful check, the engine uses the new default for chats that start or
restart on this Station, including other people’s chats. Changing the default
doesn’t change an Agent’s pinned account. If you
switch Stations or users during the check, return to the original account
and check the active label before retrying.

**When an account runs out** is **Ask me**
unless you choose **Automatically**, and the page says the engine reports the numbers and
Station does not estimate them. A proxy's page says what is left is not visible to Station and
shows input and output tokens Station's own engine recorded for that proxy in the last 7 days.
**Reported cost** keeps currencies separate and excludes estimates. Coverage is incomplete
because Station can only count receipts that identify the provider. **Not reported** means
there was no measurement. **Not available** means the read failed or the source was stale or offline.
A local provider lists its models with what uses each and the size on disk
Ollama reports, and costs nothing. Only subscriptions show a usage-left bar. When a key provider
needs attention, one notice names the failure and what it stops (**Station chats** always
leads **What uses it**, since any chat that picks one of the provider's models fails with it),
and a rejected or missing key is replaced right there with **Save and check**: the new key is
checked before it is kept, so a refused key leaves the saved one as it was, and a kept key is
confirmed where the notice was. **Replace** on the Connection card opens the same checked form,
never the settings form; a key replaced under **Advanced** is checked the same way, and so is
every other path that would overwrite a key. A model's favourite, order and visibility
for this device are under **Advanced** until their place in Settings is settled.

Station only switches an engine to another account if you turn that on for that engine. It is
off until then, and the Providers page says "switches accounts when one runs out" only on a
subscription whose engine has it on. A provider Station detects on this computer, such as a local
Ollama server, is offered above the groups until you add it.

## Local first: Ollama (no credentials)

This is the easiest path and needs no cloud account, API key, or AWS setup.

### 1. Install Ollama

Download and install from [ollama.com](https://ollama.com). Ollama runs a local model server on `http://localhost:11434`.

### 2. Pull a model

```bash
ollama pull llama3.1
# or
ollama pull qwen2.5
```

Choose a model that fits the host's resources and the work you intend to run.
Station uses Ollama's OpenAI-compatible chat endpoint. A model appearing in the
catalog does not prove tool support: Station separately asks Ollama for that
capability when building its model inventory, and leaves it unknown if the
lookup fails or times out.

### 3. Let Station suggest it

If Station finds Ollama at `http://localhost:11434`, it can show it as a detected suggestion.
Detection is read-only: it does not create a connection or read credentials.

If Ollama was not running when you opened Customize, start it and return to add or verify the
connection in the next section.

### 4. Add or verify an Ollama connection in the UI

1. Open **Customize**.
2. Under **Providers**, select **Add provider** and choose Ollama under **Run your own**. Its default server URL is `http://localhost:11434`, shown for you to change, and nothing is saved until Station reaches it.
3. The connection lists the models Ollama has pulled. If a model you expect is missing, run `ollama pull <model>` and refresh.

### 5. Pick a model

When editing a Station agent, choose your Ollama model from the agent's model picker. Models you have pulled appear there once the Ollama connection is verified.

---

## Add an engine

Codex, Claude Code, OpenCode, Kiro, and similar agent apps are Engines. Use
**Customize → Engines → Add engine** to add one.

**Customize → Engines** groups what Station has by what can run now. **What can run now**
lists engines with a verified sign-in and Station's own engine when a provider passed its
check. While Station waits for an answer, the row shows **Checking…** in the group where
the engine would appear if ready. Engines with no sign-in check have their own group,
**Installed, sign-in not checked**. **Needs attention** gives the
observed reason with **See why** and the step that helps: **Sign in** when the engine refuses
or lacks its sign-in, **Connect again** when Station can't reach it, and **Check again** when its last check
failed or its answer was unclear. **Connect again** sends nothing; **Check again** sends one short message, which can cost a little,
and every place with that button says so beside it.
**Sign in** opens the sign-in right there. **Off** holds engines you turned off or your
organization does not allow. **Found on this computer** lists engines Station detected but you
have not added, with **Add**. A line under the first group says what new chats start on.

Station shows its agents before their engines have answered. Until then an agent reads
**Checking…**, or **No answer yet** once its engine stayed silent for twelve seconds. Neither
means unavailable: you can start it, and Station finishes the check first. It asks a silent
engine again by itself. With no default saved and several engines, a new chat waits for
their answers before it takes one or asks you. Engines and providers say the same on
their own pages, where a healthy one will stand. One that stays silent is under **Needs
attention** with **Connect again**, which asks it anew and sends no message.

Station knows these engines by name. A detected engine is one whose command is
on this computer's `PATH`; detection does not mean it is signed in or ready.

Detecting an engine never starts it. Listing engines (Customize → Engines, the
engine pages, Home's found engines and the connections APIs) finds an engine's
command on `PATH` and reads its local sign-in. Listing skips version, sign-in,
model list and quota commands. Station starts an
engine's program only for an engine that is added and turned on, and only when
the work needs it (a model list, a chat turn, a sign-in). An engine that is
turned off, or that you have not added, shows whether Station found it and
what Station could read from local credentials without starting the engine.
Station can read Claude Code and Codex sign-ins from the macOS Keychain and
uses credential files for file-backed sign-ins. A command engine Station
signs in shows its Station sign-in or the last recorded status, with its
date when that is not from today. If a credential read fails, the sign-in
shows "Not checked." Turn the engine on and choose **Check again** to check
it once. This optional row adds no sign-in step. On other platforms, a Codex
login kept only in the system keyring shows "Signed out" while the engine is
off; turning it on asks Codex itself.

Station does not ask an engine that is off for its allowance, even for an account that
opted into **Show allowance from the provider**: the page says "Station reads this once
the engine is turned on." and **Refresh** reads nothing.

The engine page says that the engine is off instead of looking broken. Its model
list reads "Listed when on", "Not read while off" and "Not listed while this
engine is off.", and **Refresh models** is disabled with "Turn this engine on to
list its models." The reason beneath reads "Station lists this engine's models
once it is turned on." for an added engine, and "Station lists this engine's
models once it is added and turned on." for one that is not added. Its Accounts
and saved sign-in profiles read the same files and say "Turn this engine on to
sign in." instead of offering a sign-in.

Turning an engine off starts nothing either: Station reads the connection as it
will be after the save. A turned-off command engine is not started at boot, on
a registry reload or by the periodic check, and opening its page does not check
it; **Check again** does. The same holds for a sign-in that finished earlier: its
page runs no check and reconnects nothing until the engine is turned on. Its
**Sign-in** panel keeps what it knows but disables **Sign in** and saving a key,
and says "Turn this engine on to sign in or save a key."; an installer offers no
install ("Turn this engine on to install it on" followed by the Station
computer’s name) while what the last one printed stays readable. Looking up a turned-off engine's
program on disk starts no login shell of its own: it searches the `PATH`
Station already holds, including a login-shell `PATH` an earlier lookup
captured.

| Engine | Command Station looks for | How Station runs it |
| --- | --- | --- |
| Claude Code | `claude` | Native adapter; startup can adopt it |
| Codex | `codex` | Native adapter; startup can adopt it |
| Muse | `muse` | Native adapter; startup can adopt it |
| Kiro CLI | `kiro-cli acp` | Agent Client Protocol |
| Cursor | `cursor-agent acp` | Agent Client Protocol |
| OpenCode | `opencode acp` | Agent Client Protocol |
| Goose | `goose acp` | Agent Client Protocol |
| Qwen Code | `qwen --acp` | Agent Client Protocol |
| GitHub Copilot | `copilot --acp` | Agent Client Protocol |
| GitHub Copilot (SDK) | `copilot` | Native adapter through the Copilot SDK on personal Stations, adopted at startup |
| Grok Build | `grok agent stdio` | Agent Client Protocol |
| Mistral Vibe | `vibe-acp` | Agent Client Protocol |
| Google Antigravity | `agy acp --process-per-session` | Agent Client Protocol; needs Antigravity CLI 1.5.0 or later, and Station names an older install and says to run `agy update` |
| Gemini CLI | `gemini --acp` | Agent Client Protocol. Since June 18, 2026 Google serves Gemini CLI only to paid Gemini API keys and Gemini Code Assist Standard or Enterprise. Sign in with Google (Station shows Gemini CLI's terms beside it) or save a `GEMINI_API_KEY`. Gemini CLI uses its saved sign-in first and the key only when none is saved |
| Factory Droid | `droid exec --output-format acp-daemon` | Agent Client Protocol |
| Hermes Agent | `hermes acp` | Agent Client Protocol |
| pi | `pi-acp` | Agent Client Protocol through the community `pi-acp` bridge, which does not pass Station tool servers and has no model switching |
| Cline | `cline --acp` | Agent Client Protocol |
| Devin | `devin acp` | Agent Client Protocol |
| Kimi Code | `kimi acp` | Agent Client Protocol |
| Kilo | `kilo acp` | Agent Client Protocol |
| Junie | `junie --acp=true` | Agent Client Protocol |
| Auggie | `auggie --acp` | Agent Client Protocol; it lists no sign-in methods, so sign in with `auggie login` or save its session JSON as a key (see [Sign an engine in](#sign-an-engine-in)) |

The native engines come from
[startup adoption](../../src-server/runtime/bootstrap/native-engine-adoption.ts)
and the Agent Client Protocol entries from the built-in catalogue in
[builtin-acp-engines.ts](../../src-server/providers/llm/builtin-acp-engines.ts). Cursor
is looked up only as `cursor-agent`: its installer also links a bare `agent`,
which other CLIs install too. Any other command
that speaks the Agent Client Protocol can be added with the custom option. The
public [Supported engines](../user/engines.md) page lists the same engines for
readers of the docs site; `npm run docs:engines:check`
([source](../../scripts/supported-engines-doc-check.mjs)) fails when that page
and this catalogue disagree. What
each engine can receive from Station (system prompt, tools, skills, images) is
recorded per engine in the
[engine capability matrix](../../packages/contracts/src/engine-capability-matrix.ts);
the [ACP guide](acp.md) covers protocol details.

The Agent `maxSteps` field limits model steps on Station’s VoltAgent runtime.
Strands and external engines use their own limits. The Agent editor presents
this scope next to the step limit.

OpenCode is still added and saved as an Agent Client Protocol engine. New
chats on it run on Station's `opencode` engine instead (the **OpenCode native
engine** Feature Preview graduated on 2026-12-21). That
engine drives OpenCode 2 through its own local server (`opencode serve`) when
Station has verified that version's API, and over the Agent Client Protocol
otherwise. A chat keeps the engine it started with. The connection's engine
reads `opencode` only while the preview is on. OpenCode 2.x supports host
Never ask on both transports. Native chats can change models between turns;
ACP fallback needs a new chat for another model. See
[the decision](../decisions/opencode-native-transport.md).

An engine Station did not find reads **Not installed**. Choose **Set up** to see the
vendor's install command for the operating system Station runs on, with a copy
button and a link to the install guide, and **Check again** repeats the lookup
after you install it. Every Check again reads the path again, however recently
Station last did, so an install finished a moment ago is searched. On macOS and Linux that re-reads your login shell's `PATH`
so a directory the installer added there is searched too; on Windows it re-reads
the saved user and machine `Path` (the machine `Path` must be readable and name a folder, and the user `Path` must be readable or simply not set, or the look is not made), and also looks in `%USERPROFILE%\.local\bin`
and in your npm prefix's folder. A paired device needs permission to operate
Station for that re-read; without it, the card says so and shows what Station
last found. After the re-read, Check again uses what that one look saw, which the
re-check itself reports, not the status Station kept for up to a minute, so an
engine installed a moment ago is not reported missing from before the install.
When no look could be made (it ran out of time, including waiting behind another check, failed, could not read the path again in full, was already running, or
the host is older and reports none), the card says Station couldn’t check this
install and offers Try again; it never says the engine was not found. When Station
itself cannot read its saved engine settings (two earlier reads have been stuck
past their ceiling and are still pending), the card says Station couldn’t read its
engine settings and to restart Station if this keeps happening, and still offers
Try again; a single stalled read mends itself on a later Check again, and so does
the pair once either one settles. The standard install hint offers a copyable command.

A supported installer, including the ones for Claude Code and Codex on their
engine pages, can run in a reviewed terminal after the person confirms the exact
command. Station offers that install only when its lookup finished and found the
program missing. If the program is found but does not start when Station checks
it, the page says so and offers **Check again** and the install guide, not a new
install. Only the Station operator can start, watch or stop an installer, from
the Station computer or one of the operator’s own paired devices with
permission to operate chats and run and view terminals. Station
checks the credential each request carries, not who is at the keyboard, so a
program holding the operator’s credential can do the same. Agents, Station
Control and automations can read setup and open this page, but never start an
installer. Anyone else sees no installer. A catalogue engine’s page still shows its
install command to copy; the Claude Code and Codex pages show nothing about
installing.

Some built-in engines carry launch settings that Station sets when it starts
them, such as `GOOSE_DISABLE_KEYRING=1` for Goose (its keychain lookup can hang
without a terminal) and the auto-update switches for Factory Droid and Auggie. A value
already set in the environment Station launches with wins. Only Station's own
catalogue sets them, and only engine-scoped names; they never carry
credentials. A custom connection running the same program, even by full path,
gets the same settings.

Add an engine opens a focused page with one search field and these groups: saved engines that are **Not connected yet**;
**Found on this computer**, the engines Station detected, each one click from **Add** (the engine's own page opens
once it is added); **Install one**, six engines Station can install, with **Show N more** for the rest and, folded in
with them, **From the public registry** (the count says how many of them cannot run here, and each says why);
and **Your own**, a custom command. Search by name or command (for example, **Antigravity** or `agy`).
On **Engines**, the **Not set up** group lists missing programs and setup still needed on
engines Station adopted. **Install** or **Sign in** opens the engine's page. Use the row's
switch to turn any added engine on or off where policy permits.

A line at the foot names the engines already added, with a link back to Engines. Setup stays on this page, at the same width as Add provider, and each step names the engine
once, in the page header, with its one sentence under it; **Done** returns to Engines with the new engine selected.
A deep link to one entry (`/customize/engines/new/<id>`, or `custom`)
opens on that entry's first step.

1. Choose an engine to install. An engine that is **Not installed** shows the same step
   whether it is a command engine or a native app such as Claude Code: **Install on** the
   computer Station runs on, which asks first and shows the exact command, then **Check again**
   for an engine installed another way. Where Station cannot run the installer from this
   device, the step says to install it yourself and check again. Nothing is saved until Station
   finds the engine, and it can be connected once it does, or through the custom option. A public
   registry listing is reviewed first: Station shows exactly what it would run.
2. Confirm a new catalogue engine with **Connect** (or **Add** for a native
   app) after reviewing what connecting changes. Choosing a saved engine that
   is **Not connected yet** starts its retry directly. For custom setup, enter
   a name and command instead. Command arguments, working directory, and other
   raw setup details stay under **Advanced**.
3. Stay on the page while Station shows **Checking**. An
   engine that is starting for the first time can take up to a minute; the
   page says so and keeps checking. If it has not finished after about 90
   seconds, it stops waiting; Station keeps checking the engine while
   it runs. Station does not check it at startup after a restart; use its
   **Connect again** (or add it again) if it was not ready by then.
4. Read the readiness result. When Claude Code or Codex needs its default
   account, choose **Sign in** here. Cancel to return to the result without
   adding the engine again. For a named account, Station opens the engine page.
   For a proxy or custom environment, choose **Finish setup** to open that page.
   If the engine is **Slow to answer**,
   wait for the next background check or choose **Connect again**. A failed check
   gives the phase and reason. Use **Connect again** after fixing the cause, or
   **Edit setup** for a custom engine. On a saved engine that
   isn't connected yet, **Troubleshoot** asks the Station Assistant about the
   failure. The engine's Agent is added only once its check succeeds.
5. When it is **Ready**, **Start a chat with** the engine opens New chat with
   its Agent selected. A Project-owned Agent uses its own Project; otherwise
   New chat uses the dock's current Project, or no Project when none is open.
   Choose **Done** to finish without opening a chat.

An engine's page names the engine once, in the page header. The way back to Engines is in the top bar on a computer and above the name on a phone.
The main column holds **Runs through**, the account and its **Activity**, **Sign-in**,
installation, **Models**, **Knowledge and docs**, **About** and **Advanced**, where applicable.
The aside shows **Details**, including **Used by**, and what happens when an account runs out.
**Details** shows **Default for** when something starts on the engine: **New chats** when
the Station's default for new chats runs on it, then each Project whose default Agent (set in
the Project's settings) runs on it, for example "New chats · Acme Web". Archived Projects are
not listed. **About**, **Advanced**, **Allowance history**, its **View observations**, **What the installer printed** and
the recovery details open and close with one toggle. A broken program path opens
**Advanced** by default. **Details** names the computer the
sign-in is on by its own name; with no name it says "this computer" only on that computer itself. An engine that
is off adds no account and polls no sign-in.
An engine Station can't reach offers **Connect again** in the page header, which sends nothing. One whose last check
failed offers **Check again**, which sends one short message at once. An engine the managed policy refuses
(**Not allowed**) has no repair. A Ready engine offers **Check connection** there instead, which
asks first because it sends one short message. When the engine answers, one line at the top of the page says so.
When it doesn't, the page says why in one sentence and opens the part that sentence names, **Models** or **Advanced**.
An engine that answers with something other than what was asked reads **Unclear answer**: it can be used, and
**Details** shows what it said. Station shows that text only right after a check and doesn't save it.
A Ready engine's header also offers **New chat**, which opens New chat with the engine's Agent selected, the
same way **Start a chat with** does after Add engine. It sends nothing. An off, failing or refused engine has no
**New chat**.
An engine whose first check never succeeded is saved but has no Agent yet; it
is listed under **Needs attention** on the Engines page and at the top of Add engine as **Not connected
yet**, and its page names it with a **Not connected** state beside its name, says why in a callout above a titled
**Sign-in** section, and offers **Connect again**. When it only wants a sign-in, both say **Sign in required** and
offer **Sign in**; it connects by itself afterwards. The page also offers
**Remove engine** under **Manage**, and, for a custom engine, **Edit setup**. It is not counted as one of your engines until a check
succeeds. A command engine's page also opens its **Connection details**: what
it reported when it connected and the tool servers Station passes to it.
The **Models** section shows the catalog, its source and **Refresh**. The default model
saves on selection. In **Advanced**, the name saves on blur or Enter, and skills and
app-home settings save when changed.

The header's **Manage** menu turns the engine on or off. **Use for new chats** sets
the default through its Agent. **Remove engine** disconnects it and removes its
saved settings and Station sign-in bindings. Existing chats stay readable. Station's
own engine, plugin-owned engines and managed-locked engines have no Remove action.
Station remembers a native engine's removal. Add it from **Engines** to bring it back.
An engine whose ID is `acp` may still hold a default model that an earlier version saved under the global ACP setting. The first saved change, a rename included, moves that model to the engine's own settings and removes it from the global one, which keeps its on/off switch and every other field. Every later saved change removes a model left on the global setting too, and keeps the engine's own model as it is, so a config write that drops the engine's own settings cannot bring the old model back. Nothing is left behind, so a model you clear stays cleared, even after a config write that sends the settings back unchanged, and an engine added later under the same ID starts with none.
If the engine refuses a settings change because it saves through a different route,
**Nothing was saved** offers **Reload** to reread the engine before you try again.
On the Add engine page, **Add** beside an engine opens its setup. Review what
adding it changes, then confirm. Station adds the engine, checks it and shows
the result. If the engine is ready, you can start a chat. If it needs a sign-in,
Station offers **Sign in** where it can open the sign-in described in
[Sign an engine in](#sign-an-engine-in). Otherwise **Finish setup** opens the
engine's page. **Done** leaves the rest for later.

At startup, Station adopts Claude Code, Codex and Muse only when it finds
the program and can read a signed-in state from local credentials. On macOS,
Station can read Claude Code's Keychain login and Codex's direct Keychain
store when its config selects `keyring` or `auto`. These reads leave the
engine programs stopped. Station creates the engine and its default Agent and
records that Station added it. Unfinished setup on an adopted engine stays
quiet. Failed checks, runtime sign-in rejections, and other recorded failures
still need attention.

An installed engine that Station did not adopt appears under **Found on this
computer** on Home and Engines. Choose **Add** to bring it into Station.
On a personal Station
it also registers the GitHub Copilot (SDK) engine when `copilot` is on `PATH`,
before its first sign-in check. That engine runs your own Copilot
CLI and its sign-in, and is separate from the ACP `copilot`
connection; see [the decision](../decisions/copilot-sdk-engine.md) for what it
binds and what it does not. Automatic adoption respects an engine's recorded
removal and refuses an identity already bound to another connection.
During shutdown, adoption stops waiting for a
contended registry or Agent lock. Committed connections stay registered, and
the next startup can create any default Agent whose write was interrupted.
See [startup adoption](../../src-server/runtime/bootstrap/native-engine-adoption.ts)
and the [Agent registry](../../src-server/domain/agent-registry.ts).
The UI names the concrete engine, such as
OpenCode or Kiro, rather than exposing its transport as a user category.

Saved command connections that match a built-in launch appear under their
existing IDs with the built-in marks. For example, a saved Antigravity
connection called `agy` satisfies the Antigravity catalog card.

To remove a saved ACP engine, open its management menu and choose **Remove
engine**. On a phone, swipe the row to reveal **Remove** and then confirm.
The dialog lists affected Agents when Station has their bindings. Removing
the connection clears its saved setup and Station credentials. Existing
conversations are readable. Use **Continue with another agent** to resume
the conversation with a connected engine.

A new Station's Home lists the detected, not-yet-connected local Engine subset, each with
**Add**. Choosing it explicitly connects the Engine and creates its default
Agent binding, and opens its sign-in when it needs one; a detected engine is only a suggestion until then. That
discovery action is separate from the automatic startup adoption above.
Catalogue engines Station did not find are not listed on Home. The Add engine
catalogue shows each with its install command and **Check again**.

For the built-in Claude Code Engine, Station chooses between the `claude` executable it finds
installed on your machine and the Claude Code bundled with the Claude Agent SDK:

- The installed executable runs when it reports a version that is not older than the bundled one.
- The bundled copy runs when the installed executable is older.
- The bundled copy also runs when the installed executable does not report a version — Station
  cannot confirm that such a copy runs at all, let alone that it is current.
- The installed executable runs when Station cannot read the bundled version, so an unreadable
  Agent SDK never silently downgrades a working installation.
- On a machine whose [managed policy](managed-policy.md#pinned-launch-fields) pins `binaryPath`
  for Claude with `locked: true`, Station runs that program and never the bundled copy; if it
  cannot, chats are refused. An unlocked pin is used only when the connection sets no program of
  its own.

The Engine's readiness detail names the executable Station will launch and whichever versions it
was able to read.

On a personal Station, Claude Code, Codex and ACP run a chat turn only when
the Station owner both asks and owns the chat. When others can read a Claude
session's answers, Station excludes the owner's personal instructions, skills,
subagents and automatic memory. Settings and hooks still apply.

A Claude session loads the repository's `AGENTS.md` files as well as its `CLAUDE.md` files.
On its own, Claude Code loads `AGENTS.md` only in a project that has no `CLAUDE.md`. For each
session, Station sets Claude Code's `instructionFiles` option for its built-in `agents-md`
plugin to `claude-md-and-agents-md`
([source](../../src-server/providers/adapters/claude-instruction-files.ts)). Claude Code then
loads each `AGENTS.md` wherever it would load a `CLAUDE.md`, at the root and in nested folders,
in the same way. It does not load an `AGENTS.md` twice when a `CLAUDE.md` imports it
(`@AGENTS.md`) or links to it. Station reads no instruction file itself.

Station sets the option only for the session, as a `--settings` value, and never writes your
settings. It leaves the option out when any settings file it can read already sets
`instructionFiles`, or its older name `projectInstructions`, under
`pluginConfigs["agents-md@builtin"].options`. It reads `settings.json` in the session's Claude
configuration directory, resolving a relative `CLAUDE_CONFIG_DIR` against the session's working
folder as Claude Code does. It also reads this machine's `managed-settings.json` and the drop-ins
in `managed-settings.d` that Claude Code reads (files whose names end in `.json` and do not start
with a dot), in Claude Code's managed settings folder
(`/Library/Application Support/ClaudeCode` on macOS, `/etc/claude-code` on Linux,
`C:\Program Files\ClaudeCode` on Windows). It also leaves the option out when it cannot read
one of those files as a regular JSON file of at most 1 MiB, or when `managed-settings.d` holds
more than 256 such drop-ins. Then Claude Code's own setting applies.

Managed settings that your organization delivers by MDM (a macOS configuration profile or the
Windows policy registry) or from the server are not files Station can read. An
`instructionFiles` value set there still takes precedence over the session's option. A
`projectInstructions` value set only there does not, because Claude Code reads that older name
only while `instructionFiles` is unset or at its default. Claude Code reports that older name as
honoured only for now and asks for `instructionFiles` in its place, so set `instructionFiles` to
keep a managed choice. A Claude Code version without the option ignores it and loads `CLAUDE.md`
alone.

### Engines from the public registry

Below Station's own engines, **Add engine** lists the engines in the
[public agent registry](https://github.com/agentclientprotocol/registry) under
**From the public registry**. Their publishers list them there, not Station.
Each card shows the publisher, the version the registry lists, and whether it
can connect on this computer:

- **Found** or **Not installed**: Station has reviewed this listing against
  the publisher's own documentation, and the registry has a build for this
  computer's operating system and processor. Connecting runs only the program
  Station reviewed (`stakpak`), which you installed yourself and Station finds
  on `PATH`, with the reviewed arguments (`acp`), and only after the confirm
  step, which links to the publisher's site and source under **About this
  listing**. Station never downloads the program; the registry's download
  links are not used.
- **Unavailable**: the row shows only the reason, and stays in the list. Most
  listings read **Not yet reviewed by Station**. Others have no build for this
  computer, run only from a package (`npx` or `uvx`) that Station would have to
  download and run, or name a different program or arguments than Station
  reviewed. You can install such an engine yourself and add it as a custom
  engine. Listings for engines Station connects directly, such as Claude Code
  and Codex, point to those engines instead.

**About this listing**, on the confirm step, shows what the registry lists: its
id, how it is distributed, its builds and packages, the command connecting
would run, and links to the engine's website and source. It is closed until you
open it, and the confirm step shows it for every registry engine, installed or
not, after the publisher, version and any settings the registry recommends.
Station does not apply those settings: the registry is not Station's own
catalogue, and an environment variable can change what a program runs.

On a machine whose [managed policy](managed-policy.md#capability-switches)
sets `limits.registries.acpRegistryInstalls: false`, connecting an engine from
the public registry is refused with the policy's message. Station's own engines
are unaffected.

Choosing a listing opens the confirm step, which shows the exact command line
(an argument with a space, or an empty one, is shown in quotes), publisher and
version before anything is saved. Adding a registry engine is
choosing a command, so a paired device needs the operator's `coding:exec`
grant. If the registry changed the command between the confirm step and the
add, Station saves nothing and asks you to review it again. An added registry
engine goes through the same check and Agent setup as any engine; being listed
does not mean it is signed in, or that Station's tools, approvals, model
choice or remote use work with it.

An engine that is also one of Station's own, such as Goose or Cursor, is listed
once, as Station's card. The registry adds only its version and publisher to
that card, never its command, arguments, settings or install instructions.

When the registry later lists a new version or command for an engine you
added from it, the engine's page says **Update listed**. Station does not
change the saved connection; update the program yourself. Changing the
connection's command yourself ends the comparison.

Station downloads the registry index when the catalogue is read and its copy
is more than a day old, or when you choose **Check registry**, and keeps the
last good copy under its home folder. That line sits under **From the public
registry**, after the list, once you choose **Show N more**. Without a network
it lists that copy and says **Offline copy**. If reading the registry fails,
the line says so. An index that is too large or malformed is refused whole
and the saved copy stays; a single malformed listing is left out. Set
`STATION_PUBLIC_AGENT_REGISTRY=off` (or `0`, `false`, `no`) to stop Station
reading the registry. Registry engines are offered only here, never in **Add
provider**.

## Sign an engine in

An engine Station runs as a command keeps its own sign-in on the computer
Station runs on. Its engine page has a **Sign-in** panel, and a chat the engine
refused because it needs a sign-in offers **Sign in**, which opens that page.

**Status.** The panel reads **Signed in**, **Signed out**, **Not signed in** or **Not checked**
depending on what Station knows about the engine:

- The engine's own status command, for the engines whose vendor documents what
  it prints, including Kiro CLI (`kiro-cli whoami`), Grok Build (`grok models`) and Cursor
  (`cursor-agent status --format json`). Station runs it without a shell,
  stops it after 8 seconds or 64 KB of output, and reuses the answer for a
  minute. Choose **Refresh** for a shared CLI login or **Check again** for
  other engines to run it now. An exit code alone never reads as signed in. With a key for the engine present, a "signed out" answer reads as not
  checked, because no vendor documents the status command reading the key.
  Only this check feeds the engine's readiness: signed out is a required
  prerequisite, and an inconclusive check is optional.
- What the engine said: a chat or a check it refused with "Authentication
  required" reads as **Not signed in** until a later chat gets an answer, and a
  sign-in started here that finished reads as **Signed in**. Neither changes
  readiness. These observations belong to the command and arguments that
  produced them; changing the invocation or removing the connection forgets
  them. A status check already running at that point cannot restore its old
  answer.
- Otherwise **Not checked**, and the panel says the engine has no check
  Station can run.

**Ways to sign in.** Station asks the engine which sign-in methods it offers
(a short-lived start of the engine that tells it Station can run a terminal
sign-in) and lists them, minus any the catalogue hides (Factory Droid's
API-key method, which the key field replaces):

- A *terminal* method (for example pi's) runs the engine's own command, with
  its configured arguments plus the arguments the engine named, in a terminal
  on the computer Station runs on; the panel shows that terminal. The engine's
  exit code decides the result. Nothing the browser sends is run: the browser
  names only the method.
- Any other method asks the engine to sign itself in. It may open a browser on
  that computer; links it prints are shown with **Open link**, and Station never
  opens them itself. Station gives up after five minutes (a terminal sign-in
  after 15).

**Changing the login for Kiro CLI or Grok Build.** Station checks the
installed program’s help for the commands and flags it supports. For these
actions it runs the program with the login or logout arguments alone.
On the Station computer, the owner can choose **Sign out** in the engine’s
**Sign-in** panel if the installed Kiro CLI or Grok Build supports it. Check
the program named in the question before confirming. This signs out every
program on that computer that uses the same login. Both Kiro CLI connections
share one login. Kiro (KAS, no CLI) keeps its own.

Station checks the login before and after the command. While the action runs,
the panel says **Checking…** and hides the sign-in and sign-out buttons.
As soon as the engine confirms the change, the panel shows the result.
Once the panel says
**Signed out**, choose a sign-in method. If Kiro CLI supports social sign-in
with a device code, choose **Sign in with Google** or **Sign in with GitHub**
and follow the instructions in the terminal.

**Keys.** For engines that read a key from the environment (for example
`FACTORY_API_KEY`, `CURSOR_API_KEY`, `WINDSURF_API_KEY`,
`AUGMENT_SESSION_AUTH`), the panel has a field per variable. Station stores
the value in its engine credential store (`security/engine-credentials.json`
under the Station home, readable only by its owner), never in
`config/acp.json`, never in logs, and never sends it back; the panel shows
only that it is saved. The value is added to that one connection's engine
processes, overriding the same variable in Station's own environment.
Removing the connection attempts to remove its keys. Station logs a warning
if that cleanup fails; the connection removal still completes. While the
machine's [managed policy](managed-policy.md#engines) does not allow the
engine, its keys are not read, the panel's view and a new key are refused,
and removing a key still works.

**Who may sign in.** Reading the panel needs read access; **Check again**
needs permission to operate Station. Starting or cancelling a sign-in and
saving or removing a key need `engine:login` on a paired device. A terminal
sign-in runs a command on the computer Station runs on, so a paired device
also needs `coding:exec` and `terminal:operate`; without them the panel says to
sign in on that computer. The operator in person needs no grant.

**Subscription logins.** Where a method can use a subscription whose provider
restricts using it in other tools (pi's and Hermes' setup can use a Claude
subscription), the panel shows a short note and a link to the provider's
terms. It does not stop the sign-in. Station never reads, copies or passes on
an engine's own credentials (see
[ADR 0013](../adr/0013-bind-agent-extensions-to-the-declared-mechanism-not-method-names.md)).

Live sign-in against real vendor accounts has not been verified; the flows are
tested against stand-in engines and simulated terminal exits.

### Sign in to Kiro without kiro-cli

Station lists three Kiro engines:

| Engine | Runs | Who keeps the sign-in |
|---|---|---|
| **Kiro CLI** | `kiro-cli acp --agent-engine v2` | kiro-cli (`kiro-cli login`) |
| **Kiro (KAS)** | `kiro-cli acp --agent-engine v3 --auth-method cli` | kiro-cli (`kiro-cli login`) |
| **Kiro (KAS, no CLI)** | Kiro's agent service, installed by Station | Station |

Both kiro-cli engines read their status from `kiro-cli whoami`, since it is
the one login they share, and run with `KIRO_CLI_CLIENT_APPLICATION=station`.
A saved `kiro` connection keeps its own arguments.

**Kiro (KAS, no CLI)** needs neither kiro-cli nor a login on the computer:

1. **Install.** Its Sign-in panel has **Install**, which says what is
   downloaded. Station fetches the pinned manifest for Kiro's agent service
   (`@kiro/agent` 0.66.104) and refuses it unless its sha256 matches the pin
   recorded in Station, before fetching anything else. It then downloads the
   engine and the Node runtime the manifest names for this computer, checks
   each one's size and sha256, refuses any archive entry with an absolute
   path, a `..` segment, a link out of the archive, or a path or link target
   that passes through another link in the archive (a link target may still
   use `..` inside the archive, as the Node runtime's `bin/npm` does), checks
   the unpacked files again, and installs them read-only under
   `<Station home>/engines/kiro-kas/0.66.104/`. A download that cannot be
   written (a full disk, an unwritable directory) fails the install and
   leaves nothing staged. Nothing updates on its own: a new version arrives
   with a Station release. `station home backup` and update rollback skip
   `engines/`, because each pinned version can be downloaded again. Until it
   is installed, a chat and the engine's
   **Not connected yet** card say "Kiro (KAS, no CLI) isn't installed yet".
   Installing needs permission to operate Station on a paired device.
   Until you sign in, a chat on this engine is held with **Sign in to Kiro
   (KAS, no CLI) from its sign-in panel in Customize › Engines**, and the engines
   list shows it as **Sign in required** even though the engine answers its
   handshake. If Station cannot read that readiness, the row says it could
   not verify the engine; other engines still list. Station's readiness reads the installed
   runtime, not `PATH`. Removing the connection during a sign-in cancels it,
   and nothing it was finishing is kept.
2. **Sign in.** Choose **AWS Builder ID**, **IAM Identity Center** with
   your company's start URL (`https://your-company.awsapps.com/start`) and
   region, or **Google or GitHub**.
   - Builder ID and Identity Center show a code and a link; open the link on
     any device, enter the code and approve. Station registers its own AWS
     sign-in client. For Identity Center, Station looks up the Kiro profile
     the account may use.
   - **Google or GitHub** opens Kiro's sign-in page, where you pick the
     provider. The page sends the browser back to `http://localhost:<port>`
     on the computer Station runs on, so it is offered only when your browser
     is on that computer. Station decides from the request, as it does for
     the operator's own browser: a loopback request that addressed loopback,
     directly or through Station's UI proxy, counts; a forwarded, tailnet or
     off-machine request does not, and the panel then says so and offers the
     other two. A tunnel that re-dials loopback without forwarding headers
     (an SSH forward) looks local, and its sign-in times out. Station listens on
     `127.0.0.1` and `::1` for one answer, on the first of the ten ports Kiro
     accepts (3128, 4649, 6588, 8008, 9091, 49153, 50153, 51153, 52153,
     53153) that no other program holds on either address, so the browser's
     `localhost` cannot reach another program. Only a request carrying this
     attempt's state can end it, and it must come to Kiro's callback path;
     any other request gets a 404 and the wait goes on. Station stops
     listening once it has an answer, after five minutes, when you cancel, or
     if the listening socket fails. It then exchanges the code (PKCE) at
     Kiro's sign-in service and refreshes there. Station sends its own
     User-Agent and no client id; the `redirect_from=kirocli` it puts on the
     sign-in link is the portal's own parameter for this loopback flow. When
     every port is in use, nothing comes back in time, or Kiro turns the
     sign-in down, the panel says which.
3. **Use it.** When the engine asks for a token, Station gives it the access
   token and its expiry, never the refresh token, refreshing the token first
   when fewer than three minutes are left. Requests for one connection share
   one refresh, even across Station processes, and each request to AWS gives
   up after 15 seconds. At most 30 issues an hour per connection may refresh
   or hand out a new token; handing the engine the token it already has again
   (every availability check and restart asks once) is not counted.
   The sign-in is kept per connection, not per credential profile: a chat
   started with another credential profile on this engine is refused.

Station keeps this sign-in in `security/engine-host-auth.json` under the
Station home (readable only by its owner), separate from engine keys, and
records each sign-in, sign-out, issue and refusal without any value in
`security/engine-host-auth-audit.jsonl`. The panel reads **Signed in**
from that store without starting the engine, and does not repeat that the
engine keeps its own sign-in on the computer. If Kiro stops accepting the
saved sign-in, the panel says to sign in again. **Sign out** removes it.
Removing the connection removes its sign-in and the MCP sign-ins the engine
asked Station to keep (`_kiro/secret/*`). A [managed policy](managed-policy.md#engines)
can turn this off with `limits.engines.engineHostAuth: "off"`.

Starting, reading or cancelling the sign-in and signing out need
`engine:login`, like any engine sign-in. Station only answers an engine's
token request for a built-in engine launched with the arguments that make it
ask; a custom command running the same program gets no token (see
[the decision](../decisions/engine-credential-provider.md)).

A real install was run on 2026-11-13 (macOS, Apple silicon): about 55 MB
downloaded (the engine and the Node runtime), both matching the pinned
manifest, installed read-only, and the engine answered `initialize`. Not
verified: a real Kiro sign-in with any identity, including whether Kiro's
sign-in service accepts Station's User-Agent for Google or GitHub. Sign-in is
tested against local stand-ins for AWS sign-in and Kiro's portal and service.

---

## Route an engine through a model proxy

A hub or proxy such as CLIProxyAPI or LiteLLM can serve several models at one
address. You can save more than one hub.

1. In **Engines**, open Claude Code or Codex. Under **Runs through**, choose
   **Add a hub or proxy**. This link is available to the Station operator when
   the engine is on and its route is unmanaged. You can also open **Providers →
   Add provider → Hub or proxy**.
2. Give the hub a name, address and key. Station opens the address, so
   `localhost` means Station’s computer. Choose **Check and add**. Station
   detects the supported formats unless you specify one under **Advanced**.
3. Under **What can use it**, the engine you started from comes first.
   **Format supported** means the address answered that engine's format check.
   Choose **Route Claude Code here** or **Route Codex here**. Review the
   effect on every chat for that engine, including open chats. Confirming
   clears the engine's saved environment variables, config folder setting
   and default model. **Cancel** keeps the current route and settings.
4. Look for **In use**. Choose **Back to Claude Code** or **Back to Codex**
   to see the hub's name and address. **Providers** also shows each hub's
   address and port.

If Station saves the hub but cannot confirm the connection, choose **Open
provider** and **Retry check**. Routing stays unavailable until the check
passes. If the address or key changes, Station discards the previous format
answers. A configured key alone cannot confirm support for an engine.
An engine also needs a saved key, a supported format and permission
to change its route. Check that both the engine and the hub are turned on.

A saved hub is also in the **Provider** list under **Runs through** on the engine's page.
Choosing it there, or going back to the engine's own sign-in, asks the same question
first. Afterwards choose a **Default model** in **Models**. **Check connection** sends one short message
and reports whether the engine answered. **Check failed** stays visible even
when a model catalog is available. Use **Refresh** in **Models** to update
the catalog.

Model requests use the proxy; the engine and its tools still run on this Station.

Station does no translation between request formats, so a proxy can run an engine
only if it answers that engine's own format: Claude Code speaks Anthropic's
Messages format and Codex speaks OpenAI's Responses format. Station asks for it
instead of assuming. A proxy's page lists **Engines that can use it**, each with
the format it needs and whether the proxy answered it, and offers **Route Claude
Code here** (or **Route Codex here**) only once it did. OpenCode manages its own
providers. Only someone authorized to administer OpenCode should change them.
Keep those keys in OpenCode. On the engine's page the
**Provider** list groups the proxies it can use apart from a disabled **Can't be
used by Claude Code** group, and each one there says why: the address does not
answer the format, the format could not be confirmed, it has no key, it has no
server address, its last check failed, it has not been checked yet, it is a local Ollama, or it is a service
preset rather than an address you added (Station routes an engine only through a
proxy address; to use a service's own Anthropic or Responses address, add that
address as a custom endpoint). Nothing asks on its own: a proxy with no stored
answer shows "Not checked yet", and the Station operator is offered **Check**
there. A device that may not ask sees the stored answer, or "Not checked yet".
**Check connection** on the proxy asks again. The answer is kept with the
provider, for the address, key and settings it was asked of, so editing the
address or the key retires it. The key is tracked by a credential revision that
Station mints when the key changes; it is not computed from the key, so nothing
stored beside the answer can be used to test a guess at the key.

Every way of routing an engine meets the same rules. The proxy must be an
existing, enabled OpenAI-compatible provider with a valid HTTP or HTTPS address
that carries no credentials, query or fragment, and a key, and a write that names
one that is not is refused with the same fixed sentence on every path (the
engine's page, the proxy's page after a confirmation, `PUT /config/app` and so
`station config set` and Station Control's `update_config`). A keyless provider is
still saved for ordinary model use; editing or disabling one an engine runs
through, so that it would no longer qualify, is refused the same way. Then the
proxy is asked, and one that does not answer, or cannot be asked, is refused
before anything is written. The whole question has one 20-second deadline, both
engines together, because it runs while the configuration is being written.
Editing a provider an engine already runs through asks the new address and key
too, and refuses the edit when the proxy would stop answering that engine's
format. A route that arrives by any other way (a file edited by hand, a
configuration from before this was asked, a proxy whose key changed) has no
passing answer, so it is asked once before the engine's first launch through it;
if the proxy does not answer, the launch is refused with a sentence that says to
check the proxy under Providers, and Station never starts the engine on another
connection in its place. `station config set --offline` writes the file with no
Station running and cannot ask, so it refuses any change that sets or replaces an
engine's proxy route and names the live command, `station config set
agentConnections <json>` without `--offline`. An older Station that has no format
check says so, and says to update it; there, a keyed, healthy proxy you added can
still be chosen and saved as it could before formats were checked.

**Provider limit reached** means the model provider reported a quota or rate
limit, even if the error says all credentials are cooling down. Wait for the
reset or choose another model, then select **Send again**. Dismissing the
notice leaves the failure in the chat. Dismissing or reopening it sends nothing.
[Opted-in automatic recovery](#continue-a-usage-limited-conversation-on-another-account)
has its own controls for engines that report a reset.

For OpenCode, **Provider access rejected** means the provider refused access
to the model. Ask the OpenCode administrator to check that provider. For an
OpenCode server connection failure, ask the Station operator to check the
server. A tool sign-in belongs in **Customize → Tools**.

When Station has recorded the connection and provider/model, **Engines** shows
the latest affected model. **Agents** and the model picker warn about the
affected choice. A successful reply on that connection and model clears the
warning. A reply on a different model leaves it in place. A working chat
doesn't show another chat's sign-in request.

A proxy's HTTP 429 or rate-limit cooldown does not mean its key is invalid and
does not create a retained sign-in failure. Wait for the provider's reset or
repair the proxy, then retry. If Station has already retained a sign-in failure,
fix the credentials or proxy and run **Check connection** on the engine page.
Only a successful chat turn clears that failure; refreshing the model catalog
or running the CLI's prerequisite-only `connections test` does not prove recovery.

A routed connection authenticates with that proxy key: readiness reports the
saved key as the engine's credential (shown as **Proxy key**) and does not
require the CLI's own login. Without a route the engine's CLI login is the
credential, and a missing login blocks launch. The readiness answer, the launch
gate, and the connection list all read that one derivation from the engine
adapter, so they cannot disagree.

The engine stores `config.proxyConnectionId`, referring to the saved Model
connection. Its current key is resolved on each launch and never copied into
engine settings. Codex uses provider arguments while keeping its config home.
Changing settings alone does not rewrite a session's recorded route; a relaunch
records the route it actually uses. Chat and work lists show **via <proxy name>**.

The following environment/config-home options remain available for custom setups.
Choosing the engine's own sign-in or a saved proxy in the UI explicitly replaces those
custom connection settings.

A Claude Code or Codex Engine connection can be configured to use a local
model proxy. The proxy must support the chosen engine's requests; an
Anthropic/OpenAI-compatible endpoint label alone does not establish that.
Set this in the connection's runtime
config (`agentConnections.<engine>.config` in `config/app.json`):

- `env` — environment variables merged into every engine subprocess the
  connection spawns. Names must be valid env-var names; Station-internal
  secret names and `TMPDIR` are refused. An empty-string value masks an
  inherited variable. Claude sessions take `CLAUDE_CODE_ARTIFACT` from the
  [`claudeArtifactsEnabled`](../reference/config.md#optional-fields) setting,
  which overrides a value set here.
  Connection and Settings reads report the saved names in `envConfigured`.
  A save retains the names still listed there and removes a variable omitted
  from both fields. Adding or replacing a credential such as `ANTHROPIC_API_KEY`
  or `OPENAI_API_KEY` keeps the other saved values. To add or replace
  other variables, remove a routing or execution variable, or change the
  engine type, proxy, configuration home, app home, or program, re-enter the
  values you want to keep. Changing the sign-in namespace also requires engine
  sign-in permission.
- `configHome` — an explicit engine config home (`~` allowed), applied as
  `CLAUDE_CONFIG_DIR` (Claude Code) or `CODEX_HOME` (Codex). It wins over the
  station-managed app-home opt-in (`useAppHome`); a selected credential
  profile still wins over both. In **Advanced → App home**, a configured
  home disables the Station-managed toggle and snapshot import. Saved
  environment values also disable the toggle because changing the app home
  requires entering those values again. You can still clear a leftover
  Station-managed home.

On a machine whose [managed policy](managed-policy.md#pinned-launch-fields)
locks the engine's environment, `env`, `configHome` and **Runs through** are
not applied.

### Choose the program and manage environment values

The **Program** field and the **Environment** editor are on every engine page
that supports them. They graduated from the **Engine program and environment**
Feature Preview (`engine-launch-settings`) on 2026-12-21. Sending a saved
program back unchanged is not a change, and environment writes keep their own
rules. Changing a program or a code-affecting variable needs permission to run
commands. The preview catalog keeps a `graduated` `engine-launch-settings`
entry for clients that still read it; an older host lists its preview choice
there and refuses a program change while it is off, and the engine page then
hides both controls.

On the engine page for Claude Code, Codex, Muse Code or GitHub Copilot SDK, open
**Advanced → Program** and enter the full path to the executable on the
computer running Station, starting with `/`, a drive letter or `~/` (on
Windows `~\` also works). A locked organization pin takes precedence over your
choice; an unlocked pin only supplies a program when you have set none. Clear
the field to return to automatic discovery. On Windows, choose `claude.exe` or
the CLI's `.js` entry, not a `.cmd` launcher: Station cannot start one and says
so. Claude uses a
runnable program you select regardless of its version. If the chosen program
is missing or cannot run, Station shows **Program not found** and offers
**Change program path**. Changing or clearing the path from the page removes
the engine's saved environment values after confirmation.

Claude Code and Codex have an **Environment** editor under **Runs through**
when they use their own settings. You can add, replace or remove a variable.
Station shows its name after saving and keeps its value private. A credential
name can change which credential the engine uses while keeping the rest of
the saved values. Routing or execution settings such as `HTTPS_PROXY` and
`NODE_OPTIONS` can change where credentials go or what code runs. When
required, **Re-enter values** asks for the other values you want to keep.
The Station operator or a device allowed to run commands can set the program
and add or change variables that do more than supply credentials. Removing a
routing or execution variable takes the same permission.

Muse Code and GitHub Copilot SDK use their own environment and account
configuration. For an ACP engine, use **Edit setup** to manage its command
and environment.

For example, if your local proxy expects a placeholder token:

```json
{
  "agentConnections": {
    "claude": {
      "config": {
        "env": {
          "ANTHROPIC_BASE_URL": "http://127.0.0.1:8318",
          "ANTHROPIC_AUTH_TOKEN": "local-proxy",
          "ANTHROPIC_API_KEY": ""
        }
      }
    }
  }
}
```

For custom Codex configurations, `configHome` can point at a dedicated home whose
`config.toml` sets `model_provider` to the proxy's provider entry, so model
discovery lists what the proxy serves.

The Engine's login readiness is checked under the same `env` and `configHome`:
a proxy token such as `ANTHROPIC_AUTH_TOKEN` counts as signed in, an
empty-string value masks the inherited key, and Codex's login probe reads the
configured `CODEX_HOME`. A connection routed through a model proxy counts as
signed in through the proxy's injected provider key, so no Codex CLI login is
needed there. On macOS, Claude readiness reads its selected
Keychain namespace first, using `CLAUDE_SECURESTORAGE_CONFIG_DIR` before
`CLAUDE_CONFIG_DIR`. It consults the selected credential file only when the
Keychain entry is absent. An unreadable or malformed secure-store result stays
unknown; it cannot borrow another namespace's login. These checks establish
credential presence, rather than token validity. Readiness does not apply the
app-home opt-in or a selected credential profile.

On macOS, a Claude session that a Project member, a shared Agent or delegated
work starts at full access runs inside Station's Seatbelt profile. Such a
session needs its own credential. Station does not copy your Keychain login
into the confined home. Set `ANTHROPIC_API_KEY`, or a
`CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, in the Claude
connection's `env`. Without a usable credential the session cannot start. The
optional **Confined Claude credential** readiness entry reports whether one is
present. A confined session uses a Station-owned Claude configuration
directory, so your own `CLAUDE.md`, settings, hooks, plugins and MCP
configuration do not apply to it. A selected credential profile gets a
confined copy of its own that starts empty, so a login held only in that
profile does not reach it. Give the session its own environment credential
or enroll a credential in the confined home. The readiness entry checks only the default confined
home. `station doctor` asks the selected Station the question a start asks:
whether the Seatbelt profile applies on that Station's host, and whether a
confined start that names no credential profile of its own (the connection's
active credential profile applied) would find a credential. An Agent with its
own credential profile is decided when it starts. See
[`doctor`](../reference/cli.md#doctor).

On Linux, the same session runs inside Station's bubblewrap sandbox, with the
same credential rule, Station-owned configuration directory and environment
allowlist. It needs the `bubblewrap` package, version 0.8.0 or later, and a
kernel that lets `/usr/bin/bwrap` create user namespaces. Without them such a start is
refused, naming why, rather than run unconfined. Inside the sandbox the
workspace's git metadata is read-only, so the session can read status and
history but cannot stage or commit. It can still create a `.claude` or
`.codex` folder in the workspace, which your next unconfined session there
would load: check for one before you start such a session yourself. The readiness entry is macOS-only;
`station doctor` answers both questions on Linux too.

If Station refuses a Linux start because it cannot isolate the D-Bus session
address, check `DBUS_SESSION_BUS_ADDRESS` in the desktop session and the
connection settings. Every listed address must use a filesystem socket
(`unix:path`) outside the workspace and other mounted folders. Use the
filesystem bus provided by your desktop session. Removing the variable
alone leaves abstract sockets reachable on the shared network.

A confined session also gets only an allowlisted environment. Variables you
set in the connection's `env` pass, as do paths, locale, proxy and TLS
settings, `CLAUDE_*` and `ANTHROPIC_*`, the git author and committer
identity, and `EDITOR`/`VISUAL`. Everything else in Station's environment is
dropped: `GH_TOKEN`, `NPM_TOKEN`, cloud keys, and toolchain variables such as
`NVM_DIR`, `JAVA_HOME`, `GOPATH` or `PYENV_ROOT` (set them in the
connection's `env` if its tools need them). It does not inherit
`SSH_AUTH_SOCK`, but on macOS it can still connect to an SSH agent socket
whose path it can find, so do not rely on confinement to keep your agent
from it there. On Linux the sandbox has its own `/tmp` and hides the
runtime directory and the 1Password and Bitwarden agent sockets, so an
agent socket in any of those is not reachable. Any other agent socket it
can find stays reachable, including one directly in your home folder or
inside a folder in it (`~/.cache/...`) that is not on the hidden list, so
do not rely on confinement to keep an agent from it on Linux either. The
sandbox mounts back each entry of every folder it shadows (your home
folder, `/run`, and the folders on the way to a hidden path such as
`~/.config`, `~/.claude` and `~/.codex`), up to 1,000 across them. Folders
and links always come back, then single files, those in or behind a dot
first. With more files than that, the rest can't be read in the session. Files
inside a folder always can, so move what a session needs into one; the
Project's own folder is not affected. Only more than 1,000 folders and links
refuse a confined start, naming the folder. Under Seatbelt (macOS), in a linked worktree
it can commit to its own branch, but `git stash`, `fetch` and `pull` are
refused: they write shared refs (`refs/stash`, remote-tracking refs,
`packed-refs`) that it may not change. In a folder whose `.git` is inside
it, `fetch`, `pull` and ref packing are refused too: its remote-tracking
refs are what a later Codex session trusts the folder's `.codex` by. It also
cannot create or change any `.claude` or `.codex` directory in the folder,
at any depth, which other sessions there would load. Under bubblewrap
(Linux) git metadata is read-only and existing `.claude` and `.codex`
folders at the folder's root cannot be changed, but new ones can be
created, as above. On Windows such a session is refused, because no
confinement exists for it there. See
[confinement providers](../design/approval-posture-server-ordered.md#410-confinement-providers-2494).

By default a confined session's network is open. Set the Station's
[`confinedNetwork`](../reference/config.md#optional-fields) to `restricted`
to limit it. This covers only confined sessions: sessions at Auto or Ask,
and your own sessions, are not confined and their network is not restricted
at all. On macOS a restricted session's own connections go only to a broker
Station runs for it, which lets through its model endpoint and the hosts you
list; a connection to anything else is blocked and shown as a warning with
the host it tried (a toast while the session is open, and in its
diagnostics log). The sandbox also stops it asking macOS services to make a
request for it (a background download, opening a URL in another app) and
connecting to an SSH agent socket, and Station does not give it its own
browser. The Claude connection must use Anthropic's API or an `https:`
`ANTHROPIC_BASE_URL`. Such a session is refused, naming why, rather than run
open: on Linux and for Codex, where a restricted network is not available
yet, or with a connection that uses Bedrock, Vertex or Foundry. Under either
network policy, a required sandbox must have a usable credential and a safe
workspace. Claude cannot resume or adopt a transcript bound to a different
configuration home under that sandbox. Tools inside the session
reach the listed hosts over HTTPS only, through the proxy variables Station
sets; `ssh` and plain HTTP are blocked. Station also does not let such a
session drive a device, render HTML previews, start or steer other
sessions, or change Station's settings, since each would act outside its
sandbox. Station's settings route refuses an agent that tries to change
`confinedNetwork`; as for the terminal shell, an agent running on the host
with a shell of its own could still edit Station's configuration files. A
session that is
started at Auto or Ask, by anyone or anything, runs with an open network:
only confined sessions are restricted. See
[restricted network](../design/approval-posture-server-ordered.md#restricted-network-4769).

A Codex session that does not run as `host` (started by you in person, or
from a device you granted full access) runs under a Codex permission profile
Station defines, `station-workspace`. Its sandbox lets it write only inside
its folder and its temp directories, and on macOS it cannot create, change or
read any `.codex` or `.claude` directory in the folder, at any depth, which
other sessions there would load. The profile also denies commands access to
Station's private data and common credential locations, including SSH keys
and the selected Codex login file. If a project or its Git directory would
reopen one of those locations, Station stops the launch. Choose a project
outside the private folder. Chats without a project can still use their
own workspace. Codex itself uses its own login to reach the model. This
command sandbox does not isolate the entire engine.

Station ignores every
`sandbox_workspace_write.writable_roots` setting and every `sandbox_mode` or
`default_permissions` setting, whether from the folder's configuration or
your own. It also ignores `sandbox_workspace_write.network_access`: to give
these sessions network, set `[permissions.station-workspace.network]
enabled = true` in your own Codex configuration. A `.codex` that came from the
repository's upstream (its exact bytes are on a remote-tracking branch, such
as `origin/main` after a fetch) still applies, as the top-level one does. Any
other `.codex` anywhere from the repository root down to the session's folder
(uncommitted, committed only locally, changed, inside a nested repository,
or in a folder with no repository or no remote) stops the session from
starting, with the directory named. Station checks from the repository that
contains the session's Project folder (the deepest Project folder around the
session's folder, even when the start names none) down to the session's
folder. Cases that refuse a session you meant to allow,
and the remedy:

- **No remote, or not pushed or not fetched yet.** The repository has no
  remote-tracking branch, or the `.codex` is committed only locally, or the
  latest push has not been fetched. Push it and run `git fetch`.
- **A local change.** An uncommitted edit or an extra untracked file inside
  a `.codex` (a local override) does not match upstream. Commit and push it,
  move it to your own Codex configuration, or run the session as `host`.
- **The reftable ref backend.** Station cannot read its refs safely, so it
  trusts no `.codex` there. Run the session as `host`.
- **An unregistered nested repository or submodule below the Project folder.** Its `.codex` is refused even when identical bytes occur on the outer Project repository's remote-tracking branches. A linked worktree must be registered to the trusted repository. Otherwise run the session as `host`, or make the nested repository a Project of its own.
- **A folder outside every Project.** A session that is not `host` there
  trusts no `.codex` at all. Add the folder as a Project, or run the session
  as `host`.

A confined Claude session cannot run `git fetch` or `pull` (or pack refs) in
a folder whose `.git` is inside it, as in a linked worktree: the
remote-tracking refs are what a later Codex session trusts. Fetch and pull
from your own terminal or a `host` session. If Codex does not
report the profile applied (a Codex version without permission profiles),
a session that must be confined is refused, and any other is recorded as
`configured-but-failed`. On Linux, Codex cannot deny a `.codex` the session
creates later, so that protection is macOS-only. Station also starts these
sessions with `approvals_reviewer="user"`, whatever your configuration sets,
so a model never approves their sandbox escalations.

Two boundaries to know: credential-profile login/enrolment children do not
receive the connection's `env`; they use the selected profile's config home
over the process environment. Changing `configHome` does not migrate existing
history. Ordinary resumes resolve the current connection/profile environment,
so changing it can make an older transcript unavailable. Adopted sessions with
a recorded source-home binding follow that binding instead. Station also lists
Codex conversations found in the connection's config home and in each
profile's home, not only in `CODEX_HOME`, and continues one in the home it was
found in ([conversations started outside Station](../user/getting-started.md#see-conversations-started-outside-station)). Saving silently
drops invalid `env` entries, including values containing
NUL or longer than 32,768 JavaScript string code units. It retains at most the
first 64 valid entries. These rules are also applied when spawning from
hand-edited configuration.

One failure mode to expect: most proxies re-identify requests to the provider
with their own client identity and capability flags, not your engine's. A
proxy build that lags the provider's current client can be refused for models
that require a newer client — with an error telling you to update your local
engine, which is already current — or have newer request fields rejected as
unknown. If a proxied connection fails with a client-version error, update
the proxy first; Station cannot rewrite what the proxy sends upstream, and
unproxied connections are unaffected. If Claude reports this client-version
requirement while using an explicitly configured nondefault Anthropic API
endpoint, the chat error points you to the proxy’s upstream client version.

### Give a credential profile its own routing

A connection's `env` applies to every session of that Engine. A **credential
profile** (a separate, Station-managed engine home per account) can also carry
its own non-secret env overlay, so one account can run through a proxy while
another talks to the provider directly. Set it with
`station connections profile-env <engine> <profile-ref> --data=<json>` or
`PUT /api/connections/agent/<engine>/credential-recovery/profiles/<profile-ref>/env`;
the body replaces the whole overlay and `{"env":{}}` clears it. For example,
to route a Claude Code profile through a local proxy and hide an inherited
API key:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:8318",
    "ANTHROPIC_API_KEY": ""
  }
}
```

The overlay is meant for non-secret values, and Station refuses values that
look like credentials. This is a heuristic, not a secret detector: a non-empty
value is refused when its name ends in `KEY(S)`, `TOKEN(S)`, `SECRET(S)`,
`PASSWORD(S)`, `PASSWD`, `CREDENTIAL(S)`, `AUTH`, `HEADER(S)` or `_PAT` (any
case), or when the value carries URL userinfo (`http://user:pass@host`), an
authorization or API-key header, or a `Bearer`/`Basic` credential. An empty
string is allowed under any name so the profile can mask an inherited
credential. `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `TMPDIR`, and Station-internal
names are refused too. The whole overlay is refused rather than trimmed when
any entry breaks these rules. A proxy token therefore cannot be set on a
profile today: keep it in the profile's own engine home (its sign-in), or in
the connection `env`, which applies to every profile.

A session running under a profile sees, from lowest to highest precedence: the
server's environment, the connection `env`, the profile overlay, the profile's
own config-home key, then Station's engine temp directory
([resolver](../../src-server/providers/app-home/credential-profile-env.ts)). The profile is the
one an Agent pins, the one credential recovery is trying, or else the
connection's active profile. The overlay reaches Claude Code, Codex and Muse
session starts and Codex's engine-reported quota probe for that profile. Muse
has no connection `env` layer, and its profile's config-home key is `XDG_CONFIG_HOME`. It is not applied to model
discovery, adopted sessions and source-home resumes (except a Codex
conversation found in a profile's own home, which continues with that
profile's overlay), login readiness checks, or login/enrolment into the profile.

If a saved overlay is invalid (for example after hand-editing
`config/app.json`), or the connection's active profile cannot otherwise be
prepared, the session start fails instead of running on the global engine
configuration. Station does not keep the invalid values: the next profile
change (or a settings save or import that includes the profiles) rewrites
the overlay as an `envInvalid` marker that holds only the offending variable
names, and `GET /config/app` never returns them. Until then a hand-edited
value stays in `config/app.json`. The
marker keeps the profile refused, so other profile changes cannot quietly
un-route it. `station connections profiles` shows such a profile with
`envInvalid` and the offending variable names, and the server log names them
too. Replace the overlay with `profile-env` to repair
it. Automatic credential recovery only switches to an enrolled
profile whose overlay is identical to the active profile's; when every
enrolled candidate differs, it refuses with `environment_mismatch`. Choosing
a profile by hand, or pinning one on an Agent, is not restricted this way.

All automatic recovery, including same-account replay, pauses while startup
reconciliation cannot read its obligations or an earlier application remains
unresolved. An unreadable scan cannot establish which connections are affected.
Station warns once when this pause begins and again when readiness recovers.
The recovery status exposes `admission.state: blocked`, a bounded reason, and
its next retry time when scheduled. The usage-limit banner shows the pause.
Retries back off from 60 seconds to a maximum of 10 minutes; a successful
reconciliation restores ordinary recovery. This does not prove that a previous
provider call was undone. The refusal metric is
`station.recovery.admission_refused`, with only a bounded `reason` attribute.

### Prefer allowance that expires sooner during account recovery

Automatic recovery keeps enrollment order unless you explicitly add an
`allowancePreference` to its existing policy. This ranks already-enrolled,
authorized accounts after an observed account-scoped capacity or rate-limit
failure; it does not switch a healthy running Session or override an Agent's
explicit credential choice.

```json
{
  "automatic": true,
  "allowancePreference": {
    "windowId": "secondary",
    "minimumRemainingPercent": 20
  }
}
```

Send that body to `PUT /api/connections/agent/<engine>/credential-recovery/policy`.
Choose the window ID actually reported by your engine. Station compares that
window's qualified reset deadline, rather than allowing a short rolling reset
to outweigh the longer window you selected. Fresh provider-reported
non-renewing subscription ends can also shorten the deadline. Current native
engines do not report subscription-end/renewal facts through this quota
contract, so Station does not infer them from a plan name.

The selected window's remaining percentage must meet your threshold, and a
fresh exhausted window disqualifies the account. Observations older than one
minute, future-dated observations, unqualified deadlines, global-account
fallbacks and missing quota data cannot earn expiry priority. Unknown evidence
retains enrollment order among candidates that are not known to have
insufficient allowance; if every candidate has insufficient observed allowance,
no application is staged. Equal deadlines retain enrollment order.

Account probes are limited to four at once. Station rechecks profile routing,
enrollment and policy after probing; intervening changes refuse staging.
Existing recovery admission, durable application, cancellation and provider
acceptance remain authoritative. Choosing a candidate does not prove that an
engine applied it or that the resumed turn succeeded.

Omitting `allowancePreference` from a policy update preserves the saved
preference; send `"allowancePreference": null` to clear it. The existing SDK
`useSetCredentialRecoveryAutomaticPolicyMutation` accepts the same optional
field. This policy remains opt-in and automatic recovery remains off by default.

### Continue a usage-limited conversation on another account

With automatic recovery off, a Codex conversation stopped by a usage limit
still offers **Continue on <label>** on its usage-limit banner, one per
enrolled profile that automatic recovery could select (same routing, not the
active profile). The first takes the banner's free button slot; the rest sit in
its actions menu. Choosing one runs the same stage, restart and replay as
automatic recovery, with the click in place of the `automatic` opt-in, and
switches the connection's active profile like any profile application: every
chat that starts or restarts on that connection without its own pinned profile
uses it, including other people's chats and restored ones. The button's
tooltip and the resuming line say so.
Station does not know whether that account is limited too; if it is, the
replay stops on its own usage limit. An `allowancePreference` does not rank or
exclude these choices. A profile that no longer qualifies leaves the stop
waiting. So does a failure before the replay reaches the engine's send (for
example the chosen account is signed out and its session cannot start):
Station rolls the account back, restarts the session on the connection's
account and keeps the reset. If that session cannot restart either, Station
closes it and retires the stop ("the session has ended") rather than promising
a resume; an automatic attempt that ends this way says the same. A failure after the send was called stops as
"may not have gone through" and does not resume on its own, so the turn is
never sent twice. Nothing is offered while automatic recovery is paused (see
above).

Claude Code offers no account here: its adapter declares profile application
`unsupported`, because `CLAUDE_CONFIG_DIR` does not isolate the macOS Keychain
sign-in, so Station cannot show a profile switch changed accounts. The offer
needs the `access:manage` pairing scope, like the profile routes, and a hosted
Station never makes it. Routes:
[usage-limit recovery](../reference/session-api.md#usage-limit-recovery-sessionsthreadidusage-limit).

The overlay is not secret. It is visible to the engine and to every tool it
runs (an agent can read these variables, for example from a shell), and to
anyone who can read this Station's connection settings, not only to holders
of the `access:manage` scope that the dedicated route requires. Do not put
anything there that should stay private.

---

## OpenAI-compatible endpoints

Many hosted and self-hosted inference servers expose an OpenAI-compatible API (`/v1/chat/completions`, `/v1/models`). Station connects to these as an **OpenAI-compatible** Provider.

1. On **Customize → Providers**, select **Add provider** and choose a named service such as **OpenRouter**, **Hub or proxy** for one you run (CLIProxyAPI, LiteLLM), or **Add a custom endpoint** for any other server.
2. For a hub or custom endpoint, enter the **Address** of the service's API root.
   Station needs this address before **Check and add** is available.
3. Enter the **Key** if the server requires one. Claude Code and Codex need a
   saved key even when the server allows requests without one.
4. Choose **Check and add**. To use the endpoint with an external engine,
   [review and confirm its route](#route-an-engine-through-a-model-proxy).
   For Station's own engine, choose the provider's model in a chat.

---

## AWS Bedrock (optional)

Bedrock is optional. Choose a default AWS credential chain, a named AWS profile,
or a Bedrock API key; ambient access-key variables are not required for every
mode. See [environment variables](../reference/env-vars.md) for AWS settings and
the minimum IAM policy.

1. Choose a region and authentication mode. For the default credential chain,
   make credentials available to the Station server through its environment,
   configured AWS profile, or another supported AWS credential source.
2. Station suggests Bedrock when it sees a trace of AWS credentials on this
   computer: environment variables, a saved credentials file, or a sign-in with
   the AWS tools. It only looks whether something is there. It opens none of it
   and asks no other computer.
3. Select **Add provider**, choose **Amazon Bedrock**, then choose the region and one of the supported authentication modes: default AWS credentials, a named AWS profile, or a Bedrock API key.
4. Pick a Bedrock model when editing a Station agent.

Bedrock-specific configuration (the AWS `region` and a Bedrock `defaultModel`) is documented in [docs/reference/config.md](../reference/config.md). These fields apply only when you run Bedrock.

Station never adds Bedrock or Ollama by itself; it offers what it found. Without
an enabled Bedrock connection it doesn't look for working AWS credentials and
doesn't contact AWS. On an Amazon machine whose role gives the credentials there
is no trace to see: add Amazon Bedrock and choose the default AWS credentials.
The same goes for credentials that only the AWS config file describes, such as a
helper program: Station doesn't read that file to find out.

Missing credentials are remembered for five minutes, so the model lists don't look
again on every page. After a sign-in with the AWS tools an open page finds the
models by itself within ten minutes; checking or changing the connection looks
again at once.

---

## Current configuration defaults

`config/app.json` supplies Station-wide inference defaults:

- `defaultLLMProvider` — the connection ID used for inference by default.
- `defaultModel` — the default model ID (a Bedrock model ID when using Bedrock; a local model name such as `llama3.1` when using Ollama).

See [docs/reference/config.md](../reference/config.md) for the full `app.json` reference and an Ollama-first example.

A Project can override them with `defaultProviderId` and `defaultModel`, unless
the machine's [managed policy](managed-policy.md#settings) locks either
setting; a lock outranks the Project's pair and its `last-used` model
selection. Its
**New chats** settings can instead start each new chat on the model the
person's last chat in that Project started with (`defaultModelSelection:
'last-used'`), falling back to the chain above when that model is no longer
offered, and set the approval mode a new chat starts in
([Project new-chat defaults](../reference/api.md#project-new-chat-defaults)). An
Agent can bind its own provider through `execution.modelConnectionId`.
For Station-engine Agents, connection selection uses that explicit binding,
then `defaultLLMProvider`, then the sole enabled LLM connection. Several enabled
connections without a default are ambiguous; readiness does not silently choose
one. A turn that names a model, whether Station relays it or a direct chat sends
it with no provider, runs on the same binding, ahead of the Project's and
Station's defaults, so readiness and the turn agree; a binding that is off,
missing or lacks a server URL is refused naming the Agent's provider, and the
turn never falls back to a default connection instead. The same binding makes
the Agent not ready when it lacks a server URL. Without a binding, a relayed
turn that names a model keeps the Project, then Station default chain, while a
direct chat that names a model still has to name a configured provider
connection. See
[Agent configuration](agent-configuration.md#agent-configuration).

A saved connection that cannot be used as it is saved (an OpenAI-compatible
connection with no server URL, left by a save made before addresses were
required) is skipped whenever Station picks a connection for a capability: it is
never the Knowledge search model, whatever its order in the list.

Search models or browse Favorites, Recent and provider collections. Filter by
capability and adjust settings beside the list; on phones, switch between
**Models** and **Settings**. Thinking effort and **Speed** are independent.
Codex speed choices follow its catalog, including Ultrafast when reported.
**Standard** selects standard routing; **Model default** clears the speed
override, and **Model default** under Thinking effort clears that override.
When the catalog reports a default speed, its name and description appear
beside the choices; local CLI configuration can supply a different default.
Choosing a model closes the picker; runtime changes keep it open. Connections
needing setup stay visible but cannot be selected.

Favorites, recent choices, hidden models, and model order are saved for your verified person on this Station and follow that person across devices. Without a person-bound preference scope, they remain on this device. If account preferences are unavailable, changes are refused until they can be reloaded. Manage a connection's model list from its detail page. **Use project
default**, **Use agent default**, or the other named reset shown in the picker
restores both the default connection and model for a model-only choice.
An engine override instead offers **Use Agent defaults**; in an existing
conversation this opens an explicit handoff back to the authored execution
binding and model. It does not edit the saved Agent.

---

## Start a Project from a repository

In **New Project**, choose **Clone from Git**. Under **Where is the
repository?**, pick **URL** and enter the explicit HTTPS or SSH repository URL, or pick **GitHub** or
**GitLab** to choose from the repositories your signed-in account lists. Under
**More options**, optionally choose a branch or tag and a repository-relative
subfolder such as `apps/web`. Station uses the repository name for an untouched
name field. The line under **Name** says where the clone goes, normally
`~/Station/<name>`; **Change** picks another place, and the next Project starts
out there. **Use ~/Station** goes back. When a folder with that name is already there, the clone gets a
number, and **Use it instead** makes the Project in the folder that is there,
without cloning. **Create project** clones the repository, then makes the Project in
the clone; there is no separate acquire step. A URL that is plainly not an
HTTPS or SSH address, an `scp`-style `user@host:path` address or an absolute
local path is caught on the form with "That doesn't look like a Git URL" before
any request. At creation, Station rechecks the checkout's origin, commit and
unchanged files, then retains the acquisition source and exact commit on the
Project. If files changed, Station preserves them and asks you to reacquire or
deliberately choose the folder.

Acquisition uses this host's Git credentials and currently requires the Station
operator. URLs containing HTTPS user information, passwords, query strings or
fragments are refused. An absolute local mirror path is also supported, except
for a repository added to an existing Project: the Project names it by an
address other Stations can reach, so a path is refused before it is copied.
Without Git on the Station computer, choosing **Clone from Git** says "Git isn't
installed on" that Station, with **Use a folder** where a folder can be chosen,
and **Add a repository** says the same. Station looks again every five seconds,
so the form comes back once Git is there. On a Mac without Apple's developer
tools it never starts `/usr/bin/git`, which would open Apple's install window.

If Station refuses the source or the clone fails, the form stays open and the
reason stands beside the URL, with **Use a folder instead** (only where a folder
can be chosen) and **Details** (the operation id and the server's record).
**Try again** is the form's own button, and the footer says nothing was created
once the Station has confirmed it. A refusal (HTTP 400) carries its own plain
sentence. A clone that failed is recorded with one fixed sentence, so the form
reads "Station couldn't clone this repository." and asks to check the address
and whether the Station's computer can open it. Only a clone that failed because
Git is missing is recorded with that cause. A request the Station never answered is
not called nothing-created: Try again asks the same operation again, and an
operation the Station has no record of starts a fresh attempt.
Two git operations keep the account's own configuration, because they are the only
ones that reach the network or compare against what the clone recorded: the
**clone** (it needs the account's credential helpers, ssh and proxy settings) and
the **first remote read** after it, which verifies the clone's origin. Every other
git step reads no user configuration: running `git config` to inspect the
checkout, resolving its commit, checking it out, and, when a retained checkout
is reused, finding its repository, inspecting its configuration, resolving its
commit, rebuilding a clean index to compare and listing its remotes. Those run
with `GIT_CONFIG_GLOBAL` set to the empty string (Git's "no global config file")
and `GIT_CONFIG_NOSYSTEM=1`, so a `.gitconfig` in the account's home, its
includes and its filters are never read; the checkout's own configuration and
the command line still are. The names are matched the way the host matches them:
on Windows a lowercase `git_config_global` or `git_config_parameters` in
Station's environment is dropped like its upper-case spelling, so the child sees
the one explicit value. The legacy `GIT_CONFIG` variable, which makes
`git config` read one named file instead of the repository's own configuration,
is dropped for every git the acquisition launcher runs, the clone included. Other
git callers keep their own environment handling: the install-provenance helper
in `packages/shared/src/git.ts` removes only `GIT_DIR` and `GIT_WORK_TREE` and is
outside this rule. `GIT_CONFIG_GLOBAL` is set to the empty string, and not to a
file, because a file would be an input that anything running as Station's own
account could change, and not to the null device because Git for Windows cannot
open that as a config file, which made every such step fail on Windows. This needs a Git new enough
to know `GIT_CONFIG_GLOBAL` (2.32 or newer); it was qualified on Git for Windows
2.53.
Station verifies the clone's origin, resolves its commit and checks out the
branch you chose, or the default one, so you can commit, pull and push from it
right away. A tag is checked out without a branch. For a monorepo, the selected subdirectory becomes the Project
working directory while the receipt retains the repository root and exact commit.
The directory must exist inside the checkout; traversal, Git metadata directories
and symlink redirects are refused and rechecked at Project creation. It does not install dependencies or execute repository setup.

The **GitHub** and **GitLab** choices under **Where is the repository?** in New Project and **Sources → Add a repository** list accessible public/private
repositories through this host's signed-in `gh` or `glab` account. A page holds
at most 30 entries and shows each repository's visibility and default branch.
Choose HTTPS or SSH explicitly; selection fills editable URL/ref fields using
the provider's returned clone transport. It does not clone automatically or
establish that the host's separate Git credentials can access that repository.
Discovery checks the account before and after listing, withholds late results
after Station authority changes, and never reads or returns provider tokens.
Without them, choose **URL** and paste the address of the repository. Self-hosted forges remain an
explicit-URL flow; the account pickers target `github.com` and `gitlab.com`.
When Station can identify a missing CLI, the picker shows its installation steps
for that Station.

**Sign in to GitHub** works from any device, a phone too, and needs no terminal.
It shows a code; **Copy and open GitHub** copies it and opens
`github.com/login/device`. Enter the code there, and the repositories appear by
themselves. Station runs GitHub's own `gh auth login` on its computer, keeps no
token, and confirms the sign-in by asking GitHub. Then it runs
`gh auth setup-git`, so that Git there uses the sign-in for `github.com`; without
that a private repository would be listed but not cloned. If Git's settings there
already name another sign-in for exactly GitHub's address, they stay as they are,
and the window says so before you sign in; a general helper such as the Mac's
keychain doesn't count as one. With Station's own copy of `gh`, those settings are
not touched: Station lends it to its own clone and to **Push** in Changes, and agents
can't use the sign-in in their own commands. A code lasts 15 minutes.
Only the Station's operator can start, see or cancel the sign-in. When a copy
fails because Git has no sign-in for GitHub, the same **Sign in to GitHub** stands
in its place, and the copy goes on afterwards; with an account that is signed in
already it only lets Git use it, without a code.

For GitLab, the sign-in card shows the exact command and the Station. **Copy
command** puts it on the clipboard. **Run in terminal** starts it in a fresh
interactive terminal when this Station and the current dock Project allow it.
Complete the authorization, then retry the repository list.

The Project overview and Sources open the repository tiles directly.
Repository names link to their Git host. The overview marks which repository
new chats start in with **Default**. A Project created before portable
identity has no repository record yet: its identity read answers 404 with code
`project_identity_not_prepared`, a verified state rather than a failure. The
overview and Sources show **Repositories not recorded yet** ("This Project
works from its folder.") instead of **Couldn't load repositories**, and the
read is not retried. Any other identity failure still shows the error with
**Retry repositories**.

Sources then prepares the Project by itself, so **Add a repository** has what
it needs. This also covers a Project whose folder Git could not read while it
was created. While Git doesn't answer, the form says so and Station asks again
every five seconds. A folder with several remotes and none named `origin`
needs a person: the form asks for one of them to be named `origin` and offers
**Try again**.

**Look for a copy that's already here** lists up to 20 retained acquisitions matching the
entered repository identity, requested ref and subdirectory. These are historical
observations until **Check and reuse** rechecks the checkout's current origin,
pinned commit and unchanged files. Reuse selects the retained operation without
cloning, fetching a moved branch or overwriting edits. Drift is refused; acquire
a fresh copy or deliberately choose an existing folder instead. The displayed
commit is the version being reused, not a new remote-branch observation.

In New Project, a clone shows **Check the repository**, **Clone** with the
elapsed time, and **Create the project**. **Cancel clone** stops the running
clone and clears its partial checkout. A verified checkout remains available.
If the window closes before setup finishes, reopen **New project** to check the
saved operation. If Station restarted during the clone, **Finish setup** starts
another attempt of the same acquisition; a clone that had already got its place
is used as it is. While a clone from a previous window is
still running, Station checks its progress and offers **Cancel clone**.

In Project settings, **See how it went** reads the recorded result and
**Try again** explicitly starts a new attempt of a failed operation in a
different owned directory. **Cancel copying** stops the Station's tracked
clone and removes its partial copy after the operation has settled. If a Project
uses the folder or cleanup needs to wait, Station keeps the folder and checks
again on startup. The acquisition remains cancelled. Startup also clears
unclaimed checkouts from older Station versions that kept cancelled clones.
Station removes what a failed clone left. **Choose another source**
clears the browser selection and keeps the working copy.

For the Station operator, **Create project** saves the immutable Project draft
before sending. **Finish setup** checks the same request if Station could not
confirm the result. **Open project anyway** is available when the Project exists.
**Set this aside** clears the browser selection and keeps confirmed Projects and
checkouts. The saved start intent still determines where the Project opens.
Recovery is partitioned by Station and account and uses current request
authority for every action.

Acquisition rechecks current operator and request authority after lock waits and
asynchronous preparation, immediately before Git launch after credential configuration,
before publishing its receipt, and before releasing the response. If authority ends
after work has started, the retained outcome can remain uncertain; a refusal does not
prove that an already launched Git process stopped. Inspect the saved operation under
current authority before explicitly retrying.

The receipt records a completed acquisition, not continuing checkout integrity,
build readiness or a successful Agent turn. Project creation separately rechecks
the receipt and records historical provenance; later checkout changes still need
the normal workspace checks. Operator-assisted import uses host Git credentials.
Provider OAuth, Project-scoped forge grants and collaboration onboarding are
tracked separately in [the authorization epic](https://github.com/kontourai/station/issues/4068);
importing a repository does not grant an Agent remote credentials.
The Project’s Files tab lists repositories as links with their provider mark and
`owner/repo`. A healthy checkout needs no header status badge. **Used for new chats**
names the selected repository; it does not mean a chat has run or a Station is online.
**Checkout and access details** lists the answering Station and its local folder.
Missing or mismatched folders retain their repository identity and offer checkout
repair. Paths whose identity could not be confirmed are labelled **Folder to check**;
a failed refresh withholds old paths. **Advanced details** retains resource IDs,
primary selection and resolver diagnostics. **Refresh sources** rechecks local
records, without fetching Git remotes. Repo-free Projects retain documents and tools.

These details show one Station’s registered checkout, not a fleet-wide inventory.
The Station name comes from its connection and reported machine presentation;
the viewing browser is not an execution host. Additional Peer checkout registration
and aggregation remain outside this view. Selecting a repository for new chats
retains the existing execution-root/primary fallback rules and affects new Sessions.

**Source and Station access** separates the checkout from its authentication.
**Check sign-in** reads the owning Station’s GitHub CLI health, active account
and reported scopes.
This operator-only observation runs `gh auth status --hostname github.com --json
hosts --no-refresh`, bounded to five seconds and 8 KiB, with a ten-second cache.
A GitHub CLI older than 2.103.0 has no token refresh and rejects that flag, so it
is asked once more without it.
It returns no token, credential source path or inactive account. On hosts that do
not report authentication details, sign-in stays **Not confirmed**. Missing account
or scope fields remain **Not reported**; malformed or unsupported CLI output is
unavailable, even if its JSON-mode process exited zero. Turning the preview off
prevents new metadata probes and withholds waiting responses; an already launched
read remains bounded by its original deadline.

The account/scopes describe this Station’s `gh`, not a verified repository grant.
Git may use another SSH key or credential helper. Other providers’ authentication
is not reported here. Project/repository credential bindings are not managed in
this view. When the sign-in needs attention, **Sign in to GitHub** starts it here
with a code, as in the repository picker. No connection credentials are copied to
the browser or another Station. The metadata API and its legacy-compatible opt-in are described in the
[API reference](../reference/api.md#integration-capability-status-and-task-write-back).

Sources combines repository repair with knowledge-store
registration, refresh and disconnect. A repository repair row offers the same
acquisition and retained-checkout picker. **Use this copy** fills the repair
path; the separate bind action verifies the current declared resource before
recording its location. Selection does not change the primary resource. See [knowledge sources](knowledge.md#project-files--folder-and-repositories).
**Add a repository** also works for blank and knowledge-first Projects. Acquire
or reuse a copy, choose **Use this copy**, then confirm **Attach repository**.
The existing primary resource, working directory and knowledge configuration are
preserved. The optional **Use this repository for code work in this Project**
checkbox explicitly selects its verified repository-relative execution root;
it is unchecked initially and does not promote or remove an existing primary resource.
An identity with no existing resources requires an explicit code-work choice,
because its first repository would otherwise become the execution fallback.
Changing where Agent work starts affects new Sessions. An existing qualified
Session keeps its original directory while that directory remains a verified
resource of the same Project incarnation. Detaching or changing that resource,
replacing its directory with a symlink, or replacing the Project can prevent
continuation; Station does not silently move the chat to the new default.
Older Sessions without verified Project identity cannot gain that authority
from the current slug.

Attachment checks the expected portable identity and immutable local Project ID.
A changed Project or binding is refused instead of overwriting it. If the
response is lost, **Retry saved attachment** repeats the same selection. A
binding can be recorded before manifest publication; inspect Sources after an
uncertain result. Retrying the same intent recovers it without another clone.
This attaches repository resources; it does not run setup or grant remote Git
credentials to an Agent.

See the [API contract](../reference/api.md#repository-acquisition).

## Review local repository setup

Repository acquisition and attachment run no setup. After creating the Project,
open **Files → Folder and repositories → Where new chats start → Optional
repository setup**. Enter a command you
trust, its deadline (1–600 seconds; 30 by default), and the execution-directory-relative
files that affect it. Include manifests, lockfiles and any invoked scripts.
**Preview setup** records the exact command, deadline, current execution root,
Git commit and file hashes; absent declared inputs are recorded too. Nothing
runs at preview. Check these facts, then select **I authorize this exact command
on this Station** and **Run reviewed setup**.

This is an operator action using this host account, network and credentials.
Do not put secrets in command text. It is not a sandbox, collaborator grant or
portable recipe. Reviewed setup currently requires POSIX process groups;
Windows operators can use their terminal. Output is bounded to 1 MiB per stream
and is not retained. On the reviewed deadline, the runner stops the process
group. When the shell exits it also retires same-group background children.
Processes that deliberately leave that group are outside this control.

Station retains an operation before starting the command. **Check setup outcome**
reads it; reload or a lost response does not run it again. A failed command can
leave partial effects. After an abrupt server exit, the outcome is **uncertain**
and a command may still be running: inspect the workspace and processes before
explicitly starting a new preview. The live runner's deadline does not survive
a forcibly killed server. Station never rolls back files or retries a started
operation automatically.

Changed declared inputs, Git HEAD or execution root make a preview stale; a
successful receipt also becomes stale when its observed post-command inputs
change. Existing Agent edits are preserved. The check does not track environment,
remote dependencies or undeclared files, and cannot fence a concurrent writer
after inspection. A successful exit certifies only that command's observed
outcome, not build/test readiness or protected execution. Each input is a regular
file of at most 1 MiB, with 32 files and 8 MiB total per preview. Receipts have a
64 KiB serialized limit, including reserved outcome space; history is limited to
1,000 operations per Station. The browser retains its setup selection by Station
and account. Portable preparation and reproducible recipes remain owned by
[#2875](https://github.com/kontourai/station/issues/2875) and
[#3759](https://github.com/kontourai/station/issues/3759).

## Integrations from MCP subregistries

Open **Customize › Tools › Add tool server › From the list** to see Station's
curated MCP servers and other configured sources. Each listing explains what
Station checked.

| Label | What it means |
| --- | --- |
| **Checked by Station** | Station checked the endpoint and sign-in. |
| **Needs your own sign-in app** | Register an app with the provider and enter its authorization server and client ID. Once the server is saved, you can link a client secret from your selected secret store. |
| **Not checked by Station** | The listing comes from a source Station has not checked. |
| **Not available yet** | The listing explains why it cannot be added. |

Open an available listing to see its sign-in mode and any vendor launch stage.
**Details** shows the server name, version, endpoint and check date. **Add and
check** saves the server turned off and reports its check outcome. To give
agents access, **Turn on** the server and choose **Give it to agents**. If the
server needs sign-in, open its saved settings and choose **Connect your
account**. The [curation design](../design/mcp-subregistry-curation.md) describes
the original qualification evidence.

For a server that runs on this computer, **Add and run a check** runs the
program with Station's access. Enter one argument per line. Station keeps
spaces within a line as part of that argument. Put secrets in the secure
Environment fields. Reference them as `${NAME}`, either on their
own or inside an argument such as `Authorization: Bearer ${TOKEN}`. Station
substitutes the stored value just before it starts the program. Saved settings,
ordinary exports and the launch review show the reference. Other programs on
this computer can see the filled-in value on the command line while the
server runs. Prefer supplying the secret through the environment when the
program supports it. If the referenced secure field has no value, Station stops
before starting the program. Open the tool server and fill in the missing secure
field under **Environment**.

Station refuses known token prefixes and common credential syntax in headers,
flags, environment assignments, JSON arguments and URLs. Ordinary flags,
paths, headers and JSON stay visible. A **Move** suggestion lets you put a
possible secret in a secure field or **Keep as setting**. If an older launch
has a hidden argument, open **Advanced** and choose **Move to secure fields**
or **Replace arguments**. Moving keeps the same argument for the next launch.
Replace the arguments if any stored entry is invalid or Station cannot
classify the launch. Use **Raw JSON** to edit an argument with a line break.

Changing a local launch or adding, replacing, or removing a saved environment
variable turns the server off. Review the saved settings and choose **Check
now** before turning it on.

An operator can add one more subregistry with `STATION_MCP_SUBREGISTRY_URL`.
Its entries are unqualified. When it cannot be reached, its last saved copy
is shown as offline and cannot be added from until it is refreshed. A
catalog entry pointing at this host or a private network (for example
loopback, a private range or `localhost`) cannot be added unless the operator
sets `STATION_MCP_SUBREGISTRY_ALLOW_PRIVATE_ADDRESSES=1`. The same check runs
on every address the server's name resolves to when Station connects, so a
name that later points at a private address is refused.

On a machine whose [managed policy](managed-policy.md#capability-switches)
sets `limits.registries.allowedUrls`, a subregistry URL that is not listed is
never fetched; its row shows the policy's message and nothing can be added
from it. With `unsignedPackages: false`, no entry can be added from it at all,
because a tool-server definition carries no signature. Station's curated
servers are unaffected.

For desktop guidance, the [Freefall example](../../examples/freefall/README.md)
shows a local tool server restricted to Guide, status and session stop. Review
the screen access and sharing implications before giving it to an Agent.

### Tools after untrusted content

Some servers return content written by others, such as email. In a
Station-engine turn that has read such content, Station asks before running
a tool, even one the Agent auto-approves, unless the tool's trusted server
declares it read-only. For Claude Code, Codex and ACP, Station applies the
same permission to the MCP calls it carries (station-control and servers
signed in through Station); **Other engines** in a server's trust settings
shows when an engine connects to the server directly, where Station can't
gate its calls. A server classified untrusted cannot exempt its own
tools that way unless you set `trustReadOnlyHints`.

Station defaults external integrations outside its bundled curated catalog to
`trusted`. The bundled catalog supplies Station's reviewed classification;
for example, Gmail is untrusted. Plugins, external registries and CLI imports
cannot supply trust settings. Existing integrations without a classification
were already treated as trusted, so upgrading does not change that behavior.
Your trust settings and receipts survive a plugin retiring and later
reintroducing the same integration. Deleting an integration yourself removes
its saved trust settings and receipts.

Older saved trust settings that allow more than Station's defaults, and
whose owner Station cannot confirm, are not applied. The server stays off and
shows **Needs your review** in **Customize → Tools**. Choose **Keep these
settings** or **Use Station defaults**; either records a receipt with your
name.

Open a server in **Customize → Tools** to change its classification,
default, individual tool permissions, and read-only hints. The panel shows
the recorded change history. For a writable integration, you can also save
`contentTrust: "untrusted"` through the operator-gated `PUT /api/integrations/:id`
API. The API records a receipt for the person making the change. Integration
JSON can also be edited locally, without a receipt.
An unrecorded local edit is not protected from a later plugin publication;
use the API for a persistent person choice.
Live Agent Plugin contributions accept these trust fields through the same API;
their command and endpoint remain package-owned. For example:

```json
{
  "contentTrust": "untrusted",
  "untrustedContentPermissions": {
    "default": "ask",
    "tools": { "create_issue": "allow", "send_message": "deny" }
  }
}
```

`allow` means untrusted content adds no question and the tool's usual
permission applies; `deny` refuses. Set `contentTrust` to `trusted` for a
server whose content you trust. API edits record the authenticated person.
The same per-tool permissions apply to Station's installed built-ins: use the
integration API for `bash`, `file-editor`, or `http-request`, with tool keys
`bash`, `fileEditor`, or `http_request` respectively. If a tool's loaded
identity cannot be verified, Station asks rather than applying its allow entry.
Once a conversation has read such content, its later turns keep asking, even
after a restart, until the operator clears the mark with
`POST /api/integrations/untrusted-content/conversations/:id/clear`, which
records who cleared it.
Delegated children share the mark both ways. Station's own engine also marks
turns sent from untrusted MCP prompts. Prompt steering and prompt sends to
another Station or an external engine are refused until their origin can be
carried safely; see the
[coverage notes](../design/mcp-subregistry-curation.md#coverage-and-gaps).
An unconfirmed MCP prompt send is not automatically replayed; inspect the
conversation before running it again. Prompt receipts expire after ten minutes
or a Station restart, so an expired prompt must be run again.

Reading the web counts too. A conversation is marked when Claude Code's
`WebFetch` or `WebSearch` returns, when Codex completes a web search, when an
ACP engine runs a tool it labels as a fetch, when the Station engine's HTTP
request returns, and when an agent reads or drives a page with Station's
browser tools. muse web reads are not seen, and no engine's shell downloads
(`curl`, `wget`) are. `GET /api/integrations/untrusted-content/coverage`
lists this per engine.

After the mark, Station denies writes to known instruction-file and git-hook
locations by path, as a best-effort early check. In that conversation and the
conversations it delegates to, it refuses writes, moves and copies into:

- `AGENTS.md`, `CLAUDE.md` and their local or override forms, at any depth;
- anything under `.agents/`, `.claude/` or `.codex/`;
- `.mcp.json`;
- a repository's hooks and configuration (`.git/hooks`, `.git/config`,
  `.githooks`, `.husky`, and the folder git reports as `core.hooksPath`).

A shell command that names one of these, changes git configuration, or gives
git an option that configures it or points it at another repository asks you
first. A delegated agent that reads the web marks the agent that delegated to
it when its result comes back. To make such a change yourself, edit the file
directly or clear the mark.

**This does not contain git hook execution.** Each of these ways around it has
run a planted hook after a mark:

- a `core.hooksPath` that points outside the repository;
- a bare repository;
- a repository nested inside a hooks folder;
- a hooks folder reached through a symlink;
- a writable `[include]` file that changes `core.hooksPath`;
- git run inside a quoted `sh -c "…"` command or through a shell alias.

Codex's own file edits and commands are not checked at all. Enforcement at the
operating-system level is tracked in
[#4860](https://github.com/kontourai/station/issues/4860); see the
[coverage notes](../design/mcp-subregistry-curation.md#coverage-and-gaps).

## Check a tool server’s event types

Open a saved, enabled HTTP tool server in **Customize → Tools** and choose
**Check events**. The Station operator can use this action on a connection
with a shared account. Station checks the server using that connection and
lists the event types it advertises. Choose **Read events** beside an event type
to read a page and expand an event's data. **Next page** continues from the
server's cursor and **Check again** looks for later events. A message above the
results identifies missing earlier events. Open **Live events** and choose
**Listen** for a live view. Stop listening or leave the dialog to close it.
Each connection lasts up to a minute. Choose **Listen** again to resume
from the last cursor. For OAuth, sign in to the server before checking its events.

Live events is an operator viewer. Authorized programs can discover, poll,
and stream the same events through the [Station integration API](../reference/api.md#check-an-integrations-event-catalog)
with the viewer closed. Use the cursor to resume a reader after it closes.

## Connect an OAuth MCP server to an Agent

Obtain the MCP endpoint from the remote server's connection
settings, for example `https://workspace.example/mcp`. The server must support
OAuth and the Station host must be able to reach that address.

1. In **Customize → Tools → Add tool server → Your own**, paste the address
   into **Config**. Enter a name and review the Streamable HTTP address.
   Keep credentials out of the address. Choose **Add and check**, then **Turn on**.
2. Choose **Sign in** to open settings. Check which account the server uses.
   Custom servers use a shared Station account by default. Each Agent you add
   can use the permissions you grant that account. Choose **Sign in → Open
   sign-in page** (or **Connect your account** for a
   source configured for personal accounts). Station discovers the
   OAuth metadata and registers its client automatically; no client secret is
   needed for servers that support dynamic registration. For a server that
   does not, see [Use your own OAuth client](#use-your-own-oauth-client).
3. Follow the remote server's approval flow. If it requires a pairing code,
   obtain one from the workspace's connection settings; otherwise approve from
   an authorized signed-in browser. Choose the access level you intend to grant.
4. Copy the complete redirected localhost URL, even if the page does not load.
   Paste it into Station's **Redirected URL** and choose **Finish sign-in**.
   Station accepts the code and state through its authenticated paste-back route.
5. Under **Used by**, choose **Add to agent**, select eligible Agents and
   choose **Add to agents**. You can also attach the saved source in the
   Agent's **Tools** settings. Start a new session to use the server's tools.
   Use the same saved server to give another Agent access later.

### Read work from another environment

Choose read-only access when the remote server offers it. In a new Station
Session, ask the Agent to list projects or conversations using the tools
the server supplies. A loopback URL reaches a server on the Station host.
For a server on a different host, use an HTTPS address Station can reach.

When the remote server offers environment discovery, use the environment
ID it returns when calling tools that accept that selector. Manage access
and links on the remote server that issued them.

A custom integration uses the shared Station account by default. For sources
configured for personal accounts, Station selects the session owner's Project account first, then their personal
account. A shared account is used for a personal integration only when its
settings explicitly allow that fallback. ACP engines do not support this
connected-account delivery.

Before launching Claude Code or Codex, Station checks that each known OAuth
integration has a usable account. A missing token or an OAuth grant/client rejection
during a required refresh refuses launch with **needs sign-in** and the deterministic
`mcp_sign_in_required` code. No engine session has started for that refusal.
The chat offers **Sign in to tool**, which opens **Customize → Tools**.
When a server issues an access token without a refresh token, Station uses it
until it expires or the server rejects it, then asks you to sign in again.

Station gives the engine a loopback MCP proxy URL carrying a Station credential,
scoped to that session and integration. The agent can read this proxy credential
(including in engine configuration or argv). The route requires a loopback socket
peer and this credential for that integration. A same-host reverse proxy or
Tailscale Serve also presents a loopback peer; the credential remains the
authorization gate, so this check does not prove that the original caller is local. The credential expires after 12 hours and is revoked when the
session ends or its engine restarts. A session that reaches this limit needs a
new engine session. Station does not put the remote access or refresh token in
engine argv, environment or MCP configuration. Other stdio MCP children do not
inherit the remote token. Proxy request bodies are limited to 8 MiB (HTTP 413
on overflow); remote protocol-negotiation error bodies are limited to 64 KiB.
Both limits refuse oversized bodies rather than truncating them.
Remote HTTP 4xx/5xx errors retain their status with sanitized JSON-RPC error
text, except upstream 401: Station refreshes once, then returns HTTP 403 with
“Open Customize › Tools” needs-sign-in guidance if authorization is missing
or rejected again. That response has no `WWW-Authenticate` and does not invite
the engine to discover OAuth on Station. Transient refresh unavailability
returns HTTP 503. Invalid, expired or revoked proxy credentials return HTTP 401
when a request arrives. A credential revoked while its request is in flight
returns HTTP 502 instead, and the remote result is not forwarded. Remote
redirects (301, 302, 303, 307 and 308) are refused and never followed; like
other remote 3xx responses (including 304), they return HTTP 502. A GET refusal
with HTTP 405 (and `Allow`, when supplied) tells the engine there is no optional
SSE stream. Remote 429 forwards `Retry-After`. Remote authentication headers,
cookies and error prose are never forwarded to the engine.

A start command that fails after the engine created its Session revokes
its proxy credentials and attempts to stop that Session. This covers recording
the start, attachment, the check that the start is still current (an aborted
start, or an adapter replaced while starting) and binding. If the stop fails or
times out, Station logs the cleanup failure and preserves the original start
error and ownership; it does not retire a current adapter or stop unrelated
Sessions. Only a replaced adapter may be retired, so an aborted start on a
current adapter whose stop fails no longer retires that adapter. The Session
whose stop failed is recorded as failed, not `ready`, and refuses every turn
and command; it stays that way until its engine exits. Station has no control
to kill a single Session's engine process, so that process can keep running
until it exits or the adapter is restarted or retired. Its tool calls fail
with HTTP 401 from the proxy in the meantime. An indeterminate
accepted-receipt write retains the known Session for reconciliation and must
not be retried automatically.

New Project Sessions record a canonical cwd. This prevents an unchanged symlink
alias from causing “workspace directory changed” at the first turn; that error
is a per-turn validation failure, outside start-command cleanup. An explicit cwd
that is a symlink inside the Project pointing outside it is refused as
`outside_project`. Existing Sessions that recorded a symlinked cwd with a
`localProjectId` remain refused per turn: start a new Session to record the
canonical directory.

Station injects the remote bearer when forwarding HTTP or SSE traffic. It checks
known access-token expiry before each request, refreshing within two minutes of
expiry when possible, and retries once after a remote 401 with a refreshed token.
Tokens with unknown expiry, including older accounts without an issue-time stamp,
remain usable until the remote rejects them. All authenticated Station MCP clients
and probes share one in-process refresh flight for the same account. Conditional
publication re-reads a concurrent writer's winning credential; disconnects cannot
be overwritten by a late refresh. This does not coordinate separate Station
processes operating the same home.

A transient refresh failure (including a server outage, network error or timeout)
preserves the account. During early refresh, an access token that is still valid
remains usable; an expired or rejected token returns a retryable connection error.
After a transient failure, Station waits 30 seconds before another ordinary refresh
for that account. Requests during this cooldown immediately reuse a still-valid token
or fail with the retryable error without contacting the token endpoint. A remote 401
may force one refresh during the cooldown.
Only OAuth `invalid_grant`, `invalid_client` or `unauthorized_client` rejections,
missing refresh material (token, discovery or client information), or repeated
remote MCP 401 responses produce an MCP **needs sign-in** error
and updates integration authorization health. A conditional account marker holds
failed credentials at needs-sign-in until fresh consent replaces them; later tool
requests do not repeatedly send the failed refresh grant. Open the integration's account
panel, sign in again and start a new session. A provider controls consent and
refresh lifetimes; Station does not promise a fixed remote-server sign-in lifetime.
Non-standard token-endpoint failures, including HTTP 400 with a text body, HTTP 401
with an empty body, malformed HTTP 200 responses and OAuth `invalid_request`,
are treated as transient and do not request sign-in again. They preserve consent
and show as temporarily unavailable when the access token cannot be used. You can
reconnect manually from the integration's account panel if the failure persists.

### Use your own OAuth client

Some remote MCP servers do not register clients automatically. Google's Gmail
MCP server and Slack's MCP server are examples: each expects a client that you
registered with the provider ahead of time. Station picks a client in the order
the MCP authorization specification gives:

1. A **client ID** you configured (a pre-registered client).
2. A **client metadata URL** you configured, only when the authorization server
   advertises `client_id_metadata_document_supported`. The URL is the client ID
   and must be an HTTPS URL with a path. Station does not host a metadata
   document, and none is configured by default. A deployment can set one for
   every integration without its own client through
   [`STATION_OAUTH_CLIENT_METADATA_URL`](../reference/env-vars.md); an
   integration's own client ID or metadata URL takes precedence.
3. Dynamic Client Registration, when the server offers it.

If none of those applies, sign-in stops before contacting the token endpoint.
The integration shows **Client ID required** and the authorization state
`client-id-required`; add a client ID and sign in again.

Configure the client under **Use your own OAuth client** in the integration's
settings:

- **Client ID**: the ID the provider issued.
- **Authorization server (recommended)**: shown for every remote integration,
  outside the folded client fields. It is the `issuer` of the authorization
  server, exactly as its OAuth metadata states it (an HTTPS URL), and Station
  signs in only with that server. It is required with a client ID, public or
  confidential; see [Authorization server binding](#authorization-server-binding).
  Without a client ID it pins dynamic registration and the metadata document
  to that server from the first sign-in on (see below).
- **Client secret**: a confidential client's secret, chosen from a shared secret
  binding (keychain, 1Password or environment). Create the binding under
  **Advanced: Secret bindings** first, declare the authorization server and save
  the integration, then choose the binding and **Bind**. The integration stores only the binding id. The secret is read for
  each token request and sent with the method the server advertises
  (`client_secret_basic`, then `client_secret_post`). It is never written to
  `integration.json`, the credential store or logs. A public client leaves this
  empty. A configured secret that cannot be read refuses sign-in and refresh;
  Station does not fall back to a public client.
- **Default scopes**: one per line (spaces also separate them). They prefill the
  **Scopes** field in the sign-in panel and replace the scopes the server
  advertises. A manifest or `integration.json` can supply them.
- **Client metadata URL**: optional; see the order above.

Which access to grant is the choice of the person signing in, not Station's.
The sign-in panel's **Scopes** field starts with the integration's default
scopes; add or remove scopes there before **Sign in** or **Connect your
account**. Station requests exactly that list for that sign-in, including when
it registers a client dynamically, and does not write it back as the default.
Clearing the field requests the server's advertised scopes instead of the
default. When that sign-in completes, Station remembers the choice for your
own account (for a Project-scoped account, that Project's), and the field
starts from it next time instead of the default. An abandoned sign-in
remembers nothing, another person never sees your choice, and disconnecting
forgets it. Station checks only that each scope is a well-formed OAuth scope (at
most 32 distinct values); the provider decides what each scope allows.

#### Authorization server binding

A remote MCP server names its authorization server in its resource metadata
(RFC 9728). If that server were compromised or changed, it could name a
different authorization server, which would then receive the client secret
at its token endpoint ([GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h)).
Station therefore uses a pre-registered client only with the **Authorization
server** the operator declared. The check reads configuration, not anything a
sign-in wrote, so it holds for every person, every Project, after a disconnect
and for concurrent sign-ins. A mismatch stops sign-in and refresh before the
secret is read.

A client secret cannot be bound without a declared authorization server, and
a bound secret pins both the authorization server and the endpoint: unbind the
secret before changing either. A public pre-registered client needs a
declared authorization server too. It has no secret to give away, but without
an anchor a compromised resource could stage a mix-up: send a person to the
honest authorization page while naming its own token endpoint, then redeem
the code and PKCE verifier Station sends there.

Two independent layers enforce this:

- **The integration writers.** The shared integration writer applies these
  rules to the settings, the API, registry installs, a plugin's required
  tools and the binding operations. A plugin's bundled integrations are
  checked against the same rules inside locked publication on install, update,
  rollback and restore; bundled binding references are refused. The CLI import
  checks them before writing. Registry, plugin and imported definitions never
  carry a secret binding, and a source with a bound secret cannot be replaced
  from a registry; unbind first.
- **The secret's own grant.** Binding records three things: the authorization
  server, the MCP server URL, and the integration's instance identity. Station
  creates the instance identity when the integration is first saved, keeps it
  beside the definition where no definition, registry, plugin or import can
  set it, and deletes it with the integration. Station releases the client
  secret only to an integration that still matches all three, and checks this
  at every token request, the code exchange and each refresh included. A
  definition naming another server or URL, written by any path (a restored
  backup or a hand edit included), cannot use the secret. Neither can an
  integration deleted and recreated with the exact same id, server and URL: it
  is a new instance, so the old grant no longer applies and the secret must be
  bound again. A secret revoked or unbound during a sign-in stops that sign-in
  at its code exchange.

When two sign-ins overlap on one account, each saves its tokens together with
the client that obtained them, and only if the stored client is still the one
it started from. The later one is refused with a request to sign in again, so
an account never holds tokens from one client next to another client.

Station also checks the `iss` in the authorization response (RFC 9207). A
response whose `iss` differs from the server sign-in started at is refused
before the code is sent anywhere, and when that server advertises
`authorization_response_iss_parameter_supported`, a response without `iss`
is refused.

**Dynamic Client Registration without a declared server.** With no client ID
and no declared **Authorization server**, the first sign-in that completes
pins the authorization server it used, for that MCP server URL. The pin is
kept beside the integration where no definition, registry, plugin or import
can set it (a plugin file with the same name in any letter case or Unicode
form is refused), and it is shared by everyone who signs in. After that, any other
server is refused before Station registers a client or redirects anyone, for
every person, after disconnects and across overlapping sign-ins. Every request
that carries client or grant material to an authorization server (client
registration, code exchange, refresh) is checked immediately before it is
sent, under a per-integration lock that establishing the pin also takes. A
sign-in that was already open when the pin was set is therefore refused
before its registration, code or verifier is sent, whatever point it had
reached. A sign-in
pins only when its code exchange succeeds, so a hostile first attempt that
fails the `iss` check pins nothing. The first completed sign-in is still
trust-on-first-use: if the resource is already compromised then, and the
honest server omits `iss`, that one sign-in can be misdirected. Declaring the
**Authorization server** removes even that. Changing the MCP server URL starts
a new pin, and deleting the integration removes it.

Changing the client ID, authorization server or metadata URL clears the
integration's tokens, because they belong to the client that obtained them;
everyone signs in again.
Raw integration JSON cannot set the binding; only the secret-binding routes can.

The client identifies the app, not a person. Everyone who signs in uses the same
client. Tokens keep the integration's account ownership: for a source configured
for personal accounts, each person's tokens stay in their own bucket, and the
shared account is used only when the fallback is explicitly allowed. A person-owned
secret binding cannot be bound as a client secret.

#### Example: Gmail MCP server (Developer Preview)

Google's Gmail MCP server (`https://gmailmcp.googleapis.com/mcp/v1`) is a
Developer Preview. Its behavior, scopes and client requirements may change, and
Google's preview terms apply. Station has fixture tests for this flow. A live sign-in against
Google is **NOT_VERIFIED**.

1. In a Google Cloud project you own, follow Google's Gmail MCP preview
   instructions to enable access, configure the OAuth consent screen and create
   the OAuth client type the preview requires. Add Station's redirect URI,
   `http://127.0.0.1:<port>/integrations/<id>/oauth/callback`, where `<port>`
   is the Station server port and `<id>` the integration id.
2. Create the integration with connection type **HTTP** and the endpoint above.
3. Under **Use your own OAuth client**, enter the client ID and the
   **Authorization server**: the `issuer` in the authorization server metadata
   that the Gmail MCP server's resource metadata names. Google documents
   `https://accounts.google.com` as its OAuth issuer; confirm it against that
   metadata. Optionally add **Default scopes**. Save.
4. If the client has a secret, store it as a secret binding and **Bind** it.
5. Sign in as in the steps above, choosing the scopes you want to grant.

Vendor facts, as Google documents the preview at the time of writing: the Gmail
MCP server offers only `https://www.googleapis.com/auth/gmail.readonly` and
`https://www.googleapis.com/auth/gmail.compose`. Station doesn't restrict this
list; the provider does. Starting with `gmail.readonly` and adding
`gmail.compose` when an Agent needs to draft mail is one reasonable approach,
not a Station requirement.

Implementation: [client selection](../../src-server/services/plugins/tool-server-oauth.ts),
[client-secret binding](../../src-server/services/secrets/secret-binding-administration.ts)
and [settings](../../src-ui/src/views/integrations/OAuthClientSection.tsx).
Evidence: [fake authorization server tests](../../src-server/services/plugins/__tests__/tool-server-oauth-client-registration.test.ts).

Known limitation: tool-server credentials are plaintext JSON with mode `0600` in
`<home>/security/tool-server-credentials.json` (personal accounts use
`tool-server-principal-credentials.json` in the same directory). A process running
as the Station user, including an agent outside the macOS Seatbelt confinement,
can read these files and obtain remote tokens. The proxy avoids delivering those
tokens to engines; it does not encrypt credentials at rest or isolate them from
same-user filesystem access. This is a pre-existing Station-wide storage property.

Implementation: [account selection and proxy binding](../../src-server/services/plugins/engine-mcp-oauth.ts),
[loopback proxy](../../src-server/routes/mcp/engine-oauth-proxy-route.ts),
[shared refresh owner](../../src-server/services/plugins/tool-server-oauth.ts),
[Claude delivery](../../src-server/providers/adapters/claude-mcp-passthrough.ts),
and [Codex delivery](../../src-server/providers/adapters/codex-mcp-passthrough.ts).
Local fixture evidence covers MCP tool calls through the proxy, account selection,
refresh and conditional publication, mid-session expiry/401, scope refusals,
launch refusal and confined Claude configuration delivery. These are local checks;
live provider acceptance of the proxy design is **NOT_VERIFIED**.
The [account sign-in capture](../learn/media/oauth-mcp-sign-in-comparison.png)
shows the shared Station account and editable scopes in the tool server editor.
The [tool assignment capture](../learn/media/oauth-mcp-picker-comparison.png)
shows an earlier version of the Agent picker. Both use mounted browser
components with sample API responses and end before a remote sign-in or tool call.

## Developer services and computers

Each relationship has one clear home:

- **Engines** lists, below the engines, **Tools on** the computer Station runs
  on. Git and GitHub show their status, including the signed-in GitHub account.
  Each offers an action when needed, such as **Install Git**, **Set up GitHub**,
  **Sign in** or **Sign out**. During a download you may see **Stop**.
  Only the Station operator sees it. A Project's repositories and the list of
  your GitHub repositories name the account and link here, because the sign-in
  belongs to the computer. Signing out needs the internet, since GitHub withdraws
  the sign-in too; without it Station says that it didn't work, and you stay
  signed in.
- **Computers** combines saved Station and SSH relationships. Its rows distinguish
  authorization from observed reachability. **Add computer** asks whether to
  invite a device, connect another Station, or run work over SSH. Connecting a
  Station opens the same destination and independent-access journey as
  **Connect a Station** in the Station manager.
- **Tools** manages MCP tool-server integrations and their prerequisites.
  Installing a CLI or saving an integration does not by itself prove its login
  or tool availability.
  For a saved integration configured to use personal accounts, **Your account**
  shows whether tools use your account, a Project-specific account, an explicitly
  allowed shared account, or no account. Choose **Connect your account**, then
  **Open sign-in page**. Complete consent and paste the full redirected localhost
  URL into **Redirected URL**, even if that localhost page does not load. Choose
  **Finish sign-in** to submit it through Station's authenticated callback route.
  The field clears on submission. **Disconnect your account** removes your
  account for this integration without deleting the integration or another
  person's account. Save definition changes before managing the account.
  These controls expose the existing remote manual OAuth flow; they do not add
  hosted, unattended or membership-revocation support to personal credentials.
- **Knowledge** shows the search model and index status, links to each Project and **Your knowledge**, and lists index storage under **Advanced**. Turn on [Scoped recall](knowledge.md#scoped-recall-preview) to search across file sources, look up Tasks and messages, or add a personal note here.
- When an agent tool depends on a disconnected tool server, **Repair
  connection** opens that exact server. Station does not label the tool
  available or ask the user to add it first.
- A stdio MCP integration can bind a named child environment variable to a
  local Datum reference. The binding is granted to that exact integration and
  materialized only while a fresh child is established; Station-control and
  non-stdio transports reject authored bindings. A stored legacy credential is
  removed only after a fresh bound child succeeds.
  Native foreground invocations select Project-narrowed credentials using the
  trusted invocation's active Project, including for a global Agent whose tools
  were already loaded. The authored Agent's Project ownership is unchanged.
  Calls without that foreground context retain the authored-Project fallback;
  global background/scheduled Project credential context is not established by
  this path. Disconnect is checked again by subsequent retained-tool calls.

## Invite a device from a terminal

`station environment offer` (`station-nightly environment offer` for Nightly)
prints a one-time pairing code, QR and link for the Station running on this
computer, whether `station start` or the desktop app started it: both leave a
record in the Station home that the command reads, and remove it when that
Station stops. Run it with the same home and channel as that Station.

A plain offer carries a loopback address, which a phone cannot reach. With
`--tailscale` the command publishes this Station on your tailnet through
Tailscale Serve, using the Tailscale app on macOS even when `tailscale` is not
on PATH. It reuses an HTTPS address that already serves this Station;
otherwise it takes HTTPS port 443, or, when another app holds 443, the first
free port of 8443, 8444, 8445 and 10000, and prints which one it chose. It never
replaces a mapping that serves something else. `--tailscale-serve-port=<port>`
asks for exactly one port and refuses when that port is taken. The address it
publishes serves only this Station, so Station accepts it as its own origin
without an `--allowed-origin` setting
([peer enrollment](#saved-station-addresses) uses the same rule). Remove the
mapping with the `tailscale serve --https=<port> off` command the offer prints.
See the [CLI reference](../reference/cli.md#environment) for every flag.

## Pairing scopes on this computer

Device-pairing scopes apply to protected HTTP requests even when a desktop app
or CLI talks to Station on the same computer. A **Read-only** Device can view
and stream permitted state, but cannot mutate resources. Terminals
additionally require `terminal:operate` (or `terminal:observe` to watch) and a
device that belongs to the operator; **Standard** includes `terminal:operate`
along with read and operate. The operator changes an existing Device's
scope in place with **Devices with access** → the Device → **Change access**, or on
the Station host with `station environment access scope`; `access:manage` is
never granted this way. A phone or browser that uses Station's **Request
access** screen asks for full device access: Standard plus **Run commands**
and **Skip approval prompts**. Whoever approves enters the six digits from the
device. The two elevated permissions stay off unless somebody ticks them under
**Change**, where any other permission can be unticked too. Your own device
that may open a terminal can do both either way, and the approval says so. Only the operator (including one of the owner's own devices
with [owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02))
can approve the two elevated ones, or approve a host shell as the operator's
own device, which would give it owner standing; any other approver gives at
most what it holds. In
**Needs attention** the request is one line with **Review**, which opens the
details. In a paired browser, sign out of any Station account before signing
in with an enrolled operator passkey. Signing in or out of an account ends
that browser's operator sessions. On the consent origin you can enter the
number and confirm an ordinary pairing request. See [operator passkeys](operator-passkeys.md) for
setup and availability. (The share prompt's **Request pairing for this browser** still
asks for the full default grant; it says so on screen.) The requesting
screen says the same level, and a grant approved as asked is listed as
**Full device access**.

When Station asks **Whose device is this?**, choose **This is my device**
only for your own sign-in. For Tailscale the answer applies to everything
under that login. Review it under **Manage Station → Devices with access →
Tailscale sign-ins**. A device with limited access cannot give another
device more access than it has.

A Device may already hold `access:manage` from the historical default grant.
In **Change access**, **Read-only**, **Delegation** and **Standard** preserve
extra permissions, including that grant. **Participate in shared Projects**
replaces the grant with read and operate only. Station warns before saving
if this removes other permissions. The CLI drops `access:manage` on a scope
change and shows the before and after values. Once removed, it cannot be
added back through either editor.

An operator can separately grant **Manage device access** (`access:devices`)
to an already-paired Device. Its CLI and Devices with access panel can then list,
change scopes, revoke and remove revoked records remotely, using that Device's
own credential. Only the operator may grant or remove `access:devices`; it
never comes from pairing defaults, legacy `access:manage` or permission to use
full access. A person-bound Device also needs the Admin group ceiling. Account
sign-in and transport admission remain independent requirements. See the
[CLI setup](../reference/cli.md#environment).

A Device is listed under the name the Station stores for it, in the **Paired
devices** panel, the CLI and every approval. A new browser is named from its
system and browser, for example `Windows · Chrome`. A browser an earlier
release paired through a sign-in link may still be stored as `Station local UI`
or `Station local UI (2)`; it keeps that name, and the CLI selects it by that
name, until someone renames it from **Devices with access**. Starting the Station
never changes a stored name.

An operator can separately grant **Approve pairing requests** (`access:approve`).
This allows that Device to list, approve, or deny pending requests, without
Device-management access. A Device tied to a person keeps it only while that
person's Station group is Admin (#3557). Approving a device as the
operator's (**This is my device**) is the operator's alone. A pairing notification opens the exact request in
**Notifications**; opening it does not approve it. Devices without approval
authority see the trusted-Station remedy instead of decision controls.

The terminal and voice listeners allow direct loopback connections without
a credential. Voice then offers speech only. For authenticated voice, get a
single-use ticket from `POST /api/voice/sessions` and send it in the socket's
first authentication message. On a personal Station this requires the
operator's identity and voice permission. Account-bound devices and personal
access tokens cannot open a voice socket. Browser upgrades still need an
allowed Station Origin.
A read-only pairing is therefore not a sandbox against a local process. See
the [current transport matrix](../security/remote-access-threat-model.md#surface-matrix)
and the HTTP-scope rationale in
[the peer-pairing design decision](../design/station-peer-pairing.md#loopback-scopes-are-not-an-exception-station1198).

## Simplified setup program

Customize owns Engines, Providers, Tools and Knowledge; Computers keeps its own
page until the Station page replaces it. Settings explains where settings live
and routes setup to those owners. The
[shortcut editor](keyboard-shortcuts.md) remains a separate Settings task.
The original setup work was tracked in #1349–#1354; this historical sequence
does not define today's navigation or establish live provider compatibility.

---

## Route aliases

Customize, Skills and Tools each have a canonical route; the previously-shipped URLs listed below still work because navigation-store ingestion rewrites them to the canonical route via `getLegacyPathRedirect` (see `src-ui/src/app-shell/routing.ts`) before view resolution. Aliasing covers the paths in this table, not every historical URL (e.g. the pre-rename `/connections/runtimes` is not resolved).

| Concept | Canonical route | Aliases (still work) |
|---|---|---|
| Customize | `/customize` | `/connections`, `/customize/` |
| Providers (the Providers item) | `/customize/providers` | `/connections/models`, `/connections/providers`, `/manage/providers` |
| Engines, including custom local commands | `/customize/engines` | `/connections/engines`, `/connections/acp`, `/connections/agent-apps`, `/connections/agents` |
| Knowledge | `/customize/knowledge` | `/connections/knowledge`, `/developer/storage` |
| Computers (not a Customize item) | `/connections/computers` | `/connections/environments` |
| Skills | `/skills` and `/skills?tab=browse` | `/guidance`, `/commands`, `/playbooks`, `/prompts`, `/manage/prompts`, `/registry/skills` |
| Tool servers | `/customize/tools` and `/customize/tools/new?from=list` | `/connections/tools`, `/integrations`, `/tools`, `/manage/integrations`, `/registry/integrations` |
| Apps | `/apps/discover`, `/apps/library` | `/registry`, `/registry/plugins` and any other `/registry/<segment>…` that is not a catalogue page (Discover), `/plugins`, `/manage/plugins` (Library), each in one step |
| Catalogue pages | `/registry/layouts` and `/registry/kits` | `/registry/agents` (Agents) |

The connection section registry and `getPathForView` emit canonical routes.
Navigation ingestion also normalizes the listed aliases, including old deep
links. See the [section registry](../../src-ui/src/views/connections-hub/connection-sections.ts)
and [routing owner](../../src-ui/src/app-shell/routing.ts).

The invitation intake controller loads only on iOS and still waits for launch
delivery handling before starting protected roots. No-expiry links have no local
expiry timer. Longer finite deadlines are checked in bounded timer intervals,
so browser timer overflow cannot close a valid link early.

## Make this host discoverable on the LAN

On the Windows and macOS desktop apps, browsing is separately gated by the
**Desktop nearby discovery** setting (`desktopNearbyDiscovery`, in **Settings →
Host options**) on the currently selected, already-authorized Station. It
defaults to off; it replaced the `desktop-nearby` Feature Preview on December
21, 2026, and a Station that had that preview on starts with it on. The native
host checks that Station's authenticated admission route before preparation and
again before opening multicast sockets. **Find nearby Stations** (and **Nearby
Stations** in Connect a Station) appears only after that admission answers yes:
the app asks each time the Stations dialog or Connect a Station opens and again
when the selected Station changes. An older host, missing authorization,
an unreadable or disabled setting hides it and leaves QR and address entry as
they are; after turning the setting on, reopen the dialog. Disabling prevents the next scan; an already admitted scan remains
bounded to a five-second browse window. Shutdown confirmation can take another
1.5 seconds; unconfirmed shutdown keeps further scans unavailable until restart.
This is not the **Dynamic HTTPS routes** setting:
that switch controls publishing an HTTPS hint, not desktop browsing.

Windows and macOS share one desktop browser. It uses `mdns-sd` 0.22.0 on
private/link-local IPv4 interfaces, returns at most 32 untrusted hints, and
requires confirmed browser shutdown before another foreground request. On macOS
the first scan can raise the system Local Network prompt; the app declares
`NSLocalNetworkUsageDescription` and `NSBonjourServices` (`_station._tcp`) so the
prompt names its reason. Before each scan, macOS sends one mDNS query from a
plain socket; when Local Network access is denied (the send fails with
EHOSTUNREACH, EPERM or EACCES) the scan stops there and Nearby Stations says
to turn on Station in System Settings › Privacy & Security › Local Network,
instead of reporting that nothing was found. Linux desktop browsing
is not enabled. Neither multicast browsing nor advertisement implies discovery
across a Tailscale network.

The desktop [native browser](../../src-desktop/plugins/station-discovery/src/desktop.rs)
uses the existing [native adapter](../../src-ui/src/platform/native/connectionDiscovery.ts)
and shared candidate registry. [Selected-controller admission](../../src-desktop/src/desktop_discovery.rs)
checks the existing [Feature Preview registry](../../src-server/routes/system/feature-previews.ts);
it does not reuse an advertisement as credential authority.

On Android 17 and later, Station asks for local-network access before it starts
browsing. Answer the system permission prompt, return to Station, and choose
**Check again**. Permission admission and browsing have separate lifetimes: a
prompt cannot start a scan, and hiding Station still cancels an active scan.
Denied access leaves QR and manual connection choices available. Android's
implicit service picker is not used while a foreground scan is owned; its
Activity would pause Station and correctly cancel that scan. See Android's
[local-network permission contract](https://developer.android.com/reference/android/net/nsd/NsdManager).

On the host, open the Station page and, under **Devices with access**, turn on
**Let nearby devices find this Station** (Settings → Pairing links there).
This saved Station setting (`lanDiscoveryEnabled`) defaults to off. Only the
Station's local operator may change it. Enabling it exposes the Station service
name and local API address to nearby devices. On a
[loopback-only host](#loopback-only-hosts) it may instead share this computer's
tailnet address (its MagicDNS name and HTTPS port) with the local network, on
any Wi-Fi the computer joins, and the switch's description says so. The status below the switch is a
runtime observation: a saved enabled choice does not prove publication.
Discovery never changes the listener binding or firewall. Failed publication
reports an unavailable state without stopping Station. Check network permissions
and toggle off and on to retry. Private IPv4 LAN interfaces are supported; IPv6 listeners (including `::`, whose dual-stack reachability is not assumed)
and public-only listeners report unavailable.

<a id="loopback-only-hosts"></a>
A Station whose API listens only on loopback (`127.x` or `::1`), as the desktop
app does, cannot be reached from another device at a LAN address. Its Devices
with access section says so whether the switch is on or off ("This computer only
accepts local connections, so nearby devices can't reach it directly") and offers
**Connect a device**. With the switch on, such a Station advertises only when the
**Dynamic HTTPS routes** setting (`dynamicRoutePublications`) finds exactly one HTTPS app address this
Station owns: a Tailscale Serve mapping on this node's MagicDNS name whose every
handler proxies to this Station's API or UI port, with Funnel off. It then
publishes `_station._tcp` on every eligible private IPv4 interface with TXT
`v=1`, `transport=https` and `appOrigin=<that address>`, and the status reads
`published-app-origin` ("Nearby devices are pointed to https://… (they must be
on your tailnet)"). The SRV port is that address's own port, and the address
records are the LAN interfaces; neither is a listener, so clients connect only to
`appOrigin`. Without such an address the state stays `loopback-only` and nothing
is published. Tailscale is asked for the address every five seconds until it
gave the same one twice, then once a minute, and at once after Station itself
changed its Tailscale Serve mapping. So a mapping you change by hand can take up
to a minute to show. While there is no address (no mapping, or no usable
Tailscale), it is asked every 30 seconds. When
Tailscale answers that the address changed, the advertisement is replaced, and
when it answers that the address is gone (mapping removed, Funnel turned on,
several addresses, or the preview turned off), the advertisement is withdrawn. A
check that cannot answer (the CLI fails or times out, or Tailscale is offline,
as just after waking) keeps the current advertisement until one can. The advertisement makes this node's MagicDNS name visible on the
local network; devices that are not on the tailnet see it but cannot connect.

<a id="accept-connections-from-this-wi-fi"></a>
### Accept connections from this Wi-Fi

A loopback-only host can instead be reached on plain Wi-Fi, without Tailscale.
Devices with access on such a host shows **Accept connections from this
Wi-Fi** above **Let nearby devices find this Station**. It is a saved Station
setting (`lanListenerEnabled`, default off), which replaced the **Wi-Fi
connections** Feature Preview (`lan-listener`) on 2026-12-21. On the first
start after that upgrade, a home whose saved preview choice was not on turns a
saved `lanListenerEnabled` off once, and the listener stays closed until that
step finishes. Only the operator in person on
this computer (a home-possession credential, such as the desktop app's local
grant) may turn it on, never an agent and never a paired device, even one of
the owner's own over a tailnet, the relay or this Wi-Fi. Any owner may turn it
off. A [managed policy](managed-policy.md#network-exposure) without `remote`
clients refuses it; turning it off never is.

Turning it on records the network it was turned on for: the interface that
carries this computer's default route, its private subnet, and the MAC address
of that network's default gateway, read from the routing and ARP or neighbour
tables. It is kept in `config/lan-listener-network.json` in the Station home,
readable only by its owner, never sent anywhere, and removed when the setting
is turned off. The Wi-Fi name is not part of it: macOS withholds it from
processes without Location Services permission.

With both on, Station keeps its `127.0.0.1` API listener and adds one listener
on the default route interface's private IPv4 address (`10/8`, `172.16/12`,
`192.168/16`), on the same port, while this computer is on the recorded
network. It never binds a wildcard address, never another interface, and never
a tunnel, VPN, bridge or virtual adapter (`utun`, `ppp`, `ipsec`, `tun`, `tap`,
`wg`, `docker`, `br-`, `bridge`, `vmnet`, `veth`, `vboxnet` and similar,
and Windows adapters named for Hyper-V, WSL, VMware, VirtualBox, TAP,
WireGuard, Tailscale, ZeroTier or OpenVPN). A default route through one of them
(a full-tunnel VPN) leaves the listener closed. The desktop app still starts
its server with `STATION_HOST=127.0.0.1`: the server reads the saved setting
itself. The Wi-Fi listener serves the same app, so the same authentication
middleware applies, and it gets the same terminal capacity once it listens.

The network is checked every five seconds, as is the managed policy. On a different network (another subnet or interface, or the same
subnet behind another gateway) the listener closes, ends its connections and
the status reads "Paused: this computer is on a different network." with **Use
this network**, which records the current network and opens the listener
there. It needs the same local operator as turning the setting on
(`POST /config/lan-listener/network`). Back on the recorded network, it opens
again by itself. Losing the address or turning the setting off also closes
it. A port taken on that address is reported ("Port …
is in use. Station will try again.") and retried at the next check. The status
line under the switch names the address ("Devices on this network can connect
over unencrypted HTTP at 192.168.1.20:…"); `GET /config/app` reports it as
`lanListenerStatus` (an older host reports it only while its preview is on).

Traffic on these listeners is **unencrypted HTTP**: anyone on the same network
can observe it. A device on a Wi-Fi listener is a network peer, never this
computer: the desktop's local grant is refused there
(`local_grant_forbidden`), Station's own proxy attestation is honored only from
a loopback socket, and a browser sign-in made there never gets this computer's
home-possession standing. Connecting still needs a pairing code, an approved
access request, or a saved device credential. Selecting such a Station from Nearby on a
phone still asks for **Allow unencrypted** consent for that exact `http://`
origin. A supervised restart (`station start` handoff) does not carry these
listeners to the next generation: the old one closes them while draining and
the new one binds them at its first check, so Wi-Fi connections can be refused
for a few seconds.

With nearby discovery also on, `_station._tcp` is published on the address
that has the Wi-Fi listener, with that listener's port and TXT `v=1`,
`transport=http` (plus an `appOrigin` hint when the host also owns one HTTPS app
address), and the status reads `published`. When the Wi-Fi listener closes,
paused on another network included, the advertisement falls back to the
loopback-only behavior above.

The Node API publishes `_station._tcp.local` only after its listener binds,
using that listener's actual port. TXT contains `v=1` and `transport=http`.
The default-off **Dynamic HTTPS routes** setting can also publish an
`appOrigin` hint: an exact canonical HTTPS DNS origin for this Station's app.
The native adapter still requires a resolved private LAN endpoint, prefers a
valid HTTPS hint, and otherwise retains the legacy LAN URL. A `transport=https`
advertisement (a [loopback-only host](#loopback-only-hosts)) yields a candidate
only with a valid `appOrigin` and never falls back to the LAN address and port.
The adapter restricts address records and multicast sockets to private IPv4
interfaces reachable through the actual listener binding. A specific bind does
not advertise another interface. Disable, listener stop, port restart, and
shutdown withdraw the service and close its multicast sockets; cleanup waits at
most 1.5 seconds; the responder closes its sockets even if a goodbye send fails. Abrupt power loss can leave cached DNS-SD
records until their TTL expires. mDNS publication cannot prove another device
can reach the host through its firewall or Wi-Fi isolation.

Discovery names and addresses are untrusted hints, never identity or access
grants. Selecting a LAN HTTP result still requires explicit **Allow unencrypted**
consent for that exact origin and the existing host approval ceremony before a
connection can be saved or activated. An HTTPS hint still enters existing
Request Access and identity verification; it is not saved-route merge authority.
The advertisement contains no credentials, pairing token, or trusted identity.
The strict HTTPS pairing
QR flow remains available for remote access; LAN discovery does not enumerate
another app's tailnet inventory or change Tailscale settings.

The producer is owned by the [API listener lifecycle](../../src-server/runtime/bootstrap/station-http-server.ts)
and [LAN discovery controller](../../src-server/services/connections/lan-discovery.ts);
the [Wi-Fi listener controller](../../src-server/services/connections/lan-listener.ts)
owns the listeners [above](#accept-connections-from-this-wi-fi), and
[its network identity](../../src-server/services/connections/lan-network.ts)
decides where they may open.
Its saved intent and observed status are read through the authorized config API.


The producer pins `@homebridge/ciao` 1.3.12 and uses its supported responder
interface allowlist plus service `restrictedAddresses` and `disabledIpv6`
options. [The maintained pnpm patch](../../patches/homebridge-ciao-1.3.12.patch)
corrects two source-confirmed lifecycle errors in that exact upstream release:
`advertise()` previously resolved before announcement sends completed, and a
rejected goodbye could skip socket shutdown. The patch propagates probe and
announcement failure (including empty or partially failed send sets) to the caller,
closes sockets in shutdown's `finally`, and prevents pending binds from escaping
shutdown. It also removes the package's import-time `source-map-support/register`,
which replaced the server's stack-trace formatter: the first stack read then
parsed and cached the whole server bundle's source map, about 690 MB of heap
held for the life of the process
([test](../../src-server/services/connections/__tests__/ciao-stack-trace.test.ts)). An owner withdraws its own service before releasing a shared responder.
The [installed-package UDP tests](../../src-server/services/connections/__tests__/ciao-lifecycle.test.ts)
exercise those contracts through the real dependency. No runtime private fields
or DNS record overrides are used. Interface changes are checked every five
seconds; publication is rebuilt using the current eligible addresses.

<a id="suggested-tailscale-endpoints"></a>
Connect a device offers an existing HTTPS Tailscale Serve mapping as a route
only when this Station owns it: every handler on that listener proxies to this
Station's API or UI-proxy port, Funnel is off, and no raw TCP forward or
foreground session can replace it. A listener shared with another app (for
example `/` to Station and `/other/` to something else on port 443) is left
out, because a page served there is refused as `Origin` and the offered
address would then be turned away. The same rule decides what
`GET /api/system/routes` reports as `tailscale-https`, what
`GET /api/pairing/endpoint-suggestions` returns, and which addresses the
**Allowed addresses** list shows as Station's own. A shared origin can still be
allowed explicitly under **Station › Devices with access › Allowed
addresses**. `GET /api/pairing/endpoint-suggestions` requires the existing
pairing-management authority, revalidates the principal after lookup, and
returns at most eight canonical endpoints, or an empty list if the daemon
cannot establish one. The resolver caches reads for 30 seconds and checks this
node's MagicDNS name and Serve mappings. This proves daemon configuration, not
reachability from a phone. `ALLOWED_ORIGINS` is not used as mapping evidence.
Which Serve origin is trusted as this Station's own (see
[Saved Station addresses](#saved-station-addresses)) does not use this
30-second cache: that admission has its own single-flight daemon read, trusted
for at most 1 second from when it started, and refused when a reply comes
later than that, when the daemon fails, or when it takes more than 3 seconds.
No Tailscale configuration or listener binding is changed.

<a id="check-a-typed-address"></a>
An address typed into **Use another address** (or the address form) is checked
before it goes into a code. **Create pairing code** first calls
`POST /api/pairing/endpoint-check` with `{ "endpoint": "<https origin>" }`. The
host, not the browser, reads `<address>/.well-known/station/v1` (no
credentials, no redirects, 5 seconds for the whole read, 64 KiB) and compares
the environment id with its own. A loopback or unspecified address (127/8,
`localhost`, `0.0.0.0`, `::`, `::1` or an IPv4-mapped form) is refused before
any check, by the same rule on both sides. An answer that arrives after the
address was edited is dropped: nothing is shown and no code is made for it. For this node's own MagicDNS name it dials the node's Tailscale
address, as publishing does. When a different Station answers, or nothing
answers from this computer, the panel says so and offers **Create anyway**,
because a phone can sometimes reach an address its host cannot. An address the
Station already reported as a route is not checked again. A host without the
check (an older Station's `404`) or any other refusal makes the code unchecked,
as before. The route has the authority of creating the code and refuses agents
([route](../../src-server/runtime/routes/pairing-endpoint-check-route.ts)).

<a id="the-connect-a-device-screen"></a>
## The Connect a device screen

Choose **Connect a device** in the Station menu, Overview, Computers chooser
or command palette. On **Devices with access**, choose **Connect** beside the
page title. Station reads its reachable addresses from `GET /api/system/routes`
and opens straight to a code on the best one
([routes](../../packages/connect/src/core/pairingRoutes.ts)). The screen shows,
top to bottom:

- **Reach this Station through**, only when there are several HTTPS addresses,
  each with a short hint. With one, its address is shown under the code.
- The QR code. Under it, **Scan it with your phone’s Camera app. Opens
  Station** (or **Station Nightly**), with **Change**, which opens **More
  options** at the app choice. The QR code is a link for that app; a phone with
  only the other one installed opens nothing. The desktop app starts on its own
  channel. A browser page asks the Station it is connected to
  (`build.channel` in `GET /api/system/status`) and starts on Station Nightly
  for a Nightly Station, on Station otherwise
  ([`pairingAppChannel`](../../src-ui/src/components/OnboardingGate.tsx)).
- The pairing code, how long it lasts, **Copy link** and **Copy code**.
- **More options**: the access the code grants, **Scan with** (**Phone’s
  Camera app**, or **Station app: Scan a QR code**, which shows the raw payload
  for Station's own scanner) and **Station app on your phone** (Station or
  Station Nightly, with that channel's download links).

When a phone asks with the displayed code, its request replaces the code.
Check the number on that phone before approving. **Other access requests**
lets you review a different phone without replacing the code. Approval still
leaves the phone to finish connecting.

Under **Manage Station → Devices with access**, expand a device to see its
permissions without making changes. **Current permissions** reflect the
Station’s reported limits. **Saved permissions** describe the grant when the
Station has not reported effective access or a policy suspends the device.
Use **Change access** to edit the grant. Suspended devices and devices waiting
for owner confirmation stay on the management page and out of the count.
A device that can still act as a signed-in person during review stays in the count.

On the phone, the Camera app opens the Station app, which shows the offer and
asks to confirm. A phone already in Station chooses **Scan a QR code**; one
without a camera chooses **Enter a pairing code** and types the code and the
address under the QR code. A new phone's welcome leads with the Camera app
steps, then the inline code card, then **Scan a QR code**, **Find nearby
Stations** and the sample workspace
([welcome](../../src-ui/src/components/MobileWelcomeBoundary.tsx)). The words
come from `PAIRING_LABELS` in
[`pairing-copy.ts`](../../packages/contracts/src/pairing-copy.ts).

## Keep many tabs of one Station open

A browser shares about six connections between all tabs of one Station address,
and each tab uses at least one for live updates. So the tab you are using stays
connected, and hidden tabs let go. When you return to one, it catches up from
where it stopped.

- **All tabs hidden.** One stays connected, so notification sounds still play.
  Each notification sounds once. On an `http://` address other than `localhost`,
  another tab can take up to a minute to take over when that one closes.
- **Several windows side by side.** Two stay fully live. With more, the windows
  you are not using catch up about every 10 seconds. Click one to make it live.
- **A tab that is busy** with an upload, dictation, a queued message, or an open
  Browser or Device pane stays connected until it is done.

## Make this Station reachable from Connect a device

A pairing code needs an address a phone can reach. Because the code carries a
secret, the panel offers only HTTPS addresses on a host other than this
computer, best first; loopback is never offered. The desktop app's local
Station listens on `127.0.0.1` only, so until something such as Tailscale Serve
points at it there is no such address.

When there is none on a personal Station, the panel reads
`GET /api/pairing/reachability` and shows why, with the one action that fixes
it, instead of a blank address field:

| Diagnosis | What the panel says and offers |
| --- | --- |
| `no-tailscale` | Tailscale is missing (**Install Tailscale**), signed out or stopped (**Check again**). |
| `magicdns-off` | MagicDNS or HTTPS certificates are off for the tailnet (**Open Tailscale DNS settings**). |
| `serve-elsewhere` | Tailscale is sharing other apps on this computer, but not Station (**Make reachable on my tailnet** with Developer tools on). |
| `not-published` | Tailscale is ready and nothing serves this Station (**Make reachable on my tailnet** with Developer tools on). |
| `lan-http-only` | Only plain HTTP local-network addresses exist; a code needs HTTPS. |

When the Station listens only on this computer, the panel also says so, since
that is why no local-network address appears. **Use another address** keeps the
manual address field, and [checks a typed address](#check-a-typed-address)
before making the code.
When several HTTPS addresses exist, **Reach this Station through** lists each
with a short hint.

Everyone sees the diagnosis. **Make reachable on my tailnet** is one of the
Developer tools (**Settings → Advanced**): without them the panel explains and
offers **Use another address** only. This decides what the panel offers, not
who may publish; the Station still allows only the operator on this computer.

**Make reachable on my tailnet** calls `POST /api/pairing/reachability/tailnet`.
The Station:

1. Reads `tailscale status --json` and `tailscale serve status --json`, trying
   the macOS app bundle's command before `tailscale` on PATH.
2. Reuses a Serve listener whose every handler already proxies to this
   Station's API port, if it answers as this Station.
3. Otherwise picks the first HTTPS port no Serve listener, TCP forward,
   Funnel entry or foreground session on this node uses (443, then 8443,
   8444, …). It reads Serve once more right before writing and refuses
   (`port_taken`) if another Station or app took that port meanwhile, then
   runs `tailscale serve --bg --https=<port> http://127.0.0.1:<api-port>`.
4. Reads Serve back (retrying a failed read) to confirm the listener on that
   port is exactly the one it made.
5. Asks `https://<magicdns-name>:<port>/.well-known/station/v1` and requires
   this Station's environment id. It connects to this node's own Tailscale
   address and keeps the MagicDNS name for TLS and `Host`, so it works when
   this computer does not resolve its own MagicDNS name (for example
   `--accept-dns=false`). A different Station, or no answer within 45 seconds,
   removes the new listener again and reports why.
6. Clears its cached Serve lookups, including a lookup still running, so
   `/api/system/routes` and admission see the new address at once. The panel
   then creates the code and shows the QR. When the device requests access,
   approve it by typing the six digits shown on that device. The code from
   **Use another address** works the same way.

A failure never hides a live mapping. When Station cannot confirm the new
listener (`serve_unverified`) or cannot remove one it made (`remove_failed`),
the panel names the address, offers **Stop sharing**, and shows the command
that removes it by hand, such as `tailscale serve --https=8444 off`.

It never turns on Funnel and never changes a listener another app uses. Only
the operator on this computer may run it: the host's operator credential, or a
device signed in here with home possession (the desktop app's own grant, or a
browser opened from a `station open` link on this computer) that holds device
access management. A paired phone or another computer is refused, as is an agent. A
[managed policy](managed-policy.md#network-exposure) without `remote` refuses
it, and the read reports the policy instead of a Tailscale diagnosis.

To undo it, choose **More options → Stop sharing on my tailnet**. It shows
whenever this Station is sharing, so it can always be undone. That calls `POST /api/pairing/reachability/tailnet/remove`
with the origin, which runs `tailscale serve --https=<port> off` only when the
listener at that origin serves this Station alone. From a shell, the same
command removes it. Only the operator on this computer can publish or remove,
and a managed policy without remote clients refuses both. Station never turns
on Funnel and never changes a Serve listener another app uses. Pairing still decides who may use the Station; Serve makes
its API reachable from every device on the tailnet.

`station environment offer --tailscale` configures Serve through its own
implementation in the CLI; the server-side one is
[`tailscale-serve-exposure.ts`](../../src-server/services/connections/tailscale-serve-exposure.ts),
mounted by [the reachability routes](../../src-server/runtime/routes/station-reachability-routes.ts).


## Share a Project summary with a browser assistant

In a browser that supports WebMCP, open **Overview** for a Project you operate.
Under **Browser assistant**, choose **Share summary**. The assistant can read
the displayed Project name and description from that tab. Choose **Stop sharing**
to end access. Leaving Overview, switching Stations, or changing the summary
also ends the share. Browser support depends on its WebMCP preview configuration.
[Chrome WebMCP](https://developer.chrome.com/docs/ai/webmcp/imperative-api)

## Outside-agent OAuth remains inert

Station can [connect to a remote MCP server](#connect-an-oauth-mcp-server-to-an-agent).
In this release, Station’s own `/mcp` endpoint does not accept outside clients.
**Customize → Tools** omits the **MCP access** panel and skips the client list
request. No setting or operator session enables this endpoint. The
[OAuth and MCP reference](../reference/outside-agent-oauth.md) describes the
isolated implementation and its release guard.

<a id="provider-failover-preview"></a>

## Provider failover

On a personal Station, failover follows an order the Station operator sets.
Until you set one, no request goes to another connection. To configure the
order as the Station operator, update
`modelConnectionFallbacks` through `PUT /config/app`. Each key is a
primary Model Connection ID and each value is its ordered list of up to
eight existing Model Connection IDs. Set a default model and complete the
required settings on each fallback. Distinct connections to the same provider
can appear in one list.

```json
{
  "modelConnectionFallbacks": {
    "primary-model-connection": ["second-account", "local-model-connection"]
  }
}
```

Failover applies to authorized Station agent model calls over the AI SDK
provider path. An explicit HTTP 429, 503, or 529 during model dispatch can
advance to the next enabled connection. Credential errors, uncertain
transport failures, and errors after a stream is accepted end that request.
Each accepted fallback records the connection, provider, and model in the
Session’s runtime events. Set an empty object to stop failing over. A
Station whose Provider failover preview was not on when it upgraded on
December 21, 2026 cleared its saved order once, so failover only starts after
you set an order again.
