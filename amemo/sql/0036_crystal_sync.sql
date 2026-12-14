-- Синхронизация командного кристалла (спецификация 2026-12-14-amemo-crystal-sync-design, план
-- 2026-12-14-amemo-crystal-sync). id выдаёт только amemo/ids.py; mark журнала — отпечаток строки, а не id.

-- 1. Ключ записи уникален внутри кристалла (спорное решение 2): у командной и личной записи может быть один ключ.
--    Поиск по ключу предпочитает кристалл ссылающейся записи, затем основной (records.resolve).
ALTER TABLE atom DROP CONSTRAINT atom_key_key;
CREATE UNIQUE INDEX atom_crystal_key ON atom (crystal, key) WHERE key IS NOT NULL;

-- 2. Одно содержимое файла может принадлежать двум объектам: личному и объекту сервера команды (id сервера).
--    Свои загрузки по-прежнему находят существующий объект по digest под OBJECTS_LOCK (amemo/objects.py); второй
--    объект с тем же digest создают только применение порции и push на сервере. Текст файла (object_text) хранится
--    по содержимому и общий для всех объектов с этим digest: внешнего ключа нет, строки удаляет только
--    objects.text (перечитывание) и sync.purge (digest, которого не осталось ни у одной версии).
ALTER TABLE object_text DROP CONSTRAINT object_text_digest_fkey;
ALTER TABLE object_version DROP CONSTRAINT object_version_digest_key;
CREATE INDEX object_version_digest ON object_version (digest) WHERE digest IS NOT NULL;

-- 3. Пункт очереди «расхождение»: правка сделана от ревизии, которая на сервере команды уже не текущая.
ALTER TABLE review_item DROP CONSTRAINT review_item_reason_check;
ALTER TABLE review_item ADD CONSTRAINT review_item_reason_check CHECK (reason IN ('semantic', 'warning', 'high_risk',
    'semantic_doubt', 'edit', 'source_changed', 'audit', 'calibration', 'imported', 'divergence'));
