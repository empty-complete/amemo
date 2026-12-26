# Versions of one record: plan

Specification: `docs/superpowers/specs/2026-12-23-amemo-record-versions-design.md`. Facts, file and line references and
test names: `docs/superpowers/specs/2026-12-23-amemo-record-versions-check.md` (called «the check» below). Where the check
proposes two ways, this plan decides.

## Decisions that bind every part

1. A record of a cloud crystal is an own row of that crystal. It keeps the server's id when the id is free here; else it
   gets a local uuid7 and `origin` holds the server's id. Wire id = `coalesce(origin, id)`. The same for revisions, links,
   review items; files through `sync_object.wire`.
2. Ids are translated in one module at the edge of the exchange (`amemo/sync_ids.py`): record, revision, file and link ids,
   also inside bodies (`canon.REF_FIELDS`, `atm:` and `obj:` in text). Inside the program every id is local.
   `sync_known.ref` stays local. When a body was translated, the server's hash is kept in `atom_revision.origin_hash`.
   There and back gives the server's hash; a property test proves it.
3. The database guard refuses, also in apply mode, every write to a row outside the crystal that is being exchanged.
4. An exchange pulls completely before it queues or pushes whenever the position is 0 or known rows are unconfirmed.
5. Formats `amem.sync/1` and `amem.bundle/3` stay. New: optional fields, and `features` in `GET /sync/state`.
6. The base of a comparison is the cloud text of the newest answer; before the first answer a common revision that is
   proven from the own database (same revision, `origin_revision_hash`, or equal version key).
7. A sent version always waits (`propose`), whatever its base. Accepting merges.
8. Only the final text leaves, built by one function for preview and sending; the click carries the digest.
9. No status is ever raised by update or merge; no review item is made by them.
10. Person only; tools and agents see, never act. Routes are off in team mode where they are local.

## Tables (migration 0059, one file, owned by part 2)

- `atom.origin`, unique `(crystal, coalesce(origin, id))`; `atom_revision.origin`, `.origin_hash`, `.parents uuid[]` (wire
  ids, no foreign key); `link.origin`; `review_item.origin`; `sync_object.wire`, key `(object_id, remote)`;
  `remote.retry`; `crystal.mirror jsonb` (address, base, name of the cloud crystal this one copies).
- `version_pair(id, mine, crystal, wire, cloud, found, different, created_at)`: own record, cloud crystal, wire id there,
  the cloud row or NULL when the copy is gone, how it was found (`id`, `publish`, `own`, `copy`, `import`, `equal`,
  `person`). Unique `(mine, crystal)`. Deleting a cloud row sets `cloud` to NULL and never deletes the pair.
- `version_answer(id, pair, answer, seen_key, seen_revision, seen_body, mine_before, mine_after, agent, at, undone_at)`,
  append-only. The newest row that is not undone is the base. `seen_body` is stored when the text is not one of the own
  revisions.
- All new local columns and tables are marked in `amemo/sync_schema.py` and are part of the backup.

## Parts

| Part | Content | Owns | Needs |
|---|---|---|---|
| 1 | Pure functions: version key, base search, three-text merge, state machine | `amemo/versions/{content,merge,state}.py` | — |
| 2 | Storage and exchange: migration, guard, id translation, cloud rows beside own ones, parked documents, pull before push, publish collision, disconnect, backup, two servers | `amemo/sql/0059`, `amemo/sync*.py`, `amemo/remote.py`, `amemo/backup.py`, `amemo/crystals.py` | — |
| 3 | Pairs, answers, actions, bulk, undo, summary, joined view for search, map, chats and tools, the HTTP contract | `amemo/versions/{store,actions,view}.py`, `amemo/service/http_versions.py`, the contract | 1, migration of 2 |
| 4 | Server: proposals, accepting as a merge, withdraw, branches, features; the outgoing filter and preview, also for publishing | `amemo/outgoing.py`, `amemo/review.py`, `amemo/check/__init__.py`, `amemo/sync_docs.py` | merge of 1 |
| 5 | Screens: strip, «Версии» with the graph, comparison, merge, sending, summary | `web/src/features/versions` and the places it replaces | contract of 3 and 4 |
| 6 | The twelve scenarios on the real server, random steps, mixed versions, traffic recorder | the stand of `test/cloud-live` | all |

Parts 1, 2 and 4 start together. Part 3 starts when the migration of part 2 is committed. Part 5 starts with the contract.
Every part is a pull request of its own; the order of merging is 1, 2, 4, 3, 5, 6. Migration numbers: part 2 has 0059,
part 4 has 0060.
