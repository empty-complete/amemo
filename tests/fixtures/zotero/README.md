# A small invented Zotero library for tests/fake_zotero.py

Every title, name, key, DOI and ISBN here is invented. Nothing comes from anyone's library.

- `library.json`: the library: user id, server id, version, collections, items. An item is written as Zotero sends
  `data` (spec 2026-12-24-amemo-literature-design, 9.2 and 9.5). The fake adds `library`, `links` and `meta`, writes
  the files of attachments and fills in their `md5`, `mtime` and `links.enclosure`.
- `files.json`: what the fake writes for each attachment and what `/items/<key>/fulltext` answers for it: pages of a
  PDF (`indexedPages` lower than the number of pages means it was read only in part), characters of an EPUB, or no text
  yet (`fulltext: false`, 404).

The shape follows what the real Zotero 10.0.11 answered on 2026-12-24 (`zotero-live-facts.md` of the literature
plan): fields that are empty are not sent, `annotationPosition` is a JSON text, a PDF's text has its pages separated by
form feeds.
