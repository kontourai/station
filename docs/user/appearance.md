# Custom appearance

Station's **Appearance** page (`/appearance`, opened from the command palette
and from **Open Appearance** in Settings) sets the mode, a color theme, the
accent, density, motion, text size and fonts. Its **Custom** section adds your own look on top: a
palette and CSS that belong to you on this Station. Other people on the same Station never get yours.

In **Settings → Appearance**, **Choose accent** takes you straight to the
swatches. Search Settings for “text size” to change it right there. From
the command palette, choose **Settings: Text size** to focus the current
size. Use the arrow keys to change it or **Reset** to return to 100%.

## Language

Choose **Settings → Appearance → Language** or open **Appearance → Text**.
Pick **English**, **Español**, **日本語** or **العربية**. Arabic switches
the interface to right-to-left. You can change back at any time.

Station starts in English. **Use device languages** follows the first language
on your device’s list that Station supports. If none match, Station uses
English. Your choice stays on this device.

Station translates its controls and instructions. Your chats, file contents
and project names stay as written. Some labels and messages may still appear
in English. If Station can’t load a language, it shows English and tells you
in the language setting.

## Background

Open **Settings → Appearance → Open Appearance** and go to **Background**.
New Stations start with **River valley**, the scene from desktop setup.
Upgrading keeps your existing choice.

- Select **River valley**, **Beacon coast** or **Moonlit dunes**. Each scene
  uses your current colors and follows light and dark mode. You can switch
  color themes without losing the background.
- Select **Choose image** or drop a PNG, JPEG or WebP. The image keeps
  its own colors. In **Edit current theme**, compare **Fill**, **Fit** and
  **Tile** with your own image. Choose where to anchor it and adjust **Image
  dimming** to keep the text easy to read.
- Select **Plain** to remove the image while keeping your other changes.

Choosing a different background starts a preview, and a bar at the bottom of
the screen names it. Select **Keep** within 20 seconds, or use **Discard** (or
Escape on a keyboard) to restore the previous look. This changes your
appearance on this Station without editing a saved library copy. You can
also choose a background while editing a custom theme.

The picture extends across the chat list and conversation, and your own
picture across inline details too.
A scene is one picture pinned to the window: the chat shows the same picture
as the page behind it, through its title bar, its chat list and the message
box, and it does not move when you resize the chat. Chat details keep their
own surface over a scene, so their labels stay readable. Replies sit directly
on a scene, which is dimmed behind them in dark mode. On a phone the scene is
drawn taller and cropped around its subject, so it is not a thin strip along
the bottom; a page’s rows there stand on a veil of the page color, lighter
for a fainter scene, and the scene shows clear below them and on the new chat
screen. On a computer a page stands on the page color across its whole width,
and the scene shows below its content. A page that fills the window shows none
of it. A dark scene’s stars show only in open sky, never
behind the sidebar, the toolbar, a page’s content or the chat.
With your own picture, Station puts your theme’s colors behind replies,
inbox rows and chat details so a bright or dark patch stays clear of the
text. You can still see the image between rows. Menus and sheets keep
their own surface. Station hides pictures and scenes in forced colors and
higher contrast modes. Your own pictures pause during approvals. Station's
landscapes stay, and approvals sit on your theme's solid panel color.

The browser scales uploads to 1,920 pixels on the longest side if needed
and embeds the result. The server accepts up to 1 MiB of decoded file
bytes, 4,096 pixels per side and 16 million pixels total. It checks the
signature, headers and dimensions. The browser decodes the pixels.

## Layout and motion

These choices are under **Layout and motion** on the Appearance page. When you
are signed in, they are saved to your account on this Station. Otherwise they
are saved on this device.

- **Density**: **Comfortable** (the default) or **Compact**, which uses smaller
  text and tighter spacing.
- **Motion**: **System** (the default) follows your device. **Reduced** limits
  movement throughout Station. **Expressive** adds more movement:
  - A new page slides gently into place, and Back slides the other way.
  - Dialogs, sheets and menus fade in and out, and pop-up notifications slide
    in. Closing never makes you wait: the dialog is gone at once, and you can
    keep working while its fading image disappears.
  - With the **Notification inbox** preview enabled, arriving alerts get a
    spring and a success checkmark gets a fading ring.
- **Answer width**: **Narrow**, **Wide** (the default) or **Full** sets how
  wide replies are in chat.

Your device’s reduced-motion setting takes priority in every mode. When your
device reduces motion, the Motion row says so and Expressive adds nothing. A
browser without support for page transitions, such as the Linux desktop app on
a system with an older WebKit, changes pages without the slide.

Use **Try an alert** in **Settings → Notifications** to see your choice.
How often alerts appear is set on each device.

## Text size and fonts

**Text size** (90%, 100%, 110% or 125%), **Interface font** and **Code font**
sit under **Text**. They are saved on this device only, never on your account or
this Station, because a font installed here may not be installed elsewhere.

