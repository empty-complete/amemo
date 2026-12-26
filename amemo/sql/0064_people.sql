-- «Люди»: визитки, решения человека о других и что есть у какого сервера (net-4; спецификация
-- 2026-12-24-amemo-people-directory-design, раздел «Данные»; общая страница 2026-12-24-amemo-people-network-shared,
-- раздел 8). Файл целиком, с таблицами для net-12 и net-13; после слияния не меняется. Только добавление: три таблицы
-- и одна пустая колонка, строк не переписывает. Схема одна дома и на сервере. Ссылки на таблицы других частей
-- (person_key, key_public) — значением, без внешних ключей.

CREATE SEQUENCE people_seq;

CREATE TABLE people_card (               -- новейшая визитка каждого id, известного здесь
    id         text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
    n          integer NOT NULL CHECK (n > 0),
    at         date,
    gone       boolean NOT NULL DEFAULT false,
    signed     text  CHECK (octet_length(signed) <= 4096),   -- NULL: порог, остались id и n
    sig        bytea CHECK (octet_length(sig) <= 16384),
    public     bytea CHECK (octet_length(public) <= 16384),  -- открытый ключ id
    proof      text  CHECK (octet_length(proof) <= 16384),   -- отзыв ключом компьютера: его computer и ключ
    name       text,                                         -- из signed: для списка и поиска
    about      text,
    name_key   text,                                         -- names.fold(name)
    was        text[],
    now_id     text,
    denies     boolean NOT NULL DEFAULT false,               -- поле not
    got_at     timestamptz NOT NULL DEFAULT now(),
    seq        bigint NOT NULL DEFAULT nextval('people_seq'),
    source     uuid,                                         -- дома: сервер, давший первым
    brought_by uuid,                                         -- сервер: чья полка; NULL — визитка участника
    until      date                                          -- порог: до какого дня
);
ALTER TABLE people_card ALTER COLUMN sig SET STORAGE EXTERNAL, ALTER COLUMN public SET STORAGE EXTERNAL;
CREATE INDEX people_card_seq   ON people_card (seq);
CREATE INDEX people_card_name  ON people_card (name_key);
CREATE INDEX people_card_was   ON people_card USING gin (was);
CREATE INDEX people_card_shelf ON people_card (brought_by, got_at) WHERE brought_by IS NOT NULL;

CREATE TABLE people_note (               -- что решил этот человек; с компьютера не уходит
    who        text PRIMARY KEY,         -- id, а пока id неизвестен — uid
    label      text CHECK (length(label) <= 200),             -- «Имя у меня»
    one        uuid,                     -- равное значение: один человек
    apart      text[],                   -- «Разделить», «Разные люди», «Нет»
    removed_at timestamptz,              -- «Убрать»; на сервере — id, закрытый администратором
    num        integer CHECK (num > 0),  -- «Анна (2)»
    num_key    text,
    first_at   timestamptz NOT NULL DEFAULT now(),
    draft      jsonb                     -- только своя строка, по своему uid
);
CREATE INDEX people_note_num ON people_note (num_key) WHERE num_key IS NOT NULL;
CREATE INDEX people_note_one ON people_note (one) WHERE one IS NOT NULL;

CREATE TABLE people_there (              -- дома: что есть у какого сервера
    remote  uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    id      text NOT NULL,
    n       integer,
    page    bigint,                      -- с какого места списка пришла страница с ней: для «Вернуть»
    result  text CHECK (length(result) <= 20),   -- последний ответ сервера, 'seen' или 'old'
    brought boolean NOT NULL DEFAULT false,
    want    boolean NOT NULL DEFAULT false,      -- своя визитка: «показать здесь»
    aside   text CHECK (octet_length(aside) <= 16384),   -- отложенная визитка, как пришла
    at      date NOT NULL DEFAULT current_date,          -- день, не время
    PRIMARY KEY (remote, id)
);

ALTER TABLE remote ADD COLUMN people_after bigint;   -- до какого seq прочитан список; NULL — с начала
