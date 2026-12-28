-- What Catalyst was told to remember in a talk (a20, amemo/catalyst/memory_policy.py). The records and the notes he
-- had before him then only stood beside the words of the person: beside. A closed one hides the note as any source
-- does, but to forget the note closes no record and takes no other note with it.
ALTER TABLE catalyst_dependency ADD COLUMN beside boolean NOT NULL DEFAULT false;

-- Until now only a talk wrote notes of this purpose with their sources.
UPDATE catalyst_dependency d SET beside = true
FROM catalyst_memory_item i WHERE i.atom = d.result_id AND i.purpose = 'profile';
