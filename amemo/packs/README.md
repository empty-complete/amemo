# Shipped packs

`core/` is the core vocabulary and templates of amemo. A pack is a folder: `pack.yaml` (name, version, …),
`vocab/*.yaml`, `templates/*.yaml` and `skills/*/SKILL.md` (texts for agents).

## When to raise the version

Every base records each loaded pack in the table `pack`: name, version and a digest of what the pack writes
into the base — `pack.yaml`, `vocab/*.yaml` and `templates/*.yaml` (`amemo.packs.pack_digest`). A base that
already holds the same name and version with another digest refuses to load the pack: `pack core 2.0.0: already
loaded with other content — raise the version`. For a user that means the update rolls back.

- Changed `pack.yaml`, a vocabulary or a template, even a comment: raise `version` in `pack.yaml`
  (patch for fixes and wording, minor for new codes, major when codes go away or change meaning).
- Changed only skill texts (`skills/`) or other files: no new version is needed; they are not in the digest.

CI checks this: `python tools/check_pack_versions.py` compares the packs with the latest release tag, and the
`upgrade` job prepares bases created by the released versions with the current code.

Before 0.1.0a17 the digest also covered `.md` files. Rows with that older digest are accepted when the content
for the base is the same, and rewritten (`amemo.packs.same_content`, `SHIPPED_LEGACY`).
