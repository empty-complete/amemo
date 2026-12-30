# Moving from Obsidian, Notion and Evernote

[Русский](import.ru.md)

The window: Settings → Crystals → Add → Move notes. amemo first shows what it takes and
what it cannot carry. Only then does it make a new crystal or pull the changes
into the chosen one. Nothing changes in the source program itself.

## Obsidian

1. In the desktop app, choose an Obsidian vault (it holds `.md` files and an `.obsidian` folder).
2. In a browser or if the vault is on another computer, pack it into a `.zip` and upload it.
3. Folders deeper than the allowed level go into the nearest allowed one;
   amemo shows where each such note went.
4. PDFs and other documents stay in the vault: amemo records where they lie, so
   keep the folder. Pictures are copied, and so are all files of a `.zip`.

## Notion

1. In Notion open the workspace or page and choose
   “Export” → “Markdown & CSV”, with subpages.
2. Notion sends a `.zip` archive. A large export comes in parts
   (`Part-1.zip`, `Part-2.zip`…): upload them as one outer archive.
3. Not moved: database views and formulas, comments and embeds of external
   services.

## Evernote

1. In Evernote export each notebook to an `.enex` file (one file per notebook).
2. Upload the files, several at once or as one `.zip`.
3. Not moved: encrypted text, reminders and note history.

## What happens next

- **The crystal name** comes from the source. It shows in the switcher and in
  the label of each record; you can change it later.
- **The import runs in the background.** You can close the settings. If you
  stop it or it breaks off, a new run into the same crystal continues where it
  stopped; moved notes are not doubled.
- **Importing again** into the same crystal pulls the changes: text, kind and
  tags come from the source, the old ones stay in the record's history.
  Records that are gone from the source stay in the crystal. Notes of another
  source in this crystal are not touched.
- **Notes that did not move** stay in the source program. Fix them there and
  run the move again with the same source.
- **Cloud crystals.** A note that already lies in a cloud crystal is skipped:
  change it there. If that crystal is disconnected, connect it.
- The new crystal is selected in the switcher at once. Later you can merge it
  into the main one in Crystals.

## Zotero

Zotero is not moved into a crystal: amemo reads it when you press a button and changes nothing in it.

1. Start Zotero 10 on the same computer and allow other programs to reach it in Zotero's settings (until then amemo
   says **Allow access in Zotero.**). From WSL, Zotero on Windows is not reachable.
2. In amemo turn on **Zotero** in Settings → Documents → Bibliography. Until then amemo sends Zotero no request at all.
3. To read your entire personal library, keep **Whole library** or click **Select all**.
   **Select all** clears your collection choices and keeps your selected groups.
   To read individual collections, click **Choose a part** if the **Collections** field is hidden.
   Select the collections you want. Turn on **Highlights in PDF** if you want them, then click **Read**.
   Each item becomes a card in **Documents** with the origin Zotero. Attachments become places of files.
   Each selected group library is read in full. When a paper is in your library and a group, its card follows
   your library. A change made in the group waits as a proposal.
4. Attachments are read next, one at a time. The same row shows the count and **Stop**.
   **Refresh** reads new and changed items and any remaining attachments.

To send cards back, select them and choose **More** → **Send to Zotero…**. This sends the cards without files.
Zotero 10.0.6 or newer asks for permission. amemo adds items to your own library and leaves existing items intact.
