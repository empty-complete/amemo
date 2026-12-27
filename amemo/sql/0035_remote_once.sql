-- amemo 0.1.0a18 let a person join one cloud crystal twice (a new device invitation after a restore of the server);
-- 0036 allows one row for a crystal. The last connection stays: its token is the one that works. The name of the file
-- puts it before 0036; on a base that has 0036 already there is nothing to remove.
DELETE FROM remote old USING remote new
 WHERE old.crystal = new.crystal AND (old.added_at, old.id) < (new.added_at, new.id);
