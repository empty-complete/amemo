-- Смена владельца облачного кристалла, подписанная прежним владельцем (a20; спецификация
-- 2026-12-24-amemo-crystal-network-design, «Кристалл переехал»): по этим шагам amemo участника доходит от
-- запомненного владельца до нынешнего (amemo/owner_chain.py). Только сервер. Подпись проверена при записи, открытый
-- ключ подписавшего — в key_public; строка больше не меняется.
CREATE TABLE crystal_owner_step (
    crystal uuid NOT NULL,                   -- без внешнего ключа, как crystal_about
    n       integer NOT NULL CHECK (n >= 1),
    from_id text NOT NULL CHECK (from_id ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
    to_id   text NOT NULL CHECK (to_id ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
    signed  text NOT NULL CHECK (octet_length(signed) <= 4096),    -- утверждение owner
    sig     bytea NOT NULL CHECK (octet_length(sig) <= 16384),
    PRIMARY KEY (crystal, n),
    CHECK (from_id <> to_id));
ALTER TABLE crystal_owner_step ALTER COLUMN sig SET STORAGE EXTERNAL;

-- прежние владельцы — из журнала: их ищет каждая страница кристалла и каждый GET /sync/state
CREATE INDEX access_log_owner ON access_log (id) WHERE action = 'owner_change';
