-- Which revisions attach a file (a picture of a note has no row in source): asked for every file at each exchange
-- (sync._FETCHED), for every picture a member downloads (http_sync._file_of) and for the documents of a page
-- (sync_docs.build). Without an index each question reads all revisions.
CREATE INDEX atom_revision_attachments ON atom_revision USING gin ((payload->'attachments') jsonb_path_ops);
