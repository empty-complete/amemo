-- Один атом в нескольких кристаллах, страница кристалла, соседи и «кратко» (спецификация
-- 2026-12-24-amemo-crystal-network-design, «Данные»; общая страница 2026-12-24-amemo-people-network-shared, раздел 8).
-- Файл целиком для всех частей «Кристаллов» (net-2, net-8, net-9, net-17): только таблицы, пустые колонки и частичные
-- индексы, существующие строки не переписываются. Схема одна дома и на сервере. Ссылки на таблицы других частей —
-- значением, без внешних ключей.

-- отметки записей, из которых сделана эта: sha256("amem.same/1\n" + 16 байт общего id), до 8; дома и на сервере.
-- Пишется вместе с новой строкой и потом не меняется
ALTER TABLE atom ADD COLUMN same text[];
ALTER TABLE atom ADD CONSTRAINT atom_same_form CHECK (same IS NULL OR (cardinality(same) BETWEEN 1 AND 8
    AND array_to_string(same, ',') ~ '^[0-9a-f]{64}(,[0-9a-f]{64}){0,7}$')) NOT VALID;
CREATE INDEX atom_same ON atom USING gin (same) WHERE same IS NOT NULL;

-- дома: строка облачного кристалла (crystal, wire) — та же запись, что строка другого (head_crystal, head_wire).
-- Порядок пишется, когда пришла вторая строка, и больше не меняется. folded_at — сложены сейчас (тексты равны по vk1
-- или нажал человек); NULL — видны обе. apart — «Разные записи»
CREATE TABLE atom_family (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    crystal      uuid NOT NULL,           -- без внешнего ключа: переживает удаление копии
    wire         uuid NOT NULL,
    atom         uuid REFERENCES atom (id) ON DELETE SET NULL,
    head_crystal uuid NOT NULL CHECK (head_crystal <> crystal),
    head_wire    uuid NOT NULL,
    head         uuid REFERENCES atom (id) ON DELETE SET NULL,
    found        text NOT NULL CHECK (found IN ('same', 'id', 'person', 'rebuilt')),
    folded_at    timestamptz,
    apart        timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (crystal, wire, head_crystal, head_wire));
CREATE UNIQUE INDEX atom_family_one ON atom_family (crystal, wire) WHERE folded_at IS NOT NULL AND apart IS NULL;
CREATE UNIQUE INDEX atom_family_slot ON atom_family (head_crystal, head_wire, crystal)
    WHERE folded_at IS NOT NULL AND apart IS NULL;
CREATE INDEX atom_family_atom ON atom_family (atom) WHERE atom IS NOT NULL;
CREATE INDEX atom_family_head ON atom_family (head) WHERE head IS NOT NULL;

-- дома: открытая запись кристалла «кратко»; в копию базы не идёт (чужой текст)
CREATE TABLE far_page (
    crystal   uuid NOT NULL,
    wire      uuid NOT NULL,
    revision  uuid,
    label     text,
    page      jsonb NOT NULL CHECK (jsonb_typeof(page) = 'object'),
    opened_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (crystal, wire));
CREATE INDEX far_page_recent ON far_page (crystal, opened_at DESC);

-- дома: страница кристалла с сервера {hash, name, about, topics, records, counted_at, owner, moved, neighbours,
-- fetched_at} и id ключа владельца
ALTER TABLE remote
    ADD COLUMN about jsonb CHECK (about IS NULL OR jsonb_typeof(about) = 'object'),
    ADD COLUMN owner_id text CHECK (owner_id ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$');

-- сервер: страница кристалла
CREATE TABLE crystal_about (
    crystal      uuid PRIMARY KEY,
    about        text CHECK (char_length(about) <= 500),
    topics       text[] CHECK (cardinality(topics) <= 20),
    counted      jsonb,                   -- {"records": 412, "topics": [{"tag": "ножи", "n": 38}], "at": "…"}
    owner        uuid,
    moved_signed text  CHECK (octet_length(moved_signed) <= 4096),
    moved_sig    bytea CHECK (octet_length(moved_sig) <= 16384),
    moved_n      integer,
    updated_at   timestamptz,
    updated_by   uuid);
ALTER TABLE crystal_about ALTER COLUMN moved_sig SET STORAGE EXTERNAL;

-- сервер: ссылки на страницу кристалла; код хранится только хэшем
CREATE TABLE about_link (
    id         uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    hash       text NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
    label      text CHECK (char_length(label) <= 80),
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    closed_at  timestamptz);

-- сервер: соседи — знакомство со страницей другого кристалла; связь с ним у каждого своя
CREATE TABLE neighbour (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    crystal      uuid NOT NULL,
    url          text NOT NULL CHECK (url ~ '^https://'),
    link         text NOT NULL CHECK (char_length(link) <= 400),
    name         text CHECK (char_length(name) <= 80),
    about        text CHECK (char_length(about) <= 500),
    topics       text[] CHECK (cardinality(topics) <= 20),
    records      integer,
    moved_signed text  CHECK (octet_length(moved_signed) <= 4096),
    moved_sig    bytea CHECK (octet_length(moved_sig) <= 16384),
    added_by     uuid NOT NULL,
    added_at     timestamptz NOT NULL DEFAULT now(),
    removed_at   timestamptz);
CREATE UNIQUE INDEX neighbour_crystal ON neighbour (crystal) WHERE removed_at IS NULL;
