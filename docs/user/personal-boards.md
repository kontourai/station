# Personal views and saved dashboards

Open a saved view or app from **Apps** in the sidebar. On a phone, open the
navigation drawer first. A personal view belongs to your signed-in identity
on this Station. It can show one Project without changing what teammates see.
Use **Discover** to find apps. With **Plugin apps** enabled, choose **Add to
my apps** on a supported standalone pane or layout to open it without a Project.

## Recover and organize

Personal Boards have retired. Your old `/boards/<slug>` links, sidebar order
and placements still point to your own layouts. A link cannot give another
person access to your copy.

1. Open the original link or select the view under **Apps**.
2. Choose **Inspect saved content**. Station checks access again. If you
   saved a dashboard and also had a pending change, you’ll see two fields.
3. Copy **Saved dashboard** and **Unpublished proposal** separately. Keep
   the JSON somewhere private. Notes, links, filters and section settings
   remain as written. A draft can exist by itself. Opening it never applies it.

Live lists no longer run. Visit the original Projects, Tasks and conversations
for current results. Station no longer offers dashboard templates, editing or
chat proposals. An empty view has no tabs or content to recover.

A removed plugin can leave an unavailable tab. You can still inspect saved
content if you have access to the layout. For a view tied to a Project, check
your membership and the Project’s app policy. A hidden view stays stored.
If you already moved a layout to a Project, open its Project view instead.
Project members keep their existing access.

Use the row menu to rename a view, open it beside chat where available, or
remove it. Renaming keeps its address. **Move to project** changes who can
see an eligible layout. Views with saved dashboards or proposals stay with
their owner. Copy anything you want to keep before confirming removal.
Deleting the layout also removes its private recovery copy.

## Browse Apps

Enable **Apps library** in **Settings → Advanced → Feature previews**, then
choose **Your apps** in the expanded sidebar. Search by name, description,
address or plugin. **Your views** lists layouts without a plugin source and
**Plugin layouts** lists the others. Open a tile to launch it.

**Details** lets you change the name, icon or description. It also offers
**Inspect saved content**. If you leave with unsaved details, **Cancel**
keeps the draft and **Discard** closes it. **Delete** asks for confirmation.
Turning the preview off hides the launcher. The sidebar, saved links and
access checks stay in place.

## Personal Project layout API

The [personal Project layout contract](https://github.com/kontourai/station/blob/main/docs/reference/contracts.md#personal-project-layouts-2996)
covers cloning eligible layouts, saving a personal template and opening it on
a permitted Project. The [API changes](https://github.com/kontourai/station/blob/main/docs/reference/api.md#personal-layouts)
list the retired commands and tools. The Console Board, Task lanes and pins on
Tasks and conversations are separate features.
