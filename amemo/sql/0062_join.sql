-- Вход без тупиков и всё, что «Доступ» пишет дальше (спецификация 2026-12-24-amemo-crystal-access-design, «Данные»;
-- общая страница 2026-12-24-amemo-people-network-shared, раздел 8). Файл целиком для всех частей «Доступа»: только
-- добавление, существующие строки не трогаются. Ссылки между таблицами разных частей — значением, без внешних ключей.

-- приглашение: author — uid, который входит под собой (автор записей, исключённый, человек сервера); by_token — токен,
-- которым создано; ask — заявка, из которой сделано
ALTER TABLE invitation
    ADD COLUMN author   uuid REFERENCES person (uid) ON UPDATE CASCADE,
    ADD COLUMN by_token uuid,
    ADD COLUMN ask      uuid;
ALTER TABLE invitation ADD CONSTRAINT invitation_author_ordinary
    CHECK (author IS NULL OR member IS NULL) NOT VALID;

-- токен: key — id ключа компьютера (пишет keys); agent — токен агента; invitation — по какому приглашению вошёл;
-- closed — отозван другим токеном или администратором: вход по ключу его не возвращает
ALTER TABLE access_token
    ADD COLUMN key        text,
    ADD COLUMN agent      boolean NOT NULL DEFAULT false,
    ADD COLUMN invitation uuid,
    ADD COLUMN closed     boolean NOT NULL DEFAULT false;
CREATE INDEX access_token_key ON access_token (key, created_at DESC) WHERE key IS NOT NULL;

-- сервер: заявка на доступ (по ссылке на кристалл, отказанный вход или заявка известного id)
CREATE TABLE access_ask (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    code_hash   text NOT NULL UNIQUE CHECK (code_hash ~ '^sha256:[0-9a-f]{64}$'),
    link        uuid,            -- ссылка на кристалл, значением; NULL — отказанный вход или заявка известного id
    name        text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
    note        text CHECK (length(note) <= 300),
    uid         uuid,            -- из подписи или из отказанного входа
    person_id   text,            -- id человека из подписи
    proof       text,            -- оболочки как пришли; после ответа NULL
    address     text,            -- IPv4 или сеть /48; NULL — адрес частный
    state       text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'yes', 'no', 'closed')),
    role        text CHECK (role IN ('reader', 'member', 'admin')),
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    answered_at timestamptz,
    answered_by uuid,
    invitation  uuid             -- приглашение с этим хэшем; значением
);
CREATE INDEX access_ask_waiting ON access_ask (link, created_at) WHERE state = 'waiting';
CREATE INDEX access_ask_address ON access_ask (address, created_at) WHERE address IS NOT NULL;

-- свой компьютер: свои заявки (код — открыто, как remote.token; в копию не идёт)
CREATE TABLE asked (
    id         uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    url        text NOT NULL,
    crystal    uuid,
    name       text,             -- имя кристалла, как назвал сервер
    link       text,             -- ссылка на кристалл; NULL — заявка из отказанного входа
    code       text NOT NULL,    -- код, сделанный здесь, или код приглашения
    state      text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'yes', 'no', 'closed')),
    role       text,
    via        uuid,             -- кристалл, чей это сосед
    created_at timestamptz NOT NULL DEFAULT now(),
    checked_at timestamptz,
    next_at    timestamptz NOT NULL DEFAULT now()
);

-- действия журнала перечисляет amemo.team.ACTIONS: поздняя миграция не выбросит действий ранней
ALTER TABLE access_log DROP CONSTRAINT access_log_action_check;
ALTER TABLE access_log ADD CONSTRAINT access_log_action_check
    CHECK (action ~ '^[a-z][a-z0-9_]{1,39}$') NOT VALID;
