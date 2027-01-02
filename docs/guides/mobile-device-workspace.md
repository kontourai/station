# Mobile device workspace

The Device pane shows an iOS simulator or Android emulator running on one of
your Station's device hosts. You and authorized Agents can watch and use the
same screen. To reserve a USB test phone or a cloud device, use the
[Device lab preview](#reserve-a-fresh-device). On a personal Station the
Device routes are for the Station owner. Project roles alone cannot open
them, even for a device shared with the Project.

Limits, refusal codes, the single-frame API and evidence live in the
[Device reference](../reference/browser-and-devices.md#devices).

## Configure a device host

1. Use a personal Station. Hosted Stations do not offer devices.
2. On the device host, install Xcode with a simulator runtime (iOS) or the
   Android SDK with an emulator image (Android). Station uses the folder set
   in **Settings → Advanced → Android SDK location**, then the SDK named by
   `ANDROID_HOME` or `ANDROID_SDK_ROOT`, then Android Studio's default
   location (`~/Android/Sdk` on Linux, `~/Library/Android/sdk` on macOS).
   A changed setting applies without restarting Station. If a device is open,
   the device helper keeps using its SDK until no device is open.
   Station lists Android emulators with the SDK's Command-line Tools, which
   run on Java. Install **Android SDK Command-line Tools** in Android
   Studio's SDK Manager. Station uses Android Studio's bundled Java on its
   own; to use another, set **Settings → Advanced → Java location** or
   `JAVA_HOME`. A new AVD appears right away as a stopped device; **Start**
   boots it. Android screens also need `ffmpeg`. Without one, setup offers
   **Install ffmpeg**, which downloads Station's pinned copy into Station's own
   folder after you consent; where Station has no build for your platform,
   install `ffmpeg` yourself.
3. Open **Device** and follow setup to turn on Station's device helper.
   Station installs it with its own bundled Node.js and npm, so a current
   Station needs no separate Node.js installation. If an install fails, setup
   keeps the reason across restarts; a tool that is turned on but missing
   shows **Install**.
4. Choose **Continue**. Station checks the tools on this machine and lists
   running, starting and stopped devices. If the tools are present but the
   list is empty, add an iOS runtime in **Xcode → Settings → Components**
   and a simulator in **Window → Devices and Simulators**, or use **Create
   device** in Android Studio’s **Device Manager** and download a system image.
   You can use either platform on its own.
5. Choose **Check again** after making changes. This refreshes the tool checks
   and device list together. If discovery is incomplete, check again before
   creating another device. Continue to choose whether Agents can control
   devices, then select **Done**.

To return to setup, choose **Manage devices** in the local Device picker.
With **Developer tools** enabled, the operator can also open it from
**Settings → Advanced → Browser & devices**.

A newly created simulator must be booted once in Xcode before the current device
helper lists it. After that first boot, Station can start it from the picker.

To use another machine as a device host, turn on **Developer tools**
(Settings → Advanced), then add it under **Settings → Advanced → Device
hosts**; the section is for the operator and is hidden otherwise. See
[host setup details](../reference/browser-and-devices.md#configure-a-device-host).

## View, control and end a session

1. Open **Device** from a region's pane chooser. With devices but none
   running it says **Start a simulator**; with no devices the heading reads
   **Devices**.
2. Choose the host and device, then start it or open its live session.
3. Tap or type on the screen. While you hold control, Agents cannot send
   input. Use **Home**, and **Back** on Android or **Rotate** on iOS.
4. Pinch to zoom the view. The corner **Full screen** button fits the device
   screen to yours; tap **⋯** there for Exit, control, the keyboard and the
   device buttons. See
   [viewing a live surface](../reference/browser-and-devices.md#viewing-a-live-surface-zoom-full-screen-and-the-chat-floater).

**Capture** offers **Save screenshot** and **Record to Task**. Recording setup
opens Feature previews; it needs a Project, **Device developer loop** and
**Walkthroughs**. **⋯** holds **Logs**, **Apps**, **Device settings**,
**Recents** (Android), **Float over chat** and
**Close**; managers also see **Power off** and **End for everyone**, last.

- **Close** only closes your view. An unwatched session ends after ten
  minutes; the device keeps running.
- **End for everyone** ends the session for every viewer. **Power off** stops
  the device. Only the operator can do either. Both ask for confirmation.
- In a chat floater, **×** dismisses the view. **End** asks before
  disconnecting everyone. Return a reservation separately in **Device lab**.

Mod+Shift+S saves a screenshot while this pane has focus, including from its
keyboard input. With **Browser experience** enabled, the command palette also
offers this device's menu actions, hardware controls, Take control and Hand
control back to agent. Commands follow current permissions and input liveness;
focus another pane to leave this device's command scope. Tab leaves the streamed
screen without sending a key to the device.

The same preview shows accepted agent taps and swipes on the screen. Keyboard
and app actions appear as brief status messages, without typed text, app IDs or
URLs. These messages describe an accepted action, not proof the app applied it.
With reduced motion enabled, tap feedback uses a near-instant animation.
On a phone, **Device settings** fills the Device pane. Press Escape or use Close
to return focus to the **⋯** button. On a wide screen the drawer sits beside
the device when there is room. Location distinguishes a position reported by
the device from the last position set in Station.

## Share a device and give Agents access

Devices belong to the operator. Choose **Manage devices** in the local
picker and continue through setup.

- Share a device with a Project to make it available for work in that Project.
- Turn on agent device access to let bound Agents use the `device_*` tools.
  Sessions with network restrictions never receive these tools because a
  device has its own network outside the session's sandbox.

For a running Android emulator, Station checks which virtual device is
using its port. If the sharing status is unknown, choose **Check sharing**
before making changes.

Station stops the live video if it can no longer verify the viewer's access.
Turning agent access off also revokes Agents' current access. See
[Agent tools](../reference/browser-and-devices.md#view-control-and-end-a-session)
for the full rules.

## Reserve a fresh device

A regular share lets several Projects use the same screen, apps and data.
Whoever uses a shared device next sees what was left open on it.
Only one person or Agent drives at a time. While an Agent works with a device,
Agents of other chats wait: until five minutes after its last use, or up to 30
minutes while its reply still runs. You can take over at any time.

For a clean device between Projects, turn on **Device lab** under **Settings →
Advanced → Feature previews** on a personal Station.

1. In **Device → Device lab → Providers**, the operator allows **Local**,
   **USB phone** or a remote service. Allowing an integration saves no credentials.
2. Under **Accounts**, choose the owner. As the Station operator, supply
   a Project key or create an operator account or local pool. Select a Project and choose
   **Share with**. Repeat for each Project. New remote accounts default to
   the host OS keychain. If it is unavailable, unlock it or explicitly choose
   **Private file on host**. For an idle file account,
   choose **Move to keychain** to keep its grants and usage.
3. In **Reservations**, pick a device and duration. Remote runs ask you to
   confirm which account pays. **Join queue** saves your place. Claim it
   within two minutes of availability. Waiting never starts a paid session.
4. For local reservations, choose **View devices** and start the matching
   **Lab** device. The local helper must be enabled. The iOS model determines
   the runtime and hardware. Android uses an installed system image.
5. For an interactive provider or USB phone, select the Project and choose
   **View screen**. Tap the picture to control the device. **Close screen**
   stops viewing without returning the reservation or stopping charges.
6. Choose **Return device** when finished. Station deletes the disposable
   copy and frees the slot after cleanup. Local copies also return after five
   idle minutes. A blocked slot needs **Retry cleanup**.

For a dedicated USB test phone, install Appium on the Station host with the
XCUITest (iOS) or UiAutomator2 (Android) driver. Run
`appium --address 127.0.0.1 --port 4723` only while needed. For iOS, trust
the Mac, enable Developer Mode and configure WebDriverAgent signing. For
Android, enable USB debugging and approve the host. In **Accounts → USB
phone**, the operator enters the iOS UDID from Xcode or the Android serial.
Share only with trusted Projects. **Returning a phone ends the Appium
session and keeps the phone's data.** Remove sensitive information before
sharing. Use a local pool when Projects need isolation.

Open **Usage** to check today's remaining minutes for each account or pool.
Choose **This Station** as the operator to see which Projects requested them.
The Project view shows its own requests and the shared balance. The allowance resets
at midnight UTC. Failed starts and early returns still use the minutes requested.

See [provider requirements and limits](../reference/browser-and-devices.md#device-lab-preview)
for account setup, cleanup and the differences between interactive and test runs.

## Install and run an app

Turn on the **Device developer loop** preview, then open **⋯ → Apps**:

1. Pick an iOS `.app` from the Project workspace, upload a ZIP containing one
   `.app`, or give an Android APK path or upload.
2. Install it. Station checks it on the host and reports the installed app ID,
   version and build.
3. Launch, terminate, or open a URL in the app.

Agents use `device_install_app`, `device_launch_app`, `device_terminate_app`
and `device_open_url`. If a connection drops during an install, check the
device before retrying. See
[Install and inspect an app](../reference/browser-and-devices.md#install-and-inspect-an-app).

## Foldable devices

A device whose helper reports a hinge carries a `fold` state in its live
surface's stream state: the lit display (`cover` or `inner`), the hinge
angle (0 closed to 180 flat, or null when unknown), the named stand
(`closed`, `open`, `book`, `laptop`, `tent`, or null between stands), the
stands it can be put into, whether a hinge angle can be set, and table mode
when reported. A phone that does not fold has no `fold`; Station never
infers one from a frame's shape.

- **iOS dual-display simulators** (for example an iPhone Duo runtime):
  the managed helper (expo-device-hub 0.19.1) reports the hinge in its
  screen configuration. Every stand, a hinge angle and table mode can be
  set, and a simulator that supports physical orientation can be laid face
  up or down (the hub reports face down as table mode; which way the device
  faces is not otherwise reported, so these are actions, not a toggle).
  Resting on some stands (tent) can leave the cover lit at a half-open angle;
  the view draws whichever display is lit. A `fold` input is settled by the helper's correlated reply, so a
  stand the simulator refused is reported as a failed input, unlike a tap,
  whose success means only that the socket accepted it. Video streams
  the lit display's own panel and switches when the device hands off between
  displays; each frame names its `display`. A helper that refuses panel
  streams falls back to the device's main stream, whose frames carry no
  `display`.
- **Android foldable emulators**: the helper reads the emulator's hinge
  sensor and posture when the input channel connects, and can fold an
  emulator closed or unfold it flat (`closed` and `open` only). Other
  stands and hinge angles are refused before anything is sent. Folding goes
  only through this fold input, under the control lease; the device hub
  proxy refuses it. A fold made
  outside Station (the emulator's own controls) is not observed until the
  input channel reconnects.

The Device pane draws the lit inner display flat with a line at its crease,
which splits the frame's longer side. **3D view** instead bends each half
about the crease under a perspective (shrunk to stay inside its box), and
**Rotate picture to fit** turns a landscape display a quarter to fill a
portrait screen. Both are this viewer's preferences, kept on this device and
never sent to the device. A touch is mapped back through either to the flat
display point under it; touches outside the drawn display send nothing.

The fold controls (stands, a hinge slider, table mode and face up/down) send
`fold` input through the surface's control lease like any other input. The
selected stand is the one the device reports, or the shut or flat state its
hinge plainly reports. The slider moves the drawing while it is dragged,
settles on a stand's angle within six degrees, and sends one angle when
released. The pane's **Full screen** view and the float over chat draw the
same display. Below 480 pixels wide, the full-screen bar is one row (who is
in control, Take or Release, the stand picker, More controls and Exit), and
the other controls are behind More controls.

With no chat open, as on a phone where the dock shows one pane at a time,
**Float in the next chat you open** floats the device in the next chat
opened within two minutes.

`fold` input is also available to bound agents through `device_input`,
under the same lease and authority checks as other input.

The iOS behaviour was checked through Station against an iPhone Duo simulator
(iOS 27.1, hub 0.19.1): the lit display's video and its handoff, every stand,
hinge angle, table mode, face up/down, rotation of the inner display, and
taps on the cover and on both bent halves. Rotation on the cover display and
any Android foldable emulator have only fixture evidence.

## Screenshots, recordings and logs

With [**Visual assistance**](visual-assistance.md) enabled, choose **Ask** on
an interactive device view. **Share live view** lets you keep tapping and
swiping while asking questions about recent pictures. **Pause** clears
those pictures. Tap **You** beside the device name to hand control back
to the Agent or **Agent** to take it back. Use **⋯ → Review a snapshot**
to check a picture first.
Start outside immersive mode on a full device display.

- **Capture → Save screenshot** downloads a PNG.
- **Capture → Record to Task** saves a clip of up to 30 seconds to a Task. It needs the
  **Device developer loop** and **Walkthroughs** previews.
- **⋯ → Logs** samples recent logs for one running app.

## Install and inspect an app

With **Device developer loop** enabled, the Tools drawer accepts an iOS
simulator `.app` under the Project workspace, a ZIP containing one `.app`, or
an Android APK upload or Project-relative path. The workspace root and each
path component must be free of symlinks; use the canonical Project path (on
macOS, `/private/tmp` rather than the `/tmp` symlink). Windows workspace
snapshots currently refuse; an upload is the available intake path there.
Archive traversal, symlinks, collisions, excess size and incompatible platform,
ABI or minimum OS are refused. Staging is bounded and its Project-scoped handle
expires; staging alone does not establish compatibility or installation. Each Project has its own staging quota, with a 512 MiB host-wide stored-byte ceiling and at most four concurrent install copies; uploads must finish within ten minutes.

Station checks the artifact on the selected host, rechecks Project and device
authority immediately before installation, and verifies the installed app ID,
version and build afterward. The receipt includes the SHA-256 digest, platform,
ABI and source; revision remains `null` when it cannot be established. A lost
connection or takeover after installation starts reports an unknown effect:
check the device before retrying. Local and enabled SSH hosts use fixed
`simctl` or `adb` vectors on that host, never a generic shell or local fallback.

The App section can launch, terminate, or open a URL. Launch and URL actions
report only that the requested app was observed in the foreground; they do not
prove URL delivery. Android permits HTTP and HTTPS, plus schemes found in the installed app's intent filters. iOS permits schemes declared by the target app in its installation receipt; an unobserved scheme is refused. Telephone, SMS, mail, preferences and web-search schemes are refused. iOS can show a first-use confirmation, in which case Station
reports the unconfirmed postcondition until the person acts. Termination checks
that the app process is absent. The agent equivalents are `device_install_app`
(with exactly one of `workspacePath` or a staged `artifactHandle`),
`device_launch_app`, `device_terminate_app`, and `device_open_url`. Each claims
the input lease for its operation and refuses while a person controls it.

**Action history** shows at most 100 entries for the open session. It records
agent operations and person-initiated Tools actions as action names and outcomes,
without input text, URLs or notification payloads. It is in memory and ends with
the session; it is not a complete device audit or a record of every human touch.
**Save reproduction to Task** stores a JSON attachment in the Task room with the
selected app's bounded log sample, screenshot, device identity, available install
receipt and session history. If the app has stopped, the bundle records that state instead of refusing the capture. Log samples pass through secret redaction, but the screenshot and logs may still contain private data.
If publication cannot be confirmed, check the Task before retrying.

With the preview on and a chat floater available, closing the Device tab or
hiding its visible region requests a float for that host. Choosing **Close**
in the device controls dismisses the view without requesting a float.
The floater still checks current access and session availability.

## Capture a device Screen to a Task

With the **Task review** preview on, open **Task → Review**, choose
**Capture**, and pick the Device session. Commit your workspace changes first.
An Agent bound to the Task can call `device_capture_to_task`.

A captured Screen records the Task workspace commit. It does not show which
build is installed or which app is in front; record that separately. See
[Task capture details](../reference/browser-and-devices.md#capture-a-device-screen-to-a-task).