- **Text size** scales text across Station, in either density, and also the
  chat text size you set. Spacing does not change. On a phone, text fields stay
  at 16px or larger at every size, so the browser does not zoom the page when
  you tap one. At 90% the smallest labels are about 10px: that is the size you
  chose.
- **Interface font** is Station's own, **System**, **Humanist**, **Serif**, or
  **Custom…**. **Code font** is Station's own, **System**, **Courier**, or
  **Custom…**.
- **Custom…** takes the name of a font installed on this device, such as
  `Fira Code`. Use letters, numbers, spaces and `. _ + -`, up to 64
  characters. A name that is not installed shows in a system font. A name with
  other characters is not applied.
- **Reset** on a row returns it to the default.

Terminal views keep their own font.

## Ask an agent

An agent can propose a custom appearance, for example "make the sidebar
quieter and round the buttons". It cannot apply one. The proposal appears
under **Proposed** on the Appearance page. With the **Appearance studio**
Feature Preview enabled, the proposing tool also shows a card in the chat.
Choose **Preview** there to try it without leaving the conversation. The card
is tied to that exact proposal and Session; replaced or settled proposals
lose their actions. Relayed and other-Station conversations require switching
to the Station that owns the appearance.

On either surface:

1. Choose **Preview**. The proposal applies in this tab only, and a bar at the
   bottom counts down from 20 seconds.
2. Choose **Keep** to use it, or **Discard** to drop the proposal. **Esc**, or
   letting the countdown finish, puts your appearance back and leaves the
   proposal for later.

If a preview hides or covers part of the page, **Keep** is turned off and the
bar says why. Discard it or let it revert. **Keep** is also off while an
approval is open; answer or close the approval to turn it back on.

When you preview a proposal, Station tells the agent what it saw: which parts
of the page its CSS matched, any colors that became hard to read, and any CSS
Station removed. The report does not include a screenshot.

## Edit it yourself

Choose **Create** or **Edit current theme**, then **Edit palette** to set
colors for each mode. Leave a color empty to keep your theme's. Expand
**Advanced CSS** to write rules. **Preview** tries the changes and **Save**
uses them at once.

Station refuses CSS that loads anything from elsewhere: `@import`, fonts,
remote images and `url()` other than `data:` (and `#id` links in filters,
masks, clip paths and markers). In a `data:` SVG inside `url()`, use single quotes,
or write double quotes as `%22`. It also refuses
text colors that are hard to read on their backgrounds. Use the hook
selectors, such as `[data-surface="sidebar"]` or `[data-slot="button"]`;
other class names change without notice. When your CSS sets a background, set its text color too: Station checks the palette's colors, not your CSS.

## Approvals always look like Station

While an approval or consent prompt is on screen (a tool or permission
approval, a plugin install, a device pairing, a sharing change), your custom
CSS, your own background picture and panel opacity are switched off so
nothing can disguise the buttons. Your palette, corner rounding, text size
and Station's landscapes stay.
A notice that only offers **Open**, such as one for a finished reply, leaves
your appearance on.

## Turn it off

**Turn off custom appearance** on the Appearance page removes it. If your CSS
makes Station hard to use, open Station with `?appearance=safe` at the end of
the address (for example `/appearance?appearance=safe`). Custom appearance is
then off in that tab until you turn it back on from the Appearance page.

## Appearance studio

Turn on **Appearance studio** in **Settings → This Station → Feature previews**
for panel opacity, corner rounding, text size, saved themes and portable
theme files. It starts off. Your accepted look stays in place if you turn
the preview off. You can still change the background.

In **Appearance → Custom**, choose **New theme** or **Edit current theme**.
Choose a background and adjust **Landscape strength** or the image controls.
Use **Edit palette** for light and dark colors and **Advanced CSS** for
rules. Choose **Preview**, then **Keep** within 20 seconds to apply the draft.

### Save and share themes

**Save to library** keeps a named theme for later without applying it. Saved
cards show the image and colors. **Apply** starts a protected preview; **Keep**
accepts it. **Edit** changes a saved theme. The card's more-actions menu offers
Favorite, Duplicate, Export theme pack and Delete. Favorites can be filtered.
The library belongs to your signed-in person on this Station and survives reload.
It holds up to 24 themes within a 16 MiB total appearance-document limit; large
images can reach the byte limit first.

**Export theme pack** downloads one `.station-theme.json` file containing the
palette, CSS, visual settings and embedded image. It contains no person,
Session, proposal or revision data. To use another person's file, choose
**Import theme pack**. A valid file opens an unsaved draft. Preview it before
applying, or save it to your library. Import never applies a theme immediately.
An unsupported version, invalid image, remote background URL or file over the
1.5 MiB pack limit is refused with an error so you can choose another file.
