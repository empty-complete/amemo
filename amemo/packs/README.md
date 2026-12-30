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
- A core with other words or template rules and the same codes (patch) also goes into `packs.SAME_CODES`: the
  released version whose codes it repeats, with its digest. Bundles and crystal schemas then name that release, and an older amemo takes them.
- Changed only skill texts (`skills/`) or other files: no new version is needed; they are not in the digest.

CI checks this: `python tools/check_pack_versions.py` compares the packs, and the release that `SAME_CODES` names,
with the latest release tag; the `upgrade` job prepares bases created by the released versions with the current
code.

Before 0.1.0a17 the digest also covered `.md` files. Rows with that older digest are accepted when the content
for the base is the same, and rewritten (`amemo.packs.same_content`, `SHIPPED_LEGACY`).

## The `ui` block of a template

An optional `ui` block in an atom template sets how the web form looks: the body, the widgets beside the record and
the labels of fields. It does not change the checks: whether a field is required comes from its rule.

```yaml
code: reading
version: 1.0.0
target: atom
applies_to: reading
fields:
  - {path: about, required: true, kinds: [artifact]}
  - {path: content.values, required: true}
ui:
  body: none                       # wanted | required | none
  widgets: [sources, values_table] # sources, links, around, values_table, similar, children
  fields:
    - {path: "content.values[property=humidity]", label: {ru: Влажность, en: Air humidity}}
```

- A path in `ui.fields` is a rule of the template (or of its ancestors and interfaces), a field the form always
  shows (`about`, `tags`, `codes`), or a property of the loaded vocabularies: `content.values[property=X]` or
  `qualifiers[property=X]`. A path may appear once.
- `required` in `ui.fields` is allowed only for a property. Properties from `ui.fields` replace the general
  `content.values` field of the form.
- The `hint` of `body` is the text a new record of the kind begins with, up to 20,000 characters in a language.
- `ui.style` sets how the text looks while reading and editing. It accepts only `font` (`text` or `mono`),
  `size` (`text` or `small`) and `width` (`text` or `wide`). Each defaults to `text`.
- When several templates apply to a kind, a field is taken by its path. For `body`, `widgets` and each key of
  `style`, the last template that sets it wins (`amemo/forms.py`).
- Only atom templates may have a `ui` block; the pack loader refuses anything else (`amemo/packs.py`, `_check_ui`).
