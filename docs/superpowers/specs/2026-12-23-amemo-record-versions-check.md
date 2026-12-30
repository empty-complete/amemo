# Design check: versions of one record (2026-12-23)


# storage

## Facts
- METHOD. Read only, about 40 calls. Nothing was run. Counts are grep counts over amemo/*.py and amemo/sql, so read them as sizes, not exact numbers.
- COUNT, record level. atom.crystal is used about 83 times in 34 files (aliases a. and atom. only). The rule of what a call may see is also built on it (amemo/visibility.py, _direct_row_sql), and so is search (amemo/search.py:336-344). About 24 foreign key columns point to atom(id).
- COUNT, revision level. atom_current is used 134 times in 51 files. It means 'the one current revision of this record' (amemo/sql/0001_core.sql:133-137). UNIQUE (atom_id, n) is 0001_core.sql:118. Four foreign keys use the pair (atom, n): 0014_link_review.sql:52-53, 0017_derived.sql:24, 0019_enrichment.sql:20. At least eight use atom_revision(id): 0001:141,148; 0002:78; 0006:16; 0007:12; 0046:24; 0047:3; 0051:36.
- COUNT, the rest. sync_known: about 50 uses, 31 of them in amemo/sync.py. link: 91 in 23 files. source: 28 in 18 files. Reference fields of a body: 107 mentions in 22 files. search_document: 26 in 13 files, primary key (target, record_id). embedding: primary key (target, revision_id, model_id), with a text_hash column (amemo/sql/0005_search.sql:7-17, 47-56).
- TODAY'S COLLISION. A cloud record whose id exists here in another crystal is refused and parked (amemo/sync.py:549-551). The same happens to a personal object with that id (sync.py:525), an object made on this device that gets a new version (sync.py:531), a personal link with that id (sync.py:678), and a review item of a personal record (_Apply.review). A cloud record that only refers to such a record is parked too, because its reference is not 'inside' (sync.py _check_doc, function mine).
- PARKED DOCUMENTS ARE COMPLETE. One row per document, the newest wins (sync.py _park; UNIQUE (remote, kind, ref) in 0036_crystal_sync.sql). They are retried only when a batch brings documents or retry_parked is set (sync.py:799). Above 10,000 the batch is rolled back and the position stays (sync.py:744).
- A BUNDLE IMPORT DOES NOT KEEP REVISION IDENTITY. The record id stays (amemo/bundle.py:2007, keep_ids=True). The revision gets a new uuid7 and number 1 (amemo/records.py:580-582). The body gets provenance.origin_base, origin_revision_hash and origin_agent (bundle.py:1286-1289), so its content_hash also differs. The original revision id stays only in import_history.origin_revision (0051_crystal_ontology.sql:8, bundle.py _write). That table is local and is never sent (amemo/sync_schema.py). Links keep their ids.
- REFERENCES IN A BODY are UUIDs, written by records.resolve_ref (amemo/records.py:349), and are part of content_hash (amemo/canon.py REF_FIELDS). An id is looked up by atom.id only (records.py:322). The crystal is considered only for keys (records.py:325-327). The projections atom_about and atom_derived store that id behind a foreign key and cannot be deleted (records.py:538-551).
- ONLY THE CURRENT REVISION IS SENT TODAY. queue_units takes atom_current (sync.py:1010 and on). History never leaves the computer.
- PUBLISH MOVES THE ROW. publish calls crystals.move (sync.py:1824-1870), so the record leaves the personal crystal. References count as inside only when the target row itself is in the cloud crystal (sync.py:1847; also records._check_closed, records.py:484).
- DISCONNECT HAS TWO FORMS. remote.remove keeps the copy, read-only, state 'detached' (amemo/remote.py:310-330). sync.disable purges it after a confirmation (sync.py:1664-1706). purge never deletes a record with a revision the server has not confirmed (sync.py:1735-1739). So a published record with older personal revisions stays, but locked inside the cloud crystal.
- RECONNECT. remote._store marks everything known as unconfirmed and sets the position to 0 (remote.py:239-257). _exchange then pushes before it pulls (sync.py:1348, pull is later). queue_units selects every record without a confirmed sync_known row. By reading, the whole copy is queued and offered as new records on reconnect. I did not run this. Check it with a test.
- OTHER ADDRESS. remote.taken refuses a crystal id that is a crystal of this device or a copy of another URL (remote.py:104-116). sync.attach repeats the check (sync.py:1625-1634). A server made from a copy of the home base has the home base's crystal id, because the team crystal is the main crystal (amemo/sync_docs.py team_crystal). So it is always refused.
- BACKUP leaves out remote, sync_known, sync_outbox, sync_object, sync_parked and sync_fetch (amemo/backup.py:95-100). The crystal row and its records are restored. After a restore the copy is therefore an ordinary unguarded crystal, and remote.taken refuses the reconnect that the comment at backup.py:92-93 promises.
- EXCHANGE FORMAT, READER. An unknown optional field is ignored. Precedent: 'kinds' in the state answer (sync_docs.py:85-89), and credit and ontology in revisions. An unknown document type stops the whole exchange (sync.py:337). Another format string stops it with format_newer (sync.py _format).
- EXCHANGE FORMAT, SENDER. The server refuses extra fields in a push unit and in a pushed record (sync_docs.py:382, 397). A pushed record may already carry base, and is then an edit with its own revision id and number (sync_docs.py:692). The number must be the next one (records.py:586-590). push calls check.submit without on_stale (sync_docs.py:731) and the default is reject (amemo/check/__init__.py:127). Only POST /submit makes a divergence (amemo/api.py:3077).
- THE GUARD IS OFF WHILE A BATCH IS APPLIED. amemo_sync_guard returns at once when amemo.sync = 'apply' (0036_crystal_sync.sql). Personal rows are protected only by the Python checks in _Apply.
- DUPLICATES never cross crystals. Candidates share one crystal and cloud copies are left out (amemo/duplicates.py:56, 214, 219). A pair from two crystals is refused as other_crystal, a cloud pair as team_copy (duplicates.py:681, 686).
- FORWARDED ACTIONS all go through one function, sync.forward (sync.py:1379). About six callers send record ids: amemo/api.py:2109, 2133, 2149, 2416, 2968 and sync.py:1508.
- PERSONAL COPY makes a new record with derived_from, and finds an earlier copy by the batch reason 'personal copy of atm:...' (amemo/api.py:1901-1965).
- EVERY NEW TABLE AND COLUMN must be classified in amemo/sync_schema.py, or tests/test_sync_tables.py fails (sync_schema.py:1-9).

## Problems

### [must] Choose B, but as a rule about ids: id is local, origin is shared
Why: Variant A changes the meaning of atom.crystal (34 files) and atom_current (51 files). Status, folder, key and kind also sit on atom and differ per crystal. That is a rewrite of rights and search in one release. A side store of cloud JSON would be smaller, but the cloud crystal would then look empty to the person who uploaded his own records. Lists, review and editing there all need atom rows.

Proposal: One rule for atom, atom_revision, link and review_item: a received document keeps the server's id if that id is free here. Otherwise the row gets a new local uuid7, and origin holds the server's id. 'Wire id' means coalesce(origin, id). The exchange, bundles and references in bodies speak wire ids only. origin is NULL on all old rows, so nothing is backfilled. sync_known keeps local ids, so its structure and nearly all of its ~50 uses stay as they are. atom_current, visibility, UNIQUE (atom_id, n) and the search tables stay too.

### [must] Migration 0059: exact tables, columns and keys
Why: It must be instant on large bases. The triggers that make revisions and links immutable forbid backfilling them.

Proposal: 0059_record_versions.sql:
ALTER TABLE atom ADD COLUMN origin uuid CHECK (origin <> id);
CREATE UNIQUE INDEX atom_crystal_origin ON atom (crystal, (coalesce(origin, id)));
CREATE INDEX atom_origin ON atom (origin) WHERE origin IS NOT NULL;
ALTER TABLE atom_revision ADD COLUMN origin uuid CHECK (origin <> id), ADD COLUMN parents uuid[];
CREATE UNIQUE INDEX atom_revision_origin ON atom_revision (atom_id, origin) WHERE origin IS NOT NULL;
ALTER TABLE link ADD COLUMN origin uuid CHECK (origin <> id); index on origin WHERE NOT NULL;
ALTER TABLE review_item ADD COLUMN origin uuid; same index;
ALTER TABLE sync_object ADD COLUMN wire uuid; PRIMARY KEY becomes (object_id, remote); UNIQUE INDEX (remote, coalesce(wire, object_id));
ALTER TABLE remote ADD COLUMN retry boolean NOT NULL DEFAULT false; UPDATE remote SET retry = true WHERE it has sync_parked rows;
ALTER TABLE crystal ADD COLUMN mirror jsonb, filled from remote as {url, base, name};
CREATE TABLE record_pair (mine uuid REFERENCES atom ON DELETE CASCADE, cloud uuid REFERENCES atom ON DELETE CASCADE, mine_revision uuid, cloud_revision uuid, base_mine uuid, base_cloud uuid, state text CHECK (state IN ('same','cloud_newer','mine_newer','sent','diverged','no_common')), PRIMARY KEY (mine, cloud));
CREATE TABLE version_answer (mine uuid REFERENCES atom ON DELETE CASCADE, crystal uuid, cloud_revision uuid, agent text, at timestamptz, PRIMARY KEY (mine, crystal)).
record_pair is derived and can be rebuilt. version_answer holds the wire id of the cloud revision, so 'keep mine' survives a purge and a reconnect. parents holds wire ids without a foreign key, because a parent may live only on another computer. The unique index on atom cannot fail on old data, because ids are already unique. The new columns stay out of the atom_current view: its column list was fixed when it was created.

### [must] How a received document finds its row
Why: Today the lookup is by primary key, and a taken id is an error. Child rows collide as well once a published record has been brought home and the server is met again.

Proposal: In _Apply (sync.py:548-742):
1. record: the row in this crystal with wire id W. None: insert with id W if free, else a new id with origin W.
2. revision: the row under that record with id = W or origin = W. The number n stays the server's number.
3. link and review: the same rule; ends and record are mapped to local rows.
4. object: if W is a personal object here, make a separate object with wire = W. This follows the existing policy that a personal object is never shared.
5. source rows of a remapped revision get new ids. status_log and folder_log rows of a remapped record are compared by (record, value, time), not by id. Otherwise ON CONFLICT DO NOTHING drops the cloud history silently.
_check_doc and sync_parked keep working on wire ids. The set 'inside' becomes the wire ids of known rows.

### [must] The draft finds the common revision by original revision id. That fails in the owner's first scenario
Why: Records uploaded as a bundle have new revision ids and a changed body on the server. Neither ids nor content_hash match, so all 412 records would look diverged.

Proposal: Search in two ways.
By lineage: walk back from both current revisions over wire ids. Parents NULL means the previous accepted revision of the same row. Take the newest common one.
By text, if ids give nothing: the newest cloud revision whose text key equals one of mine. The text key is content_hash without the provenance origin fields, with references mapped to wire ids. provenance.origin_revision_hash counts as a key too. bundle._local_keys already does most of this.
State: equal text keys mean 'same', whatever the ids. Else the side equal to the base has not changed. Else 'diverged'. No base means 'no_common', and never an automatic merge.
Compare only the two current revisions and the base, not each step.
For new imports also store parents = [the original revision id from the bundle row], so lineage is explicit.

### [must] References must be resolved per crystal, including in projections
Why: The draft says this already works as for keys. It does not: ids are looked up globally. A cloud record about Y would point at my own Y. A cloud chat limited to that crystal would then hide the record, because a derived_from target it may not see makes the record invisible (visibility.py tainted_inputs_sql).

Proposal: Never rewrite a body. Add one SQL function amemo_version_row(wire, crystal): first the row of this crystal with that wire id, then the row with id = wire, then another row with that origin (main, personal, cloud). Use it in _project_atom, _refresh (editions), source.edition_id, _check_closed (records.py:484), publish and publish_preview, bundle closure, cloud_scope.clean and the label lookups. resolve_ref writes the wire id, not the local id, so new bodies stay identical everywhere. The API returns the row's own ref plus origin.

### [must] Merged revisions with two parents
Why: UNIQUE (atom_id, n) is only a line. A graph needs parents. But parent ids of private revisions should not leave the computer.

Proposal: Every new revision writes parents. A normal edit: [previous]. An edit from an older base: [that base]. 'Take the cloud one': a new revision on my row with the cloud text and parents [mine, cloud]. A merge: the same two parents. Number n is always the next one of my row. The old text stays in history.
When it is sent, parents the server does not know are removed. What remains is the server revision it was made from, which push already carries as base. So the first step needs no new push field. The server writes parents = [base] itself and sends parents in the revision document.

### [must] Send 'my version' through the existing push with base
Why: The road exists: resend_lost already sends {id, revision, n, payload, base} (sync.py:1495-1500). It has a built-in lock, because the number must be the next one.

Proposal: Pull first. If my base is the server's current revision: push with n = server's highest number + 1. If the server moved, it refuses, and the state is computed again. If versions diverged and the person wants to propose without merging: POST /submit with base_revision, which makes a divergence. Send my revision's own id when the body is unchanged. When it comes back, that id is taken here, so the cloud row gets a local id with origin. Before anything leaves, check on this computer that every reference is known to that server, that no person record is involved, and that the files are chosen. Today the server detects a foreign reference only after it has received the text (sync_docs.py:711). Send only while online. If the answer is lost, the next pull shows the truth.

### [must] Keep amem.sync/1 and amem.bundle/3. The draft's new format would hurt
Why: A new format string makes every older client stop completely with format_newer. Optional fields are ignored by the readers.

Proposal: Exchange: add 'parents' (and later 'branch') to the revision document, and 'features': ['versions'] to the state answer. Do not add a document type.
Older client, new server: works as today and still parks its own duplicates.
New client, older server: twins, comparing, taking, merging and sending all work. Only parents are missing, and the text key covers that. Do not send new push fields unless the server names the feature.
Bundle: the id is the wire id, 'parents' is an optional field of a revision, and only one version per record is included. Prefer the version of the chosen crystal, otherwise the personal one, and name the omitted ones in a warning. The import reads named fields and does not reject extra ones (bundle.py _check_row).

### [must] Forwarded actions need id translation
Why: Editing, review, merge and undo of a cloud twin go to the server with the local id, which the server does not know.

Proposal: Translate inside sync.forward only: local to wire in path, parameters and body; wire to local in the answer. Build the map from rows of that crystal where origin IS NOT NULL. For most records it is empty and nothing changes.

### [must] Make 'an exchange cannot touch my row' true in the database
Why: The draft calls it physically impossible. Today the guard is switched off in apply mode, so one mapping mistake would write into a personal record. This feature adds exactly such mappings.

Proposal: Change amemo_sync_guard: in apply mode, raise if the row's crystal is not a connected crystal, and if a link's two ends are in different crystals. Purge does not use this mode. This is the cheapest protection in the whole design.

### [must] Publishing can collide with a record the server already has
Why: publish moves the row first. If the server already holds that id from a bundle, it answers id_taken. The next pull then mixes both under one row, because the crystal now matches, and revision 1 clashes (sync.py:622).

Proposal: publish pulls first. If the crystal already has a row with that wire id, refuse and offer 'Send my version'. A referenced record that has a twin there counts as already published. If an arriving record meets a row that was moved in from a personal crystal and was never accepted by the server, move that row back to its former crystal (crystal_log has it), then insert the cloud row beside it. Do the same on an id_taken refusal. crystals.move and crystals.merge must also report the new unique index as a normal refusal.

### [must] After disconnecting, my published records must be able to live on
Why: Publishing moves the record. Purge then deletes it, or leaves it locked in the cloud crystal if it has older revisions. That breaks 'each goes on alone'.

Proposal: disable gets a choice, on by default: 'keep my records at home'. Records moved in from a personal crystal go back there with id and full history. Records I wrote directly in the cloud crystal become a new own version: new row, origin, current text, parents [cloud revision]. If home already has a version, nothing is moved. Then purge runs as today. record_pair rows go by cascade; version_answer stays. For remove (detached), the copy stays read-only, and 'my version' can be made from any record in it.

### [must] Reconnect should pull before it pushes
Why: After remote._store everything is unconfirmed, and _exchange pushes first. By reading, the copy would be offered to the server as new records. On a restored server, lost records would return without a click, although resend_lost exists to ask first.

Proposal: While the position is 0, or known rows are unconfirmed, pull completely and only then queue and push. Never queue a row that has a sync_known row, confirmed or not; those belong to resend_lost. resend_lost, lost_revisions and _drop_if_held can then stay as they are. A clash on (atom_id, n) inside the copy still parks, as today.

### [must] Backup and restore break the next meeting
Why: After a restore the cloud copy is unguarded and the reconnect is refused.

Proposal: origin, parents and version_answer travel in the dump without extra work; record_pair can be rebuilt. The new crystal.mirror also travels. On restore, for every crystal with mirror, create a detached remote row without a token and mark all its records, revisions and links as known but unconfirmed. The guard then works again, reconnect to the same address is allowed, and the pull confirms what the server has. Tell the person that unsent texts of the cloud crystal need a look after a restore, because the dump cannot tell them apart. The token still never enters the backup.

### [must] Taking over what is parked today
Why: The parked documents are complete, but an idle crystal would keep them until something changes on the server.

Proposal: If remote.retry is true, the next pull applies one empty batch with retry_parked, as _drop_if_held does at sync.py:1551, and clears the flag. Documents are already sorted record, revision, link, so the twins appear in one pass. A connection stopped at 10,000 heals itself: its batch was rolled back and is fetched again.

### [should] Search, map and vectors would show and compute everything twice
Why: Both rows have a search document and a vector. For 5000 records that is 5000 more embedding runs on a home computer.

Proposal: When no crystal is chosen, map a cloud hit to my row through record_pair after ranking and drop the repeat. Do the same in lists and on the map. When the cloud crystal is chosen, show its row. Before computing a vector, copy one with the same model and text_hash. The duplicate search needs no change, because it never crosses crystals.

### [should] The draft is wrong about duplicates with different ids
Why: It says the duplicate search already finds them. It compares records of one crystal only and skips cloud copies. 'This is one record' therefore has nothing to start from. It is also harder than it looks: my bodies already contain the old id.

Proposal: Leave it out of this release and say so. If the owner insists: a manual action on two opened records sets origin on my row once. Refuse if my row already has a twin, because a row has only one origin. The text key and sending must then map the old id to the wire id.

### [should] Server branches without new states
Why: New revision states or document types would break older clients.

Proposal: A branch is an ordinary pending or declined revision with a name. Table revision_branch (revision uuid PRIMARY KEY REFERENCES atom_revision, name, agent, created_at, hidden_at, hidden_by). It travels as an optional 'branch' field of the revision document, and its trigger writes a 'revision' line to sync_log. A declined revision is never current, so nothing changes for readers of atom_current. To continue a branch, send a new proposal whose parent is the branch head. Only here does push need an optional 'parents', limited to revisions of that record on that server.

### [should] Files of cloud twins
Why: A body names obj:W, which on this computer may be a personal object with other versions. sync_object also allows one server per object, so a file published to two servers is refused as personal_file.

Proposal: source rows use the local object id. Attachments read obj: from the body, so they need the lookup (remote, wire) before the plain id. The new key (object_id, remote) solves the second server; fix ON CONFLICT (object_id) at sync.py:522. fetch_files should first copy a file with the same digest from the local store instead of downloading it.

### [should] Importing a bundle when only the cloud copy has the record
Why: The import finds the row by id and tries to add a pending revision to a guarded cloud row.

Proposal: The import looks for a personal version by wire id. None: it creates one in the chosen crystal, with a new local id and origin if the id is taken. An existing personal version keeps today's behaviour: a pending revision with an 'imported' item.

### [could] A server that moved to another address
Why: Same crystal id, other URL is refused. For a small own server a changed domain is likely. The refusal itself is right: any server may name any id.

Proposal: Allow it only for a detached or stopped copy, after an explicit question 'the same server at a new address?', and pull before any push. A server rebuilt from a bundle has another crystal id and needs nothing special: it becomes a new cloud crystal, and its records pair by wire id.

## Decisions
- **Variant A or B?** B, amended: a nullable origin column, and a local id only when the id is taken. — Rights, search, the review queue and editing keep working, because each row still belongs to one crystal. Old rows do not change. A touches 51 files through atom_current alone.
- **New versions of the exchange and bundle formats, as the draft asks?** No. Keep amem.sync/1 and amem.bundle/3 with optional fields and a feature list in the state answer. — A new format stops every older client. Optional fields do not, and the code already has this precedent.
- **Should 'publish' keep moving the record, or leave a copy at home?** Keep moving. Bring the records back on disconnect, by default. — Moving works offline, is tested, and makes no second row for each record. The owner's wish to go on alone matters at the moment of disconnecting.
- **'Send together with history' in this release?** Leave it out. Each sent version becomes a point on the server's branch. The server's full history already comes to every member. — It is the only action that could leak old private text and cannot be undone. It also needs a new bulk road into the server.
- **What happens to 'personal copy'?** Replace it with 'my version': same crystal choice, but origin set and parents pointing to the cloud revision, without derived_from. Existing copies stay as they are. — Two similar actions would confuse people. A personal copy has a new identity and would never meet its original again. Rewriting old copies in a migration is a risk without need.
- **Can a version be sent without a connection?** No. Show 'yours is newer' and send when online. — The outbox is built for rows that live in the cloud crystal. A queued version could be outdated before it leaves.
- **'This is one record' for records with different ids?** Not in this release. — The search for such pairs does not exist across crystals, and changing an identity later is the riskiest write in the draft.
- **Where are state and answers kept?** State in the derived table record_pair, updated when either row gets a new current revision. The answer 'keep mine' in version_answer. Neither leaves the computer. — The summary for a whole crystal becomes one count query, and a wrong state can always be computed again.

## Work
- [medium] 1. Migration 0059, amemo_version_row, the stricter guard, and the classification of new tables and columns. | files: amemo/sql/0059_record_versions.sql, amemo/sync_schema.py, new amemo/versions.py (wire id, text key, common revision, state) | tests: Migrate a filled 0058 base: row counts and content hashes unchanged, all origins NULL. The guard refuses an apply-mode write to a personal row and a link across crystals. test_sync_tables. Unit tests of the common revision: linear, merged twice, bundle import, no common revision.
- [medium] 2. Resolve references per crystal and write wire ids. | files: amemo/records.py (resolve, resolve_ref, _project_atom, _refresh, _check_closed), amemo/lookup.py, amemo/cloud_scope.py, amemo/attachments.py | tests: A cloud record about Y points to the cloud Y, my record to mine. A cloud chat limited to the crystal sees the cloud record. Hashes stay unchanged. rebuild_projections gives the same rows.
- [large] 3. Receive twins: records, revisions, links, reviews, objects, logs; take over parked documents; pull before push on reconnect; return a colliding published row. | files: amemo/sync.py (_Apply, _check_doc, apply_batch, pull, _exchange, queue_units), amemo/remote.py, amemo/objects.py | tests: Upload 500 records by bundle, connect: 500 'same', nothing parked, personal rows byte-identical. Apply the same batch twice: no change. A base with parked rows heals after the upgrade. Published row against a record already on the server. Reconnect queues nothing. Two servers holding the same record.
- [medium] 4. Parents and state: write parents on every new revision, keep record_pair current, remember 'keep mine'. | files: amemo/records.py (_write_revision), amemo/versions.py, amemo/sync_docs.py (_revision_rows, build, state), amemo/bundle.py (parents on import) | tests: Each row of the draft's state table. The same tag renamed on both sides gives 'same'. The answer holds until the cloud revision changes, and survives purge and reconnect.
- [large] 5. Actions: take, merge, my version, send, propose; id translation in forward. | files: amemo/versions.py, amemo/sync.py (forward, _unit_body), amemo/api.py (personal_copy, _sync_route), new amemo/service/http_versions.py | tests: Take adds a revision and keeps the old one. A merge returns from the server as 'same'. The server moved between compare and send: refused, nothing lost. A private reference stops the send before any request (recorded transport). A reader can make a version and cannot send. Editing a cloud twin reaches the right record on the server.
- [medium] 6. Publish, disconnect, purge, detached copy. | files: amemo/sync.py (publish, publish_preview, disable, purge), amemo/crystals.py (move, merge) | tests: Publish, disconnect with 'keep mine': same id and full history at home. Reconnect after a month with changes on both sides: 'diverged' with the right common revision. Purge leaves every personal row unchanged. A chain with a twin needs no publishing.
- [medium] 7. Backup, restore and bundles. | files: amemo/backup.py (_quiesce), amemo/bundle.py (_select, _closure, _record_rows, _plan_record) | tests: Restore: the copy is guarded, reconnect works, nothing is pushed by itself, no token in the dump. Export with both versions holds one of them and a warning. An older bundle still imports. Import when only the cloud copy has the record.
- [medium] 8. One record in search, lists and map; reuse of vectors. | files: amemo/search.py, amemo/lookup.py, amemo/embed.py, the map query | tests: One hit without a chosen crystal, the cloud row with it. A text found only in the cloud version still leads to the record. Pairs with equal text start no new embedding.
- [medium] 9. Server branches. Start only after steps 1-8 pass against a real server. | files: amemo/sql (revision_branch, may be part of 0059), amemo/sync_docs.py, amemo/sync.py, amemo/review.py, amemo/service/access.py | tests: Three members and three branches. A declined branch never becomes current. An older client keeps exchanging. Only an administrator hides a branch.
- [medium] 10. Compatibility run on GitHub Actions over the draft's eight scenarios. | files: tests/sync_support.py, new tests/test_sync_versions.py | tests: New client with a server without 'features', and a 0058 client with the new server. After every step: no revision that existed before is missing, and the recorded requests contain no personal text that was not sent by a click.

# rights

## Facts
- Scope of this review. All paths are relative to  (commit 8b7a674c). I only read code. I ran no test, server or database. The draft changed while I worked. I re-read it (commit 0f771e2b, new section on the remote base), and this answer refers to that text.
- RIGHTS TABLE, correct today. Reader sees records, history and the sync log (amemo/service/access.py:94, :109). Push, submit and resolving a review item need a member (access.py:117-118, :124). A member takes or declines any divergence (tests/test_sync_divergence.py:63) and a reader cannot (:101). A model cannot decide a divergence, only 'semantic' items (amemo/review.py:38-39, :402-404).
- RIGHTS TABLE, missing or not existing today. There is no route, table or log action for 'hide somebody's branch'. There is no row for withdrawing one's own version, for agents or for the Catalyst. Undo of a batch is own for a member and any for an administrator (access.py:126, own_changeset :405-418).
- A MEMBER'S EDIT IS NOT ALWAYS A PROPOSAL. The server makes an edit wait only when base_revision differs from the current number (amemo/check/__init__.py:290-295). With an equal number a person's edit becomes current at once, and a record that is the person's own becomes 'verified' (:250-262).
- Readers already see every waiting and declined text. sync_docs.build filters by crystal only, not by review_state (amemo/sync_docs.py:144-151, :289-312). The log starts from the whole history of the crystal (amemo/sql/0036_crystal_sync.sql:97-126).
- ONLY THE CURRENT TEXT LEAVES TODAY. queue_units takes atom_current (amemo/sync.py:1031-1036). _unit_body sends id, revision, n and payload (:1199-1203). The server accepts one revision per record and refuses extra fields (amemo/sync_docs.py:382-407). The older sync spec says earlier revisions travel as history (2026-12-14-amemo-crystal-sync-design.md:80-81). The code does not do that, and this is the safer behaviour.
- What the payload carries: tags, key, quotes and provenance, unchanged (amemo/sync.py:1200). Provenance can hold import_path, import_vault, import_url and import_author (amemo/model_v1.py:750-757, written at amemo/migrate/writer.py:77). So the Obsidian folder path and vault name go to the server. The record's own folder is not in the push body.
- Files: original_name, url and retrieved_at are sent (amemo/sync.py:1190-1197), although the docstring says the name never leaves (:1168-1169). A file that is not in sync_object stops the unit (:1183-1188). Publishing adds only files of sources, not attachments (:1865-1868).
- PEOPLE AND PRIVATE RECORDS: the publish check is weaker than the draft assumes. 'person' is refused only for records reached through the chain, not for a record chosen directly (amemo/sync.py:1834-1856). The kind rule stops only models (amemo/team_kinds.py:266). I found no check of scope.visibility='private' in sync.py, sync_docs.py or crystals.py. Bundles do have one (amemo/bundle.py:217-218, :249-275).
- References in plain text are not checked. The chain check reads only structured fields (amemo/canon.py:41-52, amemo/sync.py:430-440). The editor writes [[title]] into the text (web/src/features/write/BodyEditor.tsx:133), so titles of private notes can leave inside the text.
- Automatic sending: every record in a connected crystal that sync_known does not confirm is queued (amemo/sync.py:1031-1036) and sent at the next exchange (:1217-1231). The key is atom.id = sync_known.ref. sync_known has ref as its only primary key (amemo/sql/0036_crystal_sync.sql:148-160).
- THE DATABASE DOES NOT PROTECT PERSONAL ROWS FROM THE EXCHANGE. amemo_sync_guard returns at once in mode 'apply' (0036_crystal_sync.sql:233-235). Protection is only in Python: record (amemo/sync.py:550), link (:677), review item (:716). Today's test is tests/test_sync_e2e.py:201.
- Code that switches immutability triggers off and deletes: sync.purge (amemo/sync.py:1729-1820) and sync._drop_if_held (:1519-1552). Both trust sync_known.confirmed to decide that a text also exists on the server (:1735-1739, :1524-1526).
- Row visibility needs a granted crystal, a public current revision and no hidden input through derived_from (amemo/visibility.py:102-138). A personal copy keeps derived_from to the cloud original (amemo/api.py:1945). So a chat without the cloud crystal does not see the copy.
- The second barrier for cloud chats, cloud_scope.clean, recognises UUIDs only (amemo/cloud_scope.py:230-270). A crystal name, a status or the words 'newer in the cloud' pass through it.
- New crystals are open to the Catalyst by default: mode 'service' (amemo/catalyst/scope.py:45, :58). The server ceiling is 'read' for a reader and 'deny' for revoked, detached, other_server or no role (amemo/sql/0045_catalyst_scope.sql:25-32). Cloud chat grants list crystals by id, so a new crystal is not included (amemo/oauth.py:684-706).
- Catalyst exclusion works by atom id (amemo/visibility.py:113, amemo/sql/0046_catalyst_memory.sql:21). A second row with another id is not covered by it.
- Bundle import changes the body. It adds origin_base, origin_revision_hash and origin_agent (amemo/bundle.py:1286-1289). So the hash on the server differs from the hash at home. The existing comparison without origin fields is at :1307-1319. Earlier revisions go to import_history, which is LOCAL (amemo/sync_schema.py:34) and is not sent to members.
- Merging works only inside one crystal and never in a team copy (amemo/merges.py:307-317). The duplicate scan has the same limits (amemo/duplicates.py:214-219). So the draft's row 'no common history, similar text: a pair in duplicates' does not exist today for a personal and a cloud record.
- Taking a divergence is careful only if details.current_revision is present. If it is missing, the text is written over later edits (amemo/review.py:503-517).
- Role and revocation: the role is refreshed before every exchange (amemo/sync.py:869-878). 401 becomes 'revoked' and stops the exchange (:259-261). 403 rejects one unit and keeps the text (:1285-1288). Removing a member revokes the tokens and keeps the records (amemo/team.py:497-516). Unsent text stays on the device (tests/test_sync_e2e.py:271).
- Connecting again resets the cursor and marks known ids unconfirmed, but leaves sync_outbox as it is (amemo/remote.py:236-254). Queued units would then go out without a new click.
- Backups leave out remote, sync_known, sync_outbox and sync_object (amemo/backup.py:95-100). After a restore the cloud rows are ordinary rows of a crystal without a connection. The guard is off (0036:233) and connecting the same crystal is refused (amemo/remote.py:114-116).
- The access log holds sign-ins, invitations, tokens, roles and refusals, never record actions (amemo/sql/0033_team.sql:50-60). Who wrote or decided a version is in changeset and verification (amemo/review.py:424-427).
- A format change stops the exchange completely: another FORMAT value gives 'format_newer' (amemo/sync.py:284-290, FORMAT at amemo/sync.py:41 and amemo/sync_docs.py:24).

## Problems

### [must] The draft is wrong: 'Send' would often replace the main version at once
Why: The draft says a member's version arrives as a proposal, as today. Today it waits only when the base number is stale (amemo/check/__init__.py:290-295). An imported record can have revision 5 at home and revision 1 on the server. If numbers happen to match, the sent text becomes main immediately. This is the replacement the owner forbids.

Proposal: Add an explicit flag 'propose' to the server submit. The revision then always waits, even with a fresh base. Name the base by the server's revision id, never by number. Always store details.current_revision, or amemo/review.py:505-517 may write over later edits. The client sends only if GET /sync/state announces this ability, because an old server could ignore the flag. Tests: test_sending_my_version_never_changes_the_current_revision (base equal, stale, missing); test_same_number_from_two_histories_is_not_a_common_base; test_taking_a_proposal_after_another_edit_asks_again; test_an_old_server_gets_no_proposal.

### [must] Show and send exactly the same outgoing text
Why: The payload leaves unfiltered (amemo/sync.py:1200). It carries import path and vault name, tags, key, quotes, file names and [[titles]] of private notes. The publish preview shows only the chain of records (amemo/sync.py:1990-2035).

Proposal: One function outgoing(record) builds the body for both the preview and the sending. The click carries the digest of the previewed body, and a different digest is refused. Drop provenance.import_* and origin_*. Refuse scope.visibility=private, <private> marks and kind person. Refuse structured references to personal records. List tags that are new for the server, file names, and mentions in the text that match personal records. Publishing uses the same function. There the clean text must become a new local revision first, because the server returns the same revision id and a changed hash would be set aside (amemo/sync.py:609-610). Tests: test_send_preview_equals_the_wire_body; test_import_path_and_vault_never_leave; test_private_and_person_records_are_refused_when_chosen_directly; test_new_tags_and_mentions_are_listed_before_sending.

### [must] A hostile server or member can pretend to know your record
Why: The client chooses record ids on push (amemo/sync_docs.py:361-369, :406). An id can become known through any published reference. Someone can create a record with your id. If the origin or the parents from the server are believed, 'Update 20' would import their text as a simple newer version.

Proposal: Origin is only a hint. A common base counts only when that revision is in my own history on this computer. Match by revision id plus hash, or by provenance.origin_revision_hash, and recompute the hash locally. Take the base text only from my database. Without a proven base the state is 'diverged, no common history'. It is never offered in a bulk action. Never ask the server whether it has certain ids. Tests: test_forged_parent_is_not_a_base; test_planted_record_with_my_id_never_enters_bulk_update; test_connect_sends_no_personal_id_or_hash (record every request).

### [must] 'The exchange physically cannot change my row' is not true yet
Why: In mode 'apply' the database guard lets everything through (0036_crystal_sync.sql:233-235). Variant B adds id mapping. One mapping mistake could then write into a personal record.

Proposal: Tighten the guard. In mode 'apply', writes to atom, atom_revision, link, source, review_item, status_log and folder_log are allowed only when the record belongs to the connected crystal named in a session setting. Tests: test_apply_mode_cannot_write_a_personal_row (each table, direct SQL); test_a_full_exchange_leaves_personal_rows_byte_identical (hash of all personal rows before and after, with forged documents).

### [must] Id mapping can echo the cloud back or delete the only copy
Why: queue_units, _unsent, purge, lost_revisions and _drop_if_held all compare atom or revision ids with sync_known.ref. If cloud rows get local ids and one place still uses the server id, two things can happen. The whole cloud copy is sent back as new records. Or a text that exists only here counts as confirmed and is deleted by purge.

Proposal: Keep one rule: sync_known.ref is always the local id, and the server id sits in its own column. Do the mapping in one module at the edge of the exchange. Purge deletes a revision only if its server id and hash were received from this server. Tests: test_nothing_is_queued_after_connecting_with_5000_twins; test_purge_keeps_my_row_and_every_unconfirmed_text; test_drop_if_held_never_touches_a_personal_row; test_two_servers_with_the_same_origin.

### [must] Messages about 'another version' can leak a crystal to a chat or the Catalyst
Why: Variant B keeps rows apart, so row visibility stays correct. The leak is in the joined view: the strip, the graph, the count, the search mark and the agent message. cloud_scope.clean removes UUIDs, not names or states (amemo/cloud_scope.py:230-270).

Proposal: One function versions_of(record) reads both rows through visibility.record_sql and visibility.revision_sql. If the other row is not visible, the answer is the same as for a record without versions. Merge rows in search only after the visibility filter and before the limit. A job limited to chosen atoms never extends to the twin. The Catalyst exclusion also covers rows of the same origin. Tests: extend test_canary_no_cloud_tool_ever_shows_or_changes_hidden_records (tests/test_cloud_access.py:1036) with a hidden twin whose text, crystal name, author and tags contain SECRET; test_catalyst_job_on_my_row_never_reads_the_cloud_row; test_excluded_record_stays_excluded_in_its_cloud_version.

### [must] 'Update' would mark unread cloud text as verified
Why: A person's edit of their own record sets 'verified' (amemo/check/__init__.py:257-262). 'Update 20' would confirm twenty texts nobody read. Agents trust that status. It also contradicts the draft rule that a check does not pass from one version to another.

Proposal: Update and merge never raise a status. After one record: the lower of my status and the cloud status. After a bulk action: at most needs_review, without queue items. One bulk action is one changeset with one undo. A private mark on my record always survives. My folder is never replaced. Tests: test_bulk_update_never_leaves_verified; test_update_keeps_private_visibility_and_folder; test_bulk_update_is_undone_in_one_step.

### [must] Leave out 'With history'
Why: No path sends history today. Every old revision may hold private text, old references and file names. Text cannot be taken back: tables are immutable and other computers already hold copies.

Proposal: Do not build it in this release. Each sent text stays on the server as one dot, so the sent dots form the branch the owner wants. Earlier private dots stay at home. Do not send the parent ids of a merge that are private. Send only parents the server itself gave us. Do not expose import_history in the new screen. Mark all new local columns LOCAL in amemo/sync_schema.py; tests/test_sync_tables.py then forces a decision. Tests: test_merge_sent_to_server_names_no_private_parent; test_imported_history_is_not_shown_to_members.

### [must] A queued version could leave months later without a click
Why: sync_outbox survives disconnecting and connecting again (amemo/remote.py:236-254). A version queued before a revocation would go out after a new invitation.

Proposal: Sending a version works only with a connection. No queue. This is already the rule for edits of records known to the server (amemo/sync.py:1379-1391). Repeat a lost answer with the same batch id. Check the role again on the server, and on 403 keep my text and show the reason. For ordinary new records waiting in the queue, ask once after a new connection. Tests: test_send_offline_is_refused_and_nothing_is_queued; test_reconnect_after_removal_sends_nothing_without_a_click; test_role_lowered_between_preview_and_send.

### [must] New actions need a person at every door
Why: The draft says agents do not merge or send. The server route for submit allows a member's model today (amemo/service/access.py:117). Any new local route or tool without a gate would let an agent copy team text into a personal crystal, or the reverse.

Proposal: Local routes (update, merge, keep, send) use session.person_only (amemo/service/session.py:142-149). On the server, 'propose' uses Rule(MEMBER, person=True). Local routes are OFF in team mode. New tools go to CLOUD_NEVER. An agent only submits a normal draft text for the person. Existing agent edits of cloud records stay as they are; say so in the spec. Tests: test_versions_actions_refuse_agent_token_and_cloud; the existing route and tool inventories (tests/test_team_access.py, tests/test_cloud_access.py:1098) must list the new names.

### [must] Correct the rights table
Why: The table has no withdrawal and no agent column. 'Hide somebody's branch' promises something the program cannot do, because copies are already on other computers. Offering it would mislead people after a slip.

Proposal: Remove 'hide' from this release. Add: withdraw my own waiting version (author or administrator); decline (any member, as today); agent and Catalyst: compare only what they may read. State on the send screen: 'All participants, readers too, will see this text at once. It stays after you leave.' For a removed member the text stays with the name. Tests: a role matrix for reader, member, author, administrator, model, revoked token and removed member on each new route.

### [must] Origin must survive disconnecting, backup and restore
Why: Tables tied to remote are deleted with it, and backups skip them (amemo/backup.py:95-100). Origin stored there is lost, and the next meeting makes duplicates. After a restore the old cloud copy also blocks connecting (amemo/remote.py:114-116) and loses its guard.

Proposal: Store origin and parents on the record and revision, without a foreign key to remote. Copy the last common text into my own history when I update, so purge cannot remove it. Mark a crystal as a cloud copy on the crystal row itself. Then the guard works after a restore, and the same server and crystal can be adopted again after confirmation. Tests: test_reunion_after_purge_finds_the_common_revision; test_restore_then_connect_keeps_both_versions_and_sends_nothing.

### [must] Migration of waiting cloud versions
Why: Cloud versions of my records now lie in sync_parked. They are tried again only when a batch brings something (amemo/sync.py:798-799). A person at the 10,000 limit is stopped and gets nothing. A migration that re-keys rows can also confuse my row with the cloud row.

Proposal: The migration only adds columns and changes no id and no text. Existing cloud rows get origin = own id. Then reset the cursor and read the crystal again from the start. Clear parked documents only after the new read has applied them. Tests: test_migration_changes_no_personal_row (hash before and after); test_parked_twins_appear_after_upgrade; test_upgrade_at_the_parked_limit_recovers.

### [should] Copied cloud text becomes visible where the cloud crystal is not
Why: Today a personal copy is hidden from a chat that has no access to the cloud crystal (amemo/api.py:1945 with amemo/visibility.py:124-138). 'Update' or 'Merge' puts the same text into my row without derived_from. A chat with access to my crystal would then read team text.

Proposal: Treat the click as permission, but show it. The confirmation names each active chat and the Catalyst when they can read my crystal and not the cloud one. Do not reuse derived_from: my own record would vanish from my own chat. Test: test_update_warns_when_a_grant_covers_only_my_crystal.

### [should] Drop the setting 'Update my records that I did not change'
Why: It breaks rule 2 of the draft: my version changes only by my action. With it, a hostile server changes home notes without a click. Bulk update on the summary gives nearly the same comfort.

Proposal: Leave it out of this release. Test: test_exchange_alone_never_adds_a_revision_to_my_row.

### [should] Branches on the server can reuse what exists
Why: A declined text already stays in the history with its author, and everyone sees it. The base is already in the review item details (amemo/check/__init__.py:401-402). A new branch object with a name, state and hiding adds rights, a log and text to protect.

Proposal: A branch is a chain of revisions with a parent. Its label is author and date. Another member continues it by proposing with that revision as the base. Add only a parent field to the revision and its document. Do not add free branch names now. Tests: test_a_third_member_continues_a_declined_version; test_three_branches_keep_every_text.

### [should] Server and computers updated at different times
Why: Raising FORMAT stops the exchange for every old client or old server (amemo/sync.py:284-290). Nothing is lost, but the remote base stands still. The draft now makes the remote base the main path.

Proposal: Add the parent as an optional field and announce abilities in /sync/state. Keep amem.sync/1 readable. New actions are disabled with 'update the server' when the ability is missing. Raise the format only if a document really changes its meaning. Tests: test_new_client_old_server and test_old_client_new_server on the container setup over HTTPS: edits, no loss, no unexpected sending.

### [should] Access log and service log
Why: The draft does not say what is logged. The access log is a closed list about access, and administrators read it.

Proposal: Write nothing about versions there. Changeset and verification already hold who, when and the decision. Never log text, titles, tags or base hashes in service logs. My local choices ('keep mine', a fork of a reader) are not reported to the server. Test: test_version_actions_write_no_text_to_logs_and_no_fork_notice_to_the_server.

### [could] Limits against flooding
Why: A hostile member can send many versions of one record. A hostile server can send long or circular parent chains.

Proposal: At most 20 waiting versions per member and record. Walk parents with a visited set and a step limit, and show 'history is shortened'. Render all names and texts as text. Test: test_cyclic_and_very_long_parents_do_not_block_the_page.

## Decisions
- **Variant A or variant B?** Variant B, with the stricter database guard as a condition. — Each row stays in one crystal, so today's visibility rules keep working (amemo/visibility.py:102-138). Leaks can then happen only in the joined view, which is one place to test. Variant A would rewrite visibility, search and rights together.
- **Does 'Send' replace the main version when nobody else changed it?** No. A sent version always waits as a proposal. The sender, as a member, may accept it with a second, separate click. — The owner said it must never replace. One rule is easy to explain and to test. Members already have the right to accept (tests/test_sync_divergence.py:63).
- **Is 'With history' in this release?** No. Only the shown final text leaves. Sent texts form the branch on the server. — It is the largest leak risk, it cannot be undone, and no code for it exists. The owner's wish that others can fetch his branch is met by the sent texts.
- **May the administrator hide a branch?** Not in this release. Offer 'Withdraw my version' and 'Decline'. — Copies are already on other computers. A button that seems to erase would be false safety.
- **What status does my record get after 'Update' or 'Merge'?** Never higher than before and never higher than the cloud one. After a bulk action at most 'needs review', without tasks in the queue. — Today's rule would set 'verified' on text nobody read (amemo/check/__init__.py:257-262).
- **May team text in my personal record be read by a chat that has no access to the cloud crystal?** Yes after the person's click, with one line in the confirmation naming these chats and the Catalyst. — Hiding the record would look like a loss in the person's own chat. Silent widening would be a leak. This is a policy choice, so the owner should confirm it.
- **May records about people and private records be sent when chosen directly?** No, for sending a version and for publishing. The person can make a separate cleaned note. — The draft relies on a check that covers only linked records (amemo/sync.py:1846-1856). The owner asks that private text never leaves by accident.
- **Can a version be sent without a connection?** No. The button says that a connection is needed. — A queue can send later, after a role change or a new connection, when the person no longer expects it.
- **What may a reader do?** See and compare all versions, keep and develop an own version at home, take texts from the server. Nothing leaves for the server, and the server is not told about the fork. — This matches the access table (amemo/service/access.py:94, :109, :117) and the owner's words that a reader can perhaps only fork.
- **What happens after a revoked device or a removed member?** The own version stays and can be edited. The cloud copy stays readable with its date until the person deletes it. The Catalyst loses the cloud copy. The person can still take a cloud text as an own version. — This is today's behaviour (amemo/sql/0045_catalyst_scope.sql:27-31, tests/test_sync_e2e.py:271). The interface should not claim that revoking erases data on the computer.

## Work
- [medium] 1. Safety tests first: personal rows byte-identical after any exchange, nothing queued after connecting with twins, recorder of all outgoing requests. | files: tests/sync_support.py, tests/test_sync_e2e.py, new tests/test_versions_safety.py | tests: test_a_full_exchange_leaves_personal_rows_byte_identical; test_nothing_is_queued_after_connecting_with_5000_twins; test_connect_sends_no_personal_id_or_hash. Change test_sync_e2e.py:201: the forged document may appear as a cloud row, my row stays the same.
- [medium] 2. Migration: origin and parents without a foreign key to remote, cloud mark on the crystal, stricter guard in mode 'apply', decision for each new column in the sync registry. | files: amemo/sql/0059_*.sql (new), amemo/sync_schema.py, amemo/backup.py | tests: test_apply_mode_cannot_write_a_personal_row; test_migration_changes_no_personal_row; test_sync_tables.py; test_restore_then_connect_keeps_both_versions_and_sends_nothing
- [large] 3. Id mapping at the edge of the exchange, then check every user of sync_known: queue_units, _unsent, disable, purge, lost_revisions, _drop_if_held. Read the crystal again after the upgrade. | files: amemo/sync.py, new amemo/sync_ids.py, amemo/remote.py | tests: test_purge_keeps_my_row_and_every_unconfirmed_text; test_drop_if_held_never_touches_a_personal_row; test_two_servers_with_the_same_origin; test_parked_twins_appear_after_upgrade
- [medium] 4. State of versions with a base proven from my own history. Forged origin becomes 'diverged, no common history'. | files: new amemo/versions.py, amemo/bundle.py (reuse the comparison without origin fields) | tests: test_forged_parent_is_not_a_base; test_planted_record_with_my_id_never_enters_bulk_update; test_imported_copy_is_seen_as_equal
- [medium] 5. Visibility of the joined view for chats, agents and the Catalyst. | files: amemo/versions.py, amemo/visibility.py, amemo/search.py, amemo/recipes.py, amemo/service/mcp.py, amemo/catalyst/scope.py | tests: canary at tests/test_cloud_access.py:1036 with a hidden twin and a secret crystal name; test_catalyst_job_on_my_row_never_reads_the_cloud_row; test_excluded_record_stays_excluded_in_its_cloud_version
- [medium] 6. Update, merge and keep mine: person only, status never raised, private mark kept, one changeset per bulk action with undo. | files: amemo/versions.py, amemo/api.py, amemo/check/__init__.py, amemo/service/http_sync.py, amemo/service/access.py | tests: test_bulk_update_never_leaves_verified; test_update_keeps_private_visibility_and_folder; test_bulk_update_is_undone_in_one_step; test_versions_actions_refuse_agent_token_and_cloud
- [medium] 7. One outgoing filter and preview, used by 'Send' and by publishing. Sending only with a connection and with the digest of the preview. | files: new amemo/outgoing.py, amemo/sync.py (publish, publish_preview, _unit_body), amemo/service/http_sync.py, web/src/features/record | tests: test_send_preview_equals_the_wire_body; test_import_path_and_vault_never_leave; test_private_and_person_records_are_refused_when_chosen_directly; test_send_offline_is_refused_and_nothing_is_queued
- [medium] 8. Server: explicit proposal, base by revision id, parent field, withdrawal of one's own version, announced abilities. | files: amemo/check/__init__.py, amemo/review.py, amemo/sync_docs.py, amemo/service/access.py, amemo/service/http_v1.py | tests: test_sending_my_version_never_changes_the_current_revision; test_taking_a_proposal_after_another_edit_asks_again; test_a_third_member_continues_a_declined_version; role matrix for all new routes
- [large] 9. Run on the real path: server in containers over HTTPS, two separate installations, mixed versions, removed member, restored server, hostile server double. Check the recorded traffic for a secret marker. | files: tests (new end-to-end scenario), deploy, docker-compose.team.yml | tests: test_new_client_old_server; test_old_client_new_server; test_reunion_after_purge_finds_the_common_revision; test_secret_marker_never_appears_in_traffic_or_logs

# scenarios

## Facts
- Reading only. Nothing was run. The draft changed while I read it (new section «Удалённая база — главный путь выпуска»); this review is against the newer text. All paths are in .
- A record whose id exists here in ANY other crystal is refused, not only in a personal one: amemo/sync.py:548-551. Its revisions, links and review items are then parked too, because their record is not «inside»: sync.py:388 and the link and review branches of _check_doc.
- More than 10,000 parked documents stop the exchange: sync.py:744, 841-845. One record is at least two documents (record + revision). So 5000 own records reach exactly 10,000, and one link or file more stops the exchange.
- Files collide too. A server object with the id of a personal object is refused (sync.py:524-525), and then every revision that cites it is refused (sync.py:400-412). The draft's list of ids to map names records, revisions and links, but not files.
- A bundle import keeps record ids but gives every revision a new id and number: records.py:580-582. It also rewrites the body: provenance gets origin_base, origin_revision_hash and origin_agent (bundle.py:1285-1290). So the content_hash of an untouched record differs between home and server.
- origin_revision_hash is the content_hash of the source revision. It is a ready-made pointer to the common text for bundles already uploaded. A second import overwrites it with the hash from the previous server (bundle.py:1287-1288), so a chain of two servers hides the first origin. bundle._without_origin (bundle.py:1138) and _local_keys already compare bodies without these fields.
- Importing a bundle again over a changed record makes a pending revision and one 'imported' review item per record: bundle.py:1303-1304. A locally retired record is skipped and never revived: bundle.py:1294-1299. Only an administrator can import a bundle on a team server: service/access.py:134.
- The base id of a server is the id of its team crystal: sync_docs.py:88. A server rebuilt from a bundle therefore has another base, and the exchange stops with other_server: sync.py:872-875. A server restored from a backup keeps the base, but the journal position is unknown (cursor_unknown): sync_docs.py:103-109.
- On reconnect the copy forgets journal positions and marks everything unconfirmed (remote.py:239-255). Revisions the server lost stay here and are sent only on request (sync.py:1453, 1468). A server revision with a number already used here is parked (sync.py:619-622). UNIQUE (atom_id, n) is in sql/0001_core.sql:118.
- Disconnecting without deleting keeps the copy, guarded (remote.py:310-328). Turning sync off deletes the copy with its revisions and all of sync_known (sync.py:1715, 1781, 1813). A common text kept only there is gone.
- An edit from an old base on the server becomes a pending revision plus a 'divergence' review item: check/__init__.py:291-301 and 402; api.py:3077. An edit from the CURRENT base becomes the main version at once. The draft says a sent version always waits for a decision; that is wrong.
- Accepting a divergent edit takes its whole body, not its changes: review.py:494-518. If its number is higher than the current one it becomes current directly. Two edits A (n 6) and B (n 7) from base 5, accepted in that order, leave only B's text current. A stays in the history only.
- The same function asks again if another revision came in between: review.py:503-515. By reading: three proposals accepted newest first need 5 answers, and the final text is one person's.
- A divergence item never closes by itself while the edit is pending: review.py:104-106.
- The present divergence screen compares two versions without the base: web/src/features/team/Divergence.tsx:43-68. «Merge» starts from the other person's text (line 145). Differences that are not text stay as in the current version and are only named. Saving is two calls, an edit and then a refusal of the item (lines 157-164), so a failure between them leaves the item open.
- merges.py joins two DIFFERENT records. It has no base: sets are united (82), a different text is appended after a blank line (119-132), so a removed tag returns and an edited text appears twice. It refuses records of different crystals (309). Usable parts: FIELD_RULES, which a test checks against the schema (94), the choices/conflicts form of plan(), the value key by property and qualifiers (207), RANK (42).
- The word diff in web/src/features/review/diff.ts compares two texts only. There is no three-way merge of text or of fields in the code I read.
- The duplicate search looks inside one crystal and skips connected crystals: duplicates.py:56, 214-219. Kinds that do not name a thing give no candidates (duplicates.py:48-50; vocab.naming, vocab.py:44-51). 'note' is of family 'work' (packs/core/vocab/kind.yaml:64), so notes from Obsidian are never offered. The draft says the opposite.
- Imported notes carry import_source, import_vault, import_path and import_hash (sha256 of the original text) in provenance: migrate/writer.py:76-78. This identifies one note moved twice.
- A tag rename writes one revision per own record, in batches of 200, and rewrites #tag inside texts and mechanical titles. It skips records of connected crystals and records with a pending revision: tags.py:245-290. The rename is recorded in the changeset and can be replayed on another body: migrate/writer.py:348-372. A team server refuses renames: service/access.py:46-48, 93.
- A split makes new child records and leaves the parent live and unchanged: derived.py:279-330. A merge retires the second record (superseded) and adds merged_into; records.resolve can follow it (records.py:305-330).
- A personal copy of a cloud record already exists (api.py:1901-1966). It is a new record with derived_from and no pinned base revision. A verified original gives a verified copy, any other gives an audit item per copy. This contradicts the draft's rule that «проверено» does not pass between versions.
- A person's edit through check.submit makes the record 'verified': check/__init__.py:250-262.
- The level-4 near-duplicate check compares across all crystals, by text (check/level4.py:48-62) and by vector (287). With an own row and a cloud row side by side, each will be reported as a duplicate of the other; for a model's new record a warning means needs_review and a queue item (check/__init__.py:246-268, 407-413).
- Push carries only the current revision of a record, never its history: sync.py:1010-1040, 1166-1205. «Без истории» is already the behaviour today.
- Compatibility: one document of an unknown type makes an old client refuse the whole batch (sync.py:335-337). An extra field in a push unit is refused by an old server (sync_docs.py:378-384). Extra fields in a pulled document or in /sync/state are ignored; 'kinds' was added that way (sync_docs.py:81-89).
- One person on two computers has one uid only if the second joined with a device invitation. Otherwise the server answers identity_taken or identity_mismatch: team.py:401, 413.

## Problems

### [must] The comparison base must be the last ANSWERED cloud text, not the last common revision
Why: This is the one mistake in the draft that creates endless conflicts. After «Оставить мою» the last common revision stays old. The next cloud edit is compared with that old base, so every place already refused comes back. After a year of daily edits the list of conflicts only grows.

Proposal: Every answer (update, merge, keep mine) moves the base to the cloud text the person has just seen. «Оставить мою» means «I saw it, my text stays». Next time only changes made after that text count. The own revision is not touched and no new revision is written.

### [must] Two versions must be compared by a version key, not by content_hash or revision id
Why: The server's import changes the provenance, the revision id and the number. By content_hash all 5000 untouched records would look different on the first connection. The order of tags, or a file with another id but the same content, would also keep two equal versions «different» for ever.

Proposal: One function version_key(body). It leaves out ref, key, provenance and confidence. References to records are replaced by the id of the pair, files by their sha256. Tags, aliases, codes, about, derived_from, sources and attachments are sorted. Text is NFC, without spaces at line ends and blank edges. Equal key = same version, whatever the ids. To find the first base, try in this order: same revision id (published records); origin_revision_hash; equal version key of any own and any cloud revision, the newest own one first.

### [must] Exact stored facts: two small local tables
Why: The draft names states but not what decides them. Without that, reconnecting, a rebuilt server or a deleted copy brings the old questions back. A base kept as a link to a cloud revision disappears when the copy is deleted.

Proposal: version_pair: own record, cloud record (empty when the copy is gone), server crystal, line (main or a branch), how it was found (id, publish, copy, import path, person), «это разные» mark. version_answer, append-only: pair, answer (same, updated, merged, kept, sent, withdrawn), version key of the cloud text seen, own revision before and after, who, when. The body of the seen cloud text is stored too when it is not one of the own revisions. The newest valid row is the base. The rows also give the graph its second parents and make undo possible. Both tables stay on this computer, survive disconnecting and are part of the own backup. No foreign key may block or be removed by sync.purge.

### [must] The state machine
Why: There must be one rule, computed from facts, with the same result after every exchange and restart.

Proposal: First match wins. 0) Marked «это разные»: nothing. 1) Own record rejected, outdated or replaced: nothing on the record, a line in «Версии», no bulk action touches it. 2) No cloud copy: OWN ALONE, date of last exchange in «Версии». 3) Own key = cloud key: SAME, shown as nothing; the base moves silently. 4) Cloud record rejected, outdated or replaced: CLOUD RETIRED, one quiet line with the reason. 5) No base: UNKNOWN, «Сравнить» only. 6) Cloud key = seen key: OWN GOES ON, quiet; «Сравнить» and «Предложить» in «Версии». 7) Own key = seen key: CLOUD NEWER. 8) Both moved: three-way merge; no shared place = CAN BE MERGED, otherwise DIVERGED with a list of places. If the last answer was «Оставить мою», states 7 and 8 show only a dot on the versions icon: no strip, no counter. An answer expires only when the cloud key changes. It does not expire by time, own edits, status, folder, links, reconnecting or a rebuilt server. «Решу потом» closes the summary; it stays as a line in Settings and never opens again by itself.

### [must] The promise «no endless conflicts» as six testable rules
Why: A promise without rules cannot be checked before the release.

Proposal: 1) One cloud text is asked about at most once per computer. 2) After any answer the state is SAME or OWN GOES ON. 3) A place is in conflict only if both sides changed it after the seen text. 4) Merging the same three texts gives the same version key on every computer; otherwise two people can merge each other for ever. 5) An exchange never writes an own revision and never writes an answer, except the silent SAME. 6) No version state creates a review item. Check them with a random-steps test: two installations, one server, random edits, disconnects and answers.

### [must] The draft contradicts itself about the review queue
Why: It says divergence is a state and not a task. It also says a sent version works like today's edit that waits for a decision. That edit IS a queue item for every member (check/__init__.py:402). With daily proposals the shared queue grows without end.

Proposal: Never in the queue: newer, mergeable, diverged and unknown pairs; tag-only differences; status differences; both versions as duplicates of each other; continued branches; records that differ in a repeated bundle upload. In the queue: only an explicit «Предложить», one open item per person and record. A newer proposal by the same person replaces the older one in the item; the older text stays in the branch. «Оставить веткой на сервере» makes no item.

### [must] Merge by parts: the rule for each part
Why: merges.plan has no base. It returns removed tags and appends the whole other text, so it cannot be used as it is.

Proposal: New pure function merge3(base, own, cloud). One side changed: take that change. Both made the same change: take it. Title and aliases: title per language is one place; aliases are a set. Kind: one place; the result must pass the template check. Tags, codes, about, derived_from, qualifiers, attachments: sets, (base minus removed by either side) plus added by either side, no question. Sources: a set; the same source = same file hash or address, same place and same quote. Property values: one place per property with its qualifiers (merges vkey). external_ids: one place per key. Formula, table, dates, rank, basis, edition_of, project: one place each. Key, provenance, confidence: always own, never a question. scope.visibility: always own, never taken from the cloud and never sent; a private record is not sent at all. Reuse FIELD_RULES and its schema test, so a new field without a rule fails the test. With no base: sets are united, any other difference is a place with own preselected, and bulk merge skips the record. Never use merges._merge_text here.

### [must] Text by paragraphs: what counts as the same place
Why: A list without blank lines is one Markdown paragraph. Two people ticking two different items would then be in conflict. Two notes added at the end of a journal are the commonest case, and git calls that a conflict.

Proposal: The unit is one line; a fenced code block is one unit; blank lines belong to the unit above. Same place = both sides changed or removed the same base unit in different ways. Neighbouring units are not a conflict. One side removed a unit and the other changed it: a conflict. Both added different lines at one point: keep both, cloud first, and show it in the preview; no question. Always cloud first, so the result does not depend on who merges. Before comparing, replay the recorded tag renames of each side since the base on the base text (migrate/writer.py:348-372). A body above a set number of units is one place. Do not merge inside a line in this release.

### [must] «Отправить» can overwrite the main version
Why: An edit sent with the current base becomes main at once. After «Оставить мою» the base IS the current cloud text. So «Отправить» would remove Anna's edit from the main version without anyone agreeing. That is replacement.

Proposal: The action is «Предложить» and carries an explicit mark that the text waits for a decision, whatever its base. If the person may change the main version, a second action «Сделать основной» first shows what it removes and whose it was. The server checks that the main version is still the one shown.

### [must] Accepting a divergent edit today replaces the other person's edit
Why: review._take_divergent takes the whole body. Two or three accepted proposals leave one person's text as current. The rest is only in the history. This happens in today's team crystal, without the new feature.

Proposal: Accepting = merge3(revision it was based on, current, proposal). No shared place: write the merged revision with one click. Shared place: show the places. «Взять целиком» stays as a separate choice that says what it removes. Use one screen for this and for own versions. Save the merged revision and close the item in one server call.

### [must] «Обновить мою» must not make the text «проверено» and must not fill the queue
Why: A person's edit through check.submit always becomes verified. «Обновить 5000» would mark 5000 unread texts as checked. Marking them needs_review with items would give 5000 questions.

Proposal: Write updates and merges like a tag rename: revision by revision, 200 per changeset, not through check.submit. The new status is the lower of the two (merges.RANK), without a review item. Merging one record with the result on screen counts as the person's own edit. Undo the whole action with one button (records.revert skips records edited later) and withdraw its answers. Records that fail the template check are skipped and counted.

### [must] Separate row: agreed, but translate ids at the exchange boundary
Why: The own row and the cloud row must live side by side, and variant B does this. But if references inside cloud bodies keep server ids, every reader must know how to resolve them: links, map, search, visibility, sources. One forgotten place shows the own record instead of the cloud one. The collision also happens between two cloud copies.

Proposal: Give a local id only when the server's id is already taken here; other records keep their ids, so old copies need no rewrite. On pull, translate record, file, revision and link ids in the body and store the server's hash in sync_known. On push and forward, translate back. A test checks that translating there and back gives the same hash. If a server file has the same id and the same hash as a personal file, map it to a separate copy object, so that personal names and versions never leave.

### [must] A new exchange format is not needed for the first two steps
Why: The draft plans a new format and «обновите amemo». The new section of the draft says servers and computers are updated at different times. All facts for states, base and merge already arrive in amem.sync/1: bodies, provenance and all revisions.

Proposal: Steps 1 and 2 work with today's server. Only proposals and branches need the server. Announce them with an optional field in /sync/state, as with 'kinds'. Send branches as an extra field of the record document, never as a new document type. Without the field the buttons are not shown and one line says «сервер нужно обновить».

### [must] The two versions will be reported as duplicates of each other
Why: The level-4 check searches across crystals. Agents' records would get a warning and a queue item because of the other version of the same record.

Proposal: Exclude the paired record in level 4, in similar records and in the link proposals of maintenance. Do it in one shared SQL condition and test it with a paired record.

### [should] «Личная копия» and «своя версия» would be two buttons for one thing
Why: personal_copy already makes a separate record from a cloud one. It does not remember which revision it came from, so nobody can tell later what is new.

Proposal: Make it «Вести свою версию»: the same record text, a pair, and the seen revision recorded at once. No audit item. Existing copies are recognised by their changeset reason; the base is searched by version key, otherwise the state is UNKNOWN.

### [must] Scenario 1: 5000 own records imported as a bundle, then connected
Why: Today: nothing is asked, but the exchange stops in 'conflict' when parked documents pass 10,000. The cloud version is invisible. Draft: one summary, but with a plain hash comparison all 5000 look changed, because the import rewrote the bodies.

Proposal: Pull creates 5000 cloud rows. Bases are found by origin_revision_hash. Summary: 4968 the same, 20 newer, 12 changed on both sides (8 can be merged). Asked: 1 summary, 2 clicks; 4 records keep a strip and never force an answer. Lost: nothing. Rejected and private records are not in the bundle and stay without a pair. Upload needs an administrator.

### [must] Scenario 2: both sides edited the same record
Why: Today, for two edits of a cloud record: 1 queue item for the whole team in either case, no base shown, and «take» replaces the text. For an own and a cloud version there is nothing today.

Proposal: Different places: 1 strip, 1 click, result shown first. Same place: 1 strip, one choice per place, own preselected. «Оставить мою» is always one click. Forced questions: 0. Lost: nothing; both parents stay in the graph.

### [must] Scenario 3: a month apart, a third person continued my branch
Why: Today nobody can continue a waiting edit: an edit based on it diverges again. If the copy was deleted on disconnecting, the common text is gone as well, and the return is a comparison without a base.

Proposal: The base text survives in version_answer. On return there are two lines: main, and «вашу ветку продолжила Анна», where the base is the revision I had sent. The record shows one strip: main first, with the branch named in the same line. Other people's branches appear only in the graph. Asked: 1 summary, then at most 1 strip per record. Lost: nothing. What the third person did only at home is not visible until sent; say so in the interface.

### [must] Scenario 4: the server was rebuilt from a backup or a bundle
Why: Backup: same crystal, shorter journal. New server revisions can take numbers the copy already uses and get parked. Bundle: another crystal id, so a new connection. Then every record collides with the OLD COPY, even for a person with no personal copies. A bundle also carries no server branches or waiting proposals.

Proposal: Backup: reconnect. Cloud head = the newest confirmed revision. Revisions the server lost become a line «есть только у вас», with one button for all. Local numbers are given in order of arrival and the server's number is kept beside. Bundle: 1 question on connecting: «Это тот же кристалл, созданный заново?» Yes: the old copy becomes a read-only line of the history and the pairs move by record id. Earlier answers hold because they are kept by version key. Asked: 1. Lost on the server: old history, branches and open proposals; say this before a rebuild from a bundle and recommend a backup. Computers with the old copy keep it.

### [must] Scenario 5: a reader keeps an own version
Why: Today the reader gets a personal copy without a pair: new cloud edits are never noticed.

Proposal: «Вести свою версию» makes an own record with a pair. The reader sees states, compares and merges at home. Buttons that send are not shown. If the role rises, «Предложить» appears; if it falls or access is revoked, the own version stays. Asked: 0. Leaves the computer: nothing. Lost: nothing.

### [must] Scenario 6: three people keep three branches
Why: Today: three proposals from one base. Accepted oldest first: 3 answers and only the last text is current. Newest first: 5 answers and again one text.

Proposal: Each person is compared only with main and with the own branch, never with all others. So three branches give at most 1 strip per person, not 3. On the server: 1 item per explicit proposal, and each accepted one is merged with the main version of that moment. No limit on branches, but one named branch per person, device and record. Lost: nothing.

### [must] Scenario 7: a tag renamed on 5000 records on one side
Why: A rename also changes #tag inside the text and mechanical titles. A set rule for tags is not enough: every paragraph with that tag counts as changed. If branches are stored as pending revisions, the rename also skips those records.

Proposal: Renamed at home, cloud unchanged: OWN GOES ON for 5000, asked 0. Cloud also edited 20 of them: merged after replaying the rename, asked 1 summary. Tag changed in the cloud, own untouched: one summary line «только теги: 5000» and one click. Store kept branches so that they do not count as waiting edits. Lost: nothing.

Decided on 2026-12-25: records whose text changed in the cloud while the tag was renamed at home are opened one by one, as every text changed on both sides (see «Разные только теги» below). The rename is replayed, so there is no place to choose in them.

### [should] Scenario 8: two own computers and one server, one person
Why: Pairs and answers are local, so each computer asks once. The danger is elsewhere. Both computers send «my branch», and the second can hide the first. If the second computer uploads its own bundle, the server makes one review item per differing record, up to 5000.

Proposal: A branch belongs to person and device. A new head is accepted only if it follows the head this computer last saw; otherwise a second line «Филипп · ноутбук» appears. A repeated bundle upload gives one summary for the administrator, not items. Recommend a cloud crystal for one's own records on two computers: then there are no pairs at all. The second computer must join with a device invitation; explain this instead of showing identity_taken. Asked: 1 summary per computer. Lost: nothing.

### [must] Scenario 9: rejected or replaced on one side, alive on the other
Why: Status is part of the exchanged record, so the cloud row changes at once. A bulk «Обновить» must not revive or retire an own record.

Proposal: Cloud retired: one quiet line with who and why; the action «Отклонить и мою» is offered, never done. Own retired: nothing on the record, excluded from bulk actions as in the bundle import. Back to life: the state is computed again and the old answer still holds. Asked: 0. Lost: nothing.

### [must] Scenario 10: one Obsidian folder moved twice, ids differ
Why: The draft leaves this to the duplicate search. That search never compares crystals and never looks at notes, so the person sees every note twice and gets no hint. If it did work, it would give thousands of pairs to answer.

Proposal: At connection, pair notes with the same import_source, import_vault and import_path, one to one. Same import_hash: pair automatically, and the first import is the base. Otherwise one line: «312 заметок из той же папки: связать», one click for all, with a sample list. Different vault names or several candidates: not offered in bulk. Files compare by hash. A mistaken pair is removed with «это разные», which holds for good. Asked: 0 or 1. Lost: nothing.

### [should] Scenario 11: split into parts or merged with another on one side
Why: A split leaves the parent live and unchanged, so the pair is still right, but the parts do not follow later cloud edits. A merge retires the second record while the cloud still edits it.

Proposal: Split: the pair stays with the parent; the strip adds «у записи есть части: 3», and updating the parent does not touch them. Own merge of B into A: the pair of B stays quiet, and its cloud edits are a line in «Версии» of A. Cloud merge of B into A: own A sees CLOUD NEWER, own B sees CLOUD RETIRED with the action «Объединить и у меня» (merges.merge on own records only). Never follow merged_into into another crystal. Asked: 0. Lost: nothing.

### [must] Scenario 12: daily edits by someone, my answer is always «keep mine»
Why: Draft: only a mark after the first answer, but the old base makes the comparison worse every day.

Proposal: Day 1: one strip, one click. From day 2: a dot on the versions icon, no counter and no summary line that asks. When the person opens «Версии», only edits after the last answer are listed as new; older ones are marked «вы оставили свою». Asked in a year: 1. Lost: nothing. Stored: one base text per pair, not one per day.

## Decisions
- **After «Оставить мою», what happens when the cloud text changes again?** Only a dot on the versions icon. No strip, no counter, no notice. — The person has said this version goes its own way. Anything louder repeats the question every day.
- **Both sides added different lines at the same point: ask or keep both?** Keep both, cloud first, and show it in the preview. — Nothing is lost, and this is the commonest case in journals and lists. A fixed order gives the same result on every computer.
- **Are status, folder and links part of a version?** No. Only the record body is a version. A different status is one quiet line. Folder stays own. New cloud links are shown in the comparison and are not copied in this release. — Status and folder are decisions inside one crystal. Copying links needs both ends paired and opens a second kind of conflict.
- **What status does a record get after «Обновить» or bulk «Объединить»?** The lower of the two statuses, without a review item. — The person has not read 5000 texts, so they must not become «проверено». A queue of 5000 items would break the main promise.
- **May the server merge two members' edits of one cloud record by itself when they touch different places?** Yes, for edits made by people. The author sees «объединено с правкой Анны», and undo is available. Edits by models keep today's rule. — Both may edit the main version anyway, and today each such pair costs the whole team a queue item. If the owner wants the safest start, offer it as one click instead.
- **Is «Отправить вместе с историей» in this release?** No. Send only the final text and the reference to the seen cloud revision. — Push has never carried history. Sending it cannot be taken back, needs its own privacy check, and no scenario here needs it. The complete history stays at home in the graph.
- **Is the setting «Обновлять мои записи, которые я не менял» in this release?** No. The bulk button is enough. — It would be the only way for an own record to change without a click, against the owner's rule. It can be added later without a migration.
- **Which own record belongs to the pair when an own version exists in two personal crystals?** One pair per own record and server crystal. Several own records may point to the same cloud record; each has its own state. — It needs no choice and no extra question.
- **Do answers travel between two computers of one person?** No. Answers stay on the computer where they were given. — Exchanging them needs a new private channel through a shared server. The price is one summary per computer.
- **The server was created again from a bundle: connect old pairs automatically?** Ask one question for the whole crystal, and only when the address is the same or most record ids match a copy kept here. — The server itself reports its crystal and record ids. Trusting them silently could attach old answers and a copy to a stranger's server.

## Work
- [large] 1. version_key, finding the base, and merge3 as pure functions without a database | files: new amemo/versions.py; reuse amemo/merges.py (FIELD_RULES, value key), amemo/bundle.py (_without_origin), amemo/migrate/writer.py (renames, renamed), amemo/canon.py | tests: Every schema field has a rule. A bundle import does not change the key. Merging the same three texts twice or on two computers gives one key. A removed tag stays removed. Both add a line: both are kept. Two list items edited: no conflict. Same line: one place. Renamed tag plus an edited paragraph: no conflict. No base: nothing is taken silently.
- [medium] 2. Tables version_pair and version_answer, and the state machine | files: new amemo/sql/0059_*.sql (check the free number at merge time), amemo/versions.py, amemo/backup.py | tests: A table test for all nine states in order. The six promise rules as a random-steps test. An old database migrates with no pairs and nothing changed. Deleting the copy keeps base texts and answers.
- [large] 3. The cloud version beside the own one: local ids on collision for records, files, revisions and links, translated on pull and on push | files: amemo/sync.py (_check_doc, _Apply.record, object, revision, link, _unit_body, forward, purge), amemo/sql | tests: 5000 own records on the server: nothing parked, in_sync, own rows byte for byte the same. There and back gives the server's hash. A personal file with the same id is not renamed and not sent. A copy parked by an earlier version recovers after the update. Collision with another cloud copy.
- [medium] 4. Pairing at connection and one summary: by id, publish, personal copy, import path | files: amemo/versions.py, amemo/sync.py, amemo/api.py (personal_copy), web Settings → Crystals | tests: Scenarios 1, 5, 8 and 10 on two installations and one server. Same folder twice: no visible doubles. Ambiguous paths are not paired. «Это разные» holds after reconnecting.
- [medium] 5. Update, merge, keep mine and undo, for one record and in bulk | files: amemo/versions.py, amemo/records.py (write path as in amemo/tags.py), amemo/api.py, amemo/service/http_v1.py, amemo/service/access.py | tests: Bulk update of 5000: no review items, no «проверено» gained, undo restores texts, statuses and answers. Records edited later are skipped. Retired records are untouched. A stopped run continues. Agents are refused.
- [medium] 6. Keep both versions out of the queue and out of duplicates | files: amemo/check/level4.py, amemo/duplicates.py, amemo/search.py, maintenance link proposals, amemo/visibility.py | tests: An agent edits a paired record: no duplicate warning because of the pair. Search returns one row per pair. A cloud chat allowed only one crystal never learns that the other version exists.
- [medium] 7. Fix accepting on the server: merge instead of replace, one call, one item per person and record | files: amemo/review.py (_take_divergent), amemo/check/__init__.py, amemo/api.py, web/src/features/team/Divergence.tsx | tests: Three proposals from one base in any order: 3 answers, all non-overlapping edits present. Overlapping ones show places. A failure in the middle leaves nothing half done. An old client still sees and resolves the item.
- [large] 8. «Предложить» and branches on the server behind an announced ability | files: amemo/sync_docs.py, amemo/sync.py, amemo/service/http_sync.py, amemo/service/access.py, amemo/bundle.py, amemo/sql | tests: New client with old server and old client with new server: exchange works, nothing lost, one line says what to update. A proposal never becomes main by itself, even from the current base. Two devices of one person: two lines, none hidden. A reader is refused by the server, not only by the interface. A private record is refused.
- [large] 9. Strip, dot, comparison and merge screen, the graph «Версии» | files: web/src/features/record, web/src/features/team, reuse web/src/features/review/diff.ts | tests: Interface tests per state: what is shown and which buttons. After «Оставить мою» no strip appears again. The merge screen starts from the merged text, not from the other person's. Screenshots in both themes on CI.
- [medium] 10. Rebuilt server and return after a month | files: amemo/remote.py, amemo/sync.py (settle, lost_revisions, resend_lost), docs | tests: On containers over HTTPS with two installations: restore from a backup with new edits and colliding numbers; rebuild from a bundle; disconnect with and without deleting the copy; a third person continues the branch. Count the questions and compare them with this walkthrough.

# screens

## Facts
- ROOT for every path below:  (main at 8b7a674c). Shared controls were read in interface-pass. The draft was reread after it changed (new section on the remote base as the main path).
- Today the server version of a record that already exists here is set aside, not shown: amemo/sync.py:550-551 raises 'exists here in another crystal', sync.py:829-840 parks it, and more than 10,000 parked documents stop the exchange (sync.py:744, 842-845). The person sees only a 'partial copy' with that raw English reason: web/src/features/team/words.ts:21-24.
- THE DRAFT IS IMPRECISE ABOUT PUBLISHING. Publishing moves the record into the cloud crystal (sync.py:1824-1869, crystals.move at 1862). Its history stays on this computer, but the server gets only the current revision (sync.py:1010-1013 and 1031-1036). So after publishing there is NO own version, and old revisions already never leave.
- THE DRAFT IS WRONG ABOUT DUPLICATES. The duplicate scan pairs records of the same crystal only (amemo/duplicates.py:214) and skips connected crystals (duplicates.py:219). An own record and a similar cloud record with another id are never offered as a pair today.
- THE DRAFT CONTRADICTS TODAY'S QUEUE. A divergence is a review reason (amemo/review.py:36, 452-460) and a news event (amemo/news.py:36, 90-93). The review page shows it with DivergenceView (web/src/features/review/ReviewItem.tsx, the item.reason === 'divergence' branch).
- The record strip lives in RecordSyncBanner. It returns nothing for a reader and nothing for a personal record, because it needs the crystal's remote (web/src/features/team/RecordSync.tsx:60; useRecordTeam at 19-28). A version strip put there as is would be invisible to readers and on own records.
- A record page can already stack a sync strip, merged bars, distinct marks, a superseded bar, a title proposal and a pending line (web/src/features/record/RecordPage.tsx:467-553).
- 'История' is a fold at the bottom of the record (RecordPage.tsx:596; web/src/features/record/Widgets.tsx:230-360). It has compare and restore. Restore writes a new revision with restore_revision (Widgets.tsx:247-256; amemo/records.py:603).
- The history is not only revisions. It also lists review, status, folder and link events (amemo/service/http-v1.openapi.yaml:6858). A graph of revisions alone would lose them.
- An old revision has a bare page: title, number and raw text, with no way back and no actions (RecordPage.tsx:686-694). The route already takes view and revision (web/src/routes/atom/$ref.tsx:7-9).
- DivergenceView merges by hand. Each text field starts as the OTHER person's text (web/src/features/team/Divergence.tsx:142-146). There is no comparison with the common revision. Non-text differences cannot be chosen (Divergence.tsx:205-213). Saving is two separate calls, edit then resolve (Divergence.tsx:156-164), so the second can fail after the first.
- DivergenceView shows its action buttons without checking the role (Divergence.tsx:151, 221-252). A reader may open review items but not resolve them (amemo/service/access.py:91, 108).
- The diff component is DiffFields plus fieldDiff (web/src/features/review/DiffFields.tsx:6-31, diff.ts:104-120). Tags, sources, qualifiers and references are shown as raw JSON (diff.ts:82). Unchanged text is never folded. Added and removed words have no words for a screen reader.
- A reader has no pencil (RecordPage.tsx:183 excludes readers) but may make a personal copy (RecordPage.tsx:214-215). The copy is a new record with 'derived from', recognised later only by its batch reason 'personal copy of atm:…' (amemo/api.py:1938-1945). Only live records can be copied (api.py:1915-1917).
- Row marks in lists and search come from one unpaged request per connected crystal, joined in the browser (web/src/features/team/state.ts:100; amemo/sync.py:1955-1987). With thousands of versions this would be too heavy.
- Search hits carry the crystal but nothing about versions (http-v1.openapi.yaml:6578-6602). The map lists atoms (amemo/api.py:960), so variant B would draw two nodes for one record unless the service folds them.
- On the map, crystals are told apart by shape, and colour means record family (web/src/features/map/CrystalLegend.tsx:5-27; colors.ts:3-11). The family colours must not be reused for branch lines.
- The first exchange already has a screen: the last step of ConnectDialog polls and shows the record count (web/src/features/team/ConnectDialog.tsx:66-69, 131-150). A crystal's row in Settings already has a block for 'what to do now' (RemoteRow.tsx:164-206). The switcher shows the exchange state (web/src/features/crystals/CrystalSelect.tsx:18-35).
- A whole batch can already be undone. records.revert returns the previous text as a new revision and skips records edited since (amemo/records.py:968-979; POST /changesets/{id}/revert at openapi:2204). An undo toast exists (web/src/features/write/UndoToast.tsx; web/DESIGN.md:249-250, 6 seconds).
- Agents: search returns a short list without the crystal (amemo/service/mcp.py:504-509); amemo_get returns the record view (mcp.py:569-591; api.py:665-671). A cloud call may see only some crystals (amemo/visibility.py:46), so a hint about another version must pass the same check.
- Shared components exist on feat/interface-pass and feat/interface-catalyst: ui/Select, Fold, Check, FilterPill (FilterRow, FilterChip), PillMenu. IconButton, Tip, RegionState and InfoTip are on main. RadioGroup for 'choose a value' exists only inside features (record/MergeDialog.tsx:213-240, team/PublishDialog.tsx:149-182). web/src/ui/controls.test.ts on those branches forbids new native controls.
- The usual phone breakpoint is 40rem. English files repeat the _few and _many plural forms (for example web/src/i18n/en.json:2228-2231), so every counted text needs one, few, many and other in both languages.

## Problems

### [must] Three surfaces only, each replacing something
Why: The owner wants few, uniform screens. Today strip, history, old-revision page, divergence dialog and personal copy are five separate things.

Proposal: 1) VersionBar: one strip on the record. It replaces RecordSyncBanner in the same place and keeps its texts for 'not accepted', 'not on the server' and 'no connection'.
2) Screen «Версии»: opened by /atom/<ref>?view=versions&at=<revision id>. It replaces the «История» fold, the bare ?revision=n page, DivergenceDialog and DivergenceView. The fold «История» becomes one row «Версии и история · 5» that opens the screen. This row is always there, also when no strip is shown.
3) Summary block: shown in the last step of ConnectDialog and in the crystal's row in Settings. No new dialog and no new list screen: «Показать список» opens Records with a filter.
The menu item «Сделать личную копию» becomes «Вести свою версию».
No new route, no new settings section, no change to the crystal switcher.

### [must] Crystal names cannot be declined in Russian
Why: The draft writes «В «Лаборатории» новее». The program knows only the name «Лаборатория» and would print broken Russian. The existing texts avoid this with a noun in front: «В кристалл «{{crystal}}» уйдёт…». A past-tense verb after a person's name also needs a gender.

Proposal: Always put the noun first: «В кристалле «{{crystal}}»…». Use names in the nominative and present tense: «Анна предлагает…», «правка: Анна, 21 декабря». If several people changed it, {{who}} is «другие участники» / «others».

### [must] VersionBar: layout, texts, order of importance
Why: The draft promises two buttons but its table has three actions. Strips may also pile up. A strip that never goes away would nag a person who chose their own branch.

Proposal: One strip at most. Order: not accepted; lost on the server; suggestion waits for my decision; apart; newer in the cloud; mine newer; no connection.

Desktop:
+--------------------------------------------------------------+
| Записи / Стекло                              [ed] [</>] [...] |
| (fork) В кристалле «Лаборатория» есть новее: Анна, 21 декабря.|
|                          [Обновить мою]  [Сравнить]       [x] |
| Толщина стекла                                                |
+--------------------------------------------------------------+
Phone (up to 40rem):
+------------------------------+
| (fork) В кристалле «Лабора-  |
| тория» есть новее: Анна, 21  |
| декабря.                 [x] |
| [Обновить мою]  [Сравнить]   |
+------------------------------+
The cross is «Оставить мою» / «Keep mine» (accessible name and tooltip). The answer is stored for this cloud revision, not for my revision, so my own edits do not bring the strip back.

Texts (RU | EN | buttons):
Newer: «В кристалле «{{crystal}}» есть новее: {{who}}, {{when}}.» | “{{crystal}}” has a newer version: {{who}}, {{when}}. | Обновить мою / Update mine; Сравнить / Compare; x
Mine newer: «Ваша версия новее, чем в кристалле «{{crystal}}».» | Your version is newer than the one in “{{crystal}}”. | Отправить… / Send…; x. Not shown to readers.
Apart, different places: «Вы и {{who}} изменили разные места.» | You and {{who}} changed different places. | Объединить… / Merge…; Сравнить; x
Apart, same place: «Вы и {{who}} изменили одно и то же: {{count}} место / места / мест.» | You and {{who}} changed the same {{count}} place / places. | Сравнить; x
After «Оставить мою», when the cloud changes again: «Вы ведёте свою версию. В кристалле «{{crystal}}» есть новые правки.» | You keep your own version. “{{crystal}}” has new changes. | Сравнить; muted, no frame
On the cloud version's page: «Это версия кристалла «{{crystal}}». У вас есть своя.» | This is the version in “{{crystal}}”. You have your own. | Открыть мою / Open mine; Сравнить
My suggestion: «Ваша версия отправлена и ждёт решения.» | Your version is sent and waits for a decision. | Открыть / Open
Someone's suggestion (members): «{{who}} предлагает свою версию.» | {{who}} suggests another version. | Сравнить
Retired there: «В кристалле «{{crystal}}» запись вывели из оборота. Ваша версия осталась.» | “{{crystal}}” retired this record. Your version stays. | Сравнить; x
After an action, a status line: «Ваша версия обновлена. Прежний текст остался в версиях.» | Your version is updated. The earlier text stays in the versions. with «Отменить» / Undo.
Equal versions: no strip. After a disconnect: no strip.

### [must] The strip's data must come with the record
Why: An own record has no remote, and a reader gets no strip today (RecordSync.tsx:60). The per-crystal list of marks is unpaged (state.ts:100).

Proposal: Add to RecordView: versions = { total, other: { ref, crystal {id,name}, state, who, at, places, kept, synced_at } | null, can: { update, merge, send, keep, start_own } }.
state is one of: same, newer, mine_newer, apart_clean, apart_same, retired, suggested_mine, suggested_other.
The service computes state and rights; the browser never guesses them. With several servers, 'other' is the most important one and total says how many versions there are.
Add the same small object to SearchHit and RecordSummary: other_version { ref, crystal, state }. RowSyncMark shows it with the existing icon-and-word look. Do not extend GET /crystals/{id}/sync/records.

### [must] Screen «Версии»: layout and graph
Why: This is the owner's picture: dots, coloured lines, merge points, a click shows the difference. It must also work on a phone and without colour.

Proposal: Desktop, list 22rem wide, difference on the right (the source panel is hidden here):
+----------------------------------------------------------------+
| [<] Версии · Толщина стекла                                     |
| — Моя   — Лаборатория   — Ветка «Для цеха», Пётр                |
+----------------------------+-----------------------------------+
| (O)      Моя 6   текущая    | Лаборатория 7 · Анна, 21 дек, 14:02|
|  |       вы, сегодня        | Сравнить с: [моей текущей  v]      |
|  |  (O)  Лаборатория 7      | зачёркнуто — у вас, подчёркнуто —  |
|  |   |   Анна, 21 дек       | в этой точке                       |
|  |   o   Лаборатория 6      | Текст  … [-6-] {+8+} мм …          |
|  |   |   Пётр, 20 дек       |        12 абзацев без изменений    |
|  o   |   Моя 5              | Теги   {+закалка+}                 |
|  |   |   только у вас       |                                   |
|  |--/    отсюда разошлись   |                                   |
|  o       общая 4            |                                   |
|  :       ещё 14 ревизий     | [Объединить с моей]  [Взять эту]   |
+----------------------------+-----------------------------------+
Phone: the list takes the whole screen. A tap opens the difference as a second step; its buttons stick to the bottom. The system Back button returns to the list, because the dot is in the address.

Rules:
- Newest at the top. My version is always the left line.
- Dot: small = revision, large with a ring = current of a version, diamond = merge. The words in the row say the same, so colour and shape are never the only sign.
- Always visible: current ones, the common revision, merges, sent ones. Longer runs fold into «ещё {{count}} ревизий» / {{count}} more revisions.
- At most 5 lines on a desktop and 3 on a phone; the rest are under «Ещё ветки: {{count}}» / More branches: {{count}}.
- Never print a bare «ревизия 5»: the fifth one may exist at home and on the server. Print «Моя 5», «Лаборатория 5».
- My version sent from my other computer is named «Моя, другое устройство» / Mine, another device.
- Each row draws its own small SVG part, so the list can be paged. Own code; nothing from GitLens or VS Code.

### [must] Events of the old history must survive
Why: The history also shows checks, status, folder and link changes (openapi:6858). Replacing it with a graph of revisions would lose them.

Proposal: Put a Check above the list: «Показать проверки, статусы и связи» / Show checks, statuses and links. Off by default, remembered on this device. When on, these events are plain text rows between the dots, without a dot. Source: the existing GET /records/{ref}/history with the existing eventText.

### [must] Two actions at a dot, not three
Why: «Продолжить отсюда» has no meaning of its own in variant B. There is one own row per personal crystal. Continuing from a dot means my current text becomes that text, which is «Взять эту».

Proposal: The service returns can[] per dot; the screen shows at most two buttons and hides what is not allowed.
- Dot in the cloud or a branch, I have my own version: «Взять эту» / Take this one; «Объединить с моей» / Merge with mine.
- Older dot of my own: «Взять эту». It replaces «Вернуть эту ревизию».
- I have no own version (also a reader): «Вести свою отсюда» / Start my own from here.
- My current dot, member or administrator: «Отправить…» / Send….
- Suggestion on the server, member or administrator: «Принять» / Accept; «Оставить веткой» / Keep as a branch. «Объединить» is offered inside the comparison.
- In the menu of a branch: «Переименовать» for its author, «Скрыть ветку» for its author and an administrator.
No confirmation for «Взять эту»: it adds a revision with two parents and my previous text stays a dot. The line then visibly joins. Undo with the existing toast.

### [must] Comparison must speak plain words
Why: DiffFields prints JSON for tags, references and sources (diff.ts:82). In variant B the same target can have different local ids, so a browser comparison would show false differences.

Proposal: The service compares and returns readable values; the browser only marks words with wordDiff.
GET /records/{ref}/versions/compare?from=<revision id>&to=<revision id> -> { from: {revision_id, ref, n, who, at}, to: {…}, same, changes: [{ field, slot, kind: text | set | value | refs | sources, from, to, added[], removed[] }] }.
Extend DiffFields once, for review and versions alike:
- set: chips with «добавлено» / «убрано»;
- text: fold unchanged paragraphs («{{count}} абзацев без изменений» / {{count}} paragraphs unchanged);
- hidden words «убрано:» and «добавлено:» before del and ins for a screen reader.
«Сравнить с» is ui/Select: «моей текущей» / my current one, «прошлой ревизией» / the revision before, «общей» / the shared one, then other current versions.
Equal: the existing text «В этих версиях одинаковый текст и свойства.»

### [must] Merging: choose only where both changed
Why: Today the person edits the other side's whole text by hand, and saving is two calls (Divergence.tsx:142-164). That is how conflicts become endless and how text gets lost.

Proposal: A step inside the same right pane, not a new dialog.
+--------------------------------------------------+
| Объединение                                       |
| Сведено само: 4. Осталось выбрать: 1 из 2.        |
| Текст, абзац 3                                    |
|  ( ) Моё             Толщина 6 мм.                |
|  (o) Лаборатория     Толщина 8 мм.                |
|  ( ) Оба по порядку                               |
|  ( ) Написать самому                              |
| > Что получится                                   |
| [Отмена]              [Сохранить как мою версию]  |
+--------------------------------------------------+
Texts: «Объединение» | Merge. «Сведено само: {{done}}. Осталось выбрать: {{open}} из {{all}}.» | Joined by itself: {{done}}. Left to choose: {{open}} of {{all}}. «Моё» | Mine. «Оба по порядку» | Both, one after the other (text only). «Написать самому» | Write my own. «Что получится» | The result (a Fold, open when nothing is left to choose). «Сохранить как мою версию» | Save as my version. Done: «Объединено. Оба прежних текста остались в версиях.» | Merged. Both earlier texts stay in the versions.
Nothing is preselected. Save is off until every place has a choice. The service calculates the places and the result.
POST /records/{ref}/versions/merge/preview { with } -> { base, heads, joined, places: [{ id, field, slot, part, base, mine, other, both_allowed }], result }.
POST /records/{ref}/versions/merge { with, heads, choices: [{ id, take: mine | other | both | text, text }], into: mine | cloud } — one transaction.
If a version moved meanwhile: 409 version_moved. The choices for unchanged places stay.

### [must] Summary for a whole crystal
Why: The person must learn at once that nothing was replaced, and must not be asked record by record. The draft's «Объединить, где можно» for everything breaks its own rule that the result is shown in advance.

Proposal: Shown after the first exchange in ConnectDialog, later in the crystal's row.
+----------------------------------------------------+
| Кристалл «Лаборатория» подключён. Записей: 812.     |
| 412 из них уже были у вас. Ваши не изменились.      |
|   Одинаковые                 380                    |
|   В кристалле новее           20   [Обновить]       |
|   Разные только теги           7   [Объединить]     |
|   Нужно посмотреть             5   [Показать]       |
|                                          [Потом]    |
+----------------------------------------------------+
Phone: the same rows; the button goes under its line at full width.
Texts: «{{count}} из них уже были у вас. Ваши не изменились.» | You already had {{count}} of them. Yours have not changed. «Одинаковые» | Same. «В кристалле новее» | Newer in the crystal. «У вас новее» | Newer here. «Разные только теги» | Only tags differ. «Нужно посмотреть» | Need a look. «Потом» | Later. Running: «Сравниваю с вашими записями: {{done}} из {{total}}.» | Comparing with your records: {{done}} of {{total}}. Done: «Обновлено: {{count}}. Прежний текст остался в версиях.» | Updated: {{count}}. The earlier text stays in the versions. + «Отменить» / Undo.
Zero lines are hidden. With no shared records or equal pairs, the summary stays hidden. If all shared records match and there are no pairs to link, one sentence suffices.
«Разные только теги» joins sets only, so a tag renamed in 5,000 records is one click. Texts changed on both sides are always opened one by one.
«Объединить» and «Обновить» act on the number shown: the request carries a stamp, and a record that moved meanwhile is skipped and counted: «Пропущено: {{count}}. Они изменились за это время.» | Skipped: {{count}}. They changed meanwhile.
In Settings the closed row shows «Отличаются: 32» | Different: 32 and «Открыть» | Open. The count excludes identical records entered separately. When only those pairs remain, the line reads «Записаны отдельно: 3» | Recorded separately: 3. The open row shows the individual counts.
GET /crystals/{id}/versions -> { running, done, total, shared, counts { same, newer, mine_newer, sets_only, look, kept, equal }, stamp, synced_at }.
POST /crystals/{id}/versions/apply { action: update | merge_sets, stamp } -> { changeset_id, done, skipped }.
Undo: the existing POST /changesets/{id}/revert.
List: GET /records?crystal=…&versions=newer|look|mine_newer; a new row «Версии» in RecordFilters (FilterPill).

### [must] Sending shows exactly what leaves
Why: Private text must not leave without a click. The draft offers «Вместе с историей», but today old revisions never leave (sync.py:1031-1036). That option would add a new leak.

Proposal: Reuse PublishDialog; it already handles links to personal records and records about people.
Title: «Отправить мою версию» | Send my version.
First part: what changes for others (DiffFields against the cloud text).
Choice: «Предложить вместо нынешней» | Suggest it instead of the current one; «Оставить рядом веткой» | Keep it beside as a branch, with the field «Имя ветки» | Branch name.
Then: «Уйдёт только этот текст. Прежние ревизии останутся у вас.» | Only this text is sent. Earlier revisions stay with you. «Увидят все участники «{{crystal}}». После отзыва текст останется» | All members of “{{crystal}}” will see it. The text stays visible after withdrawal.
Button: «Отправить» | Send. Done: «Отправлено. Ждёт решения участников.» | Sent. It waits for a member's decision.
Own steps that were not sent are marked «только у вас» | only yours. Other people do not see them, not even as a count.
POST /records/{ref}/versions/send { crystal, as: suggestion | branch, name, head }. The preview uses the existing publish/preview shape plus changes.

### [should] A reader starts an own version by simply editing
Why: A reader has no pencil today and sees no explanation (RecordPage.tsx:183; RecordSync.tsx:60). The owner says a reader can fork.

Proposal: Menu item for every role: «Вести свою версию» | Keep my own version. It replaces «Сделать личную копию» and calls POST /records/{ref}/versions/own { from }.
Show the pencil to a reader too, with a line above the editor: «Сохранится как ваша версия. Другие её не увидят.» | It is saved as your version. Others will not see it.
The same line can serve a member without a connection, where editing is blocked now.
Copies made earlier are linked as versions during migration by their batch reason (api.py:1938-1941).
In the app opened on the server itself there are no own versions: the item is absent, as the copy is today (access.py:214).

### [must] Search and map show one record honestly
Why: 'Always show mine' fails in search when only the cloud text matches: the row would show text without the found word. The map lists rows, so one record would become two nodes.

Proposal: Fold by origin in the service, not in the browser.
Search in all crystals: one row per origin. If mine matches, show mine. If only another version matches, show that version with its crystal label. Add the small mark (fork icon and one word: «новее», «разошлись» | newer, apart). No mark for equal or kept versions.
Search in one crystal: that crystal's version.
Map: one node per origin, mine first; links of both versions attach to it. No mark on the node, it is too small to read. MapCard gets a line «Есть версия в кристалле «{{crystal}}»» | There is a version in “{{crystal}}” with a link.
Counts: 'all crystals' counts origins; one crystal counts its own rows.

### [should] Similar records without shared history are not found
Why: The draft counts on the duplicate search, but it never looks across crystals or into a connected one (duplicates.py:214, 219). The same Obsidian folder moved twice would give silent doubles.

Proposal: Smallest safe step: at connect, compare kind, title and the full text exactly. Offer one more summary line: «Точно такие же, но записаны отдельно: 14» | Exactly the same but recorded separately: 14, with the button «Считать одной записью» | Treat as one record. It only links the two as versions, changes no text, and has an undo.
Similar but not equal texts stay for a later release. Say so in the draft instead of promising it.

### [must] Keyboard and screen reader
Why: A drawn graph is invisible to a screen reader and must not be the only way to the content.

Proposal: The list is a React Aria ListBox with one choice, as in PillMenu; the SVG is aria-hidden.
- One Tab stop. Up and Down move, Home and End jump, typing a name finds a version. The difference follows the choice after a short pause.
- Enter moves focus to the heading of the difference. Esc there returns to the dot; Esc in the list returns to the record.
- Row name, full sentence: «Лаборатория 7, текущая. Анна, 21 декабря, 14:02. Новее вашей.» | Lab 7, current. Anna, 21 December, 14:02. Newer than yours. Shared one: «Общая ревизия. Отсюда версии разошлись.» | Shared revision. The versions went apart here. Merge: «Объединены Моя 5 и Лаборатория 6.» | Merged from Mine 5 and Lab 6.
- A quiet status says «Отличий: {{count}}» | Differences: {{count}}.
- Merge places are RadioGroups with the place as their name. After a choice focus stays; a status says how many are left.
- After «Взять эту» focus goes to the new current dot. After the strip closes, focus goes to the title.
- Rows and buttons are at least 44 px high on touch. Lines have 3:1 contrast in both themes. No movement with prefers-reduced-motion.

### [must] Empty and error states
Why: The release is about a remote base. Server and computers are updated at different times and connections drop.

Proposal: Everything local works without a network; only sending and deciding need it.
- One revision: «Других версий нет. Запись ещё не меняли.» | No other versions. The record has not been changed yet.
- No connection: the existing text «Нет связи с сервером…»; the button is off and points to it.
- Exchange stopped: under the name «данные от {{date}}» | as of {{date}}. Disconnected: «кристалл отключён, данные от {{date}}» | crystal disconnected, as of {{date}}.
- Old server: «Сервер ещё не умеет ветки. Сравнивать и объединять можно у себя.» | The server does not support branches yet. You can still compare and merge here. New server, old client: the existing «Сервер новее этого amemo. Обмен остановлен.»
- Something changed meanwhile: «Пока вы смотрели, появилась новая правка. Посмотрите ещё раз.» | A new change came while you were looking. Look again. Nothing is written.
- Reader: «Вы читатель этого кристалла. Отправить версию может участник.» | You are a reader of this crystal. A member can send a version.
- Hidden branch: «Ветка скрыта.» | The branch is hidden. Text not stored: «Текст этой ревизии остался у автора.» | The author kept the text of this revision.
- Branch name taken: «Ветка с таким именем уже есть.» | There is already a branch with this name.
- Loading and service failure: RegionState with «Повторить».

### [must] Agents are told, but never act
Why: The draft wants a message for agents. A cloud agent with access to some crystals must not learn that another version exists elsewhere (visibility.py:46).

Proposal: No new tool. amemo_search items get other_version { ref, crystal, state } only for newer or apart. amemo_get gets versions [{ ref, crystal, state, at }] and one sentence: «Есть другая версия в кристалле «…»: она новее.» | Another version in “…” is newer. Both go through the visibility rules.
With the crystal parameter an agent gets that crystal's version.
Taking, merging, sending, accepting and keeping are for a person only, as resolving a divergence is now (amemo/service/http_v1.py:657-663). Drop 'agents may propose a merged text' from this release: it needs one more surface.

## Decisions
- **Keep the setting «Обновлять мои записи, которые я не менял»?** No. Add no new setting in this release. — It contradicts rule 2 and the owner's words 'offer the newer one, never replace'. «Обновить» in the summary does the same with one click and an undo. With two servers the setting would not know which version to take.
- **Offer «Отправить вместе с историей»?** No. Send only the visible text and the link to the shared or last sent revision. — Old revisions do not leave today. Each sending adds a dot, so a branch still gets its own history on the server. The option could leak private text that cannot be taken back.
- **Does publishing leave an own version at home?** No. Publishing keeps moving the record. An own version begins with «Вести свою версию», or because the server was filled from an import. — Otherwise every published record would exist twice and soon show a strip.
- **Is a divergence a state or a task?** Both, for different cases. My version against the cloud is a state and never enters the queue. A suggestion sent to the cloud stays in the review queue. — Someone must decide about a suggestion, and the queue and news already work this way (review.py:452, news.py:90). The queue opens the same comparison pane.
- **Is «Отклонить» needed for a suggestion?** No. Offer «Принять» and «Оставить веткой». A branch can be hidden from its menu. — One choice fewer and nobody's text is refused. It fits the owner's rule that conflicts end in branches or merges.
- **May «Объединить» work on many records at once?** Only when the sole differences are sets, such as tags. Everything else is opened one by one with the result shown. — Two edited texts can join cleanly and still say opposite things. The tag case of 5,000 records stays one click.
- **Should the strip appear when only my version is newer?** Yes for members, in the quiet look, closed with the cross until the cloud changes. Never for readers. — A person who develops an own branch must not be asked after every edit.
- **Allow several own branches of one record at home?** Not in this release. One own version per personal crystal; earlier texts stay as dots and can be taken again. — Variant B gives one row per crystal. A second own row in the same crystal would again be a duplicate in search and on the map.
- **How do my two computers share my own version?** Only by sending it as a branch. The other computer shows it as «Моя, другое устройство». Say this in the documentation. — Personal crystals do not sync. Hidden sending would break the rule that nothing leaves without a click.
- **Which words to use?** «Версия» for a line, «ревизия» for a dot, «ветка» for a named version on the server. Drop «расхождение» from the screens; say «разошлись». — The owner says «ветка» and «ревизия» himself. One word per thing keeps the texts short.
- **Mark versions on the map?** No mark on the node; one line in the map card. — Shape already means crystal and colour means family. A third sign would not be readable.
- **Lane colours?** Five new tokens --lane-1…5 in both themes; my line uses the accent colour. — The family colours already have a meaning. Tokens keep the colours out of the code.

## Work
- [small] 1. Merge feat/interface-pass and feat/interface-catalyst first. Correct the draft: publishing, duplicate search, crystal names in texts, the queue, and the dropped options. | files: docs/superpowers/specs/2026-12-23-amemo-record-versions-design.md | tests: Spec review only.
- [large] 2. Write the API contract before any screen: RecordView.versions, other_version in SearchHit and RecordSummary, GET versions, compare, merge preview and merge, take, keep, own, send, branch rename and hide, crystal summary and apply, the versions filter of /records. GET /records/{ref}/versions returns { shown, versions: [{ ref, name, kind: own | cloud | branch, crystal, who, other_device, head, state, base, synced_at, connection, answer, can[] }], nodes: [{ id, version, n, parents[], at, who, only_yours, has_text, can[] }], next }, nodes newest first. Rights are decided by the service. | files: amemo/service/http-v1.openapi.yaml, amemo/service/access.py, amemo/service/http_sync.py, web/src/api/queries/versions.ts (new), web/src/mocks | tests: web/tests/contract.test.ts. A rights table for reader, member and administrator. A stale head gives 409 and writes nothing. A cloud call never names a hidden crystal.
- [medium] 3. Teach DiffFields sets, values with labels, folded unchanged paragraphs and hidden words for a screen reader. Move the 'choose a value' radio rows of the merge and publish dialogs into one shared ui/Choice. | files: web/src/features/review/DiffFields.tsx, diff.ts, web/src/ui/Choice.tsx (new), web/src/features/record/MergeDialog.tsx, web/src/features/team/PublishDialog.tsx | tests: diff.test.ts: no JSON is ever shown, 10,000 words stay fast, both language slots. Review tests stay green.
- [medium] 4. VersionBar in place of RecordSyncBanner; «Вести свою версию» in the menu; the pencil for a reader; marks in the lists. | files: web/src/features/versions/VersionBar.tsx (new), web/src/features/record/RecordPage.tsx, web/src/features/team/RecordSync.tsx, marks.tsx, web/src/features/search/SearchResults.tsx, web/src/features/records/RecordList.tsx | tests: Each state gives one strip with the right buttons. A reader and an own record see it. The cross hides it, an own edit does not bring it back, a cloud change brings the quiet line. Old sync states still show.
- [large] 5. The screen «Версии»: list, lines, difference, actions, events. Remove the history fold and the bare revision page; ?revision=n opens the same dot here. | files: web/src/features/versions/VersionsView.tsx, lanes.ts, Graph.tsx, versions.css, i18n/ru.json and en.json (all new), web/src/routes/atom/$ref.tsx, web/src/features/record/Widgets.tsx, web/src/styles | tests: lanes.test.ts: one line, fork, merge, three branches, two servers, folded runs, a missing parent, 500 dots. Component tests with keyboard and accessible names. Playwright: a11y in both themes, phone width, Back button.
- [medium] 6. The merge step in the same pane. Remove DivergenceDialog and DivergenceView; the review queue and the server's own web app use the same pane for suggestions. | files: web/src/features/versions/MergeStep.tsx (new), web/src/features/review/ReviewItem.tsx, web/src/features/team/Divergence.tsx (removed), web/src/i18n | tests: Save is off until all places are chosen. A version that moves meanwhile keeps the other choices. A failed save changes nothing. The old divergence tests move here.
- [medium] 7. Summary in ConnectDialog and in the crystal's row, the «Версии» filter in Records, undo of a batch. | files: web/src/features/versions/CrystalSummary.tsx (new), web/src/features/team/ConnectDialog.tsx, RemoteRow.tsx, web/src/features/records/RecordFilters.tsx (interface branch) | tests: Counts with zero lines hidden, plurals in Russian. Apply with a stale stamp skips and says how many. Undo restores the texts and skips records edited since.
- [medium] 8. Sending from PublishDialog: the difference first, suggestion or branch, branch name. | files: web/src/features/team/PublishDialog.tsx, web/src/features/team/i18n | tests: The request contains only the shown text. Links to personal records and to people still block it. An old server turns sending off with a sentence. A reader has no button.
- [medium] 9. One record in search, on the map and for agents. | files: amemo/search.py, amemo/api.py (search, graph, record_for_agent), amemo/service/mcp.py, web/src/features/map/MapCard.tsx | tests: A match only in the cloud text shows the cloud row. One node per origin, with the links of both versions. An agent limited to some crystals gets no hint about others.
- [medium] 10. Look at everything on CI: screenshots of every state, both themes, both languages, desktop and phone. Then run the scenarios with two installs and a real server over HTTPS, and last on a VPS. | files: web/e2e, the ui-review scenes, web/DESIGN.md (strip and version graph) | tests: Scenarios: imported then connected; edited on both sides; a month apart; server rebuilt; reader's own version; three branches; tag renamed in 5,000 records; two computers. For each: the number of questions asked, and that no text is missing afterwards.