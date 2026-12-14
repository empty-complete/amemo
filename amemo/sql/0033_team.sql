-- Командный кристалл: участники, токены, приглашения, журнал доступа (спецификация
-- 2026-12-13-amemo-team-crystal-service-design, раздел «Люди, роли, токены»), и запись о подключённом кристалле
-- в своём amemo (remote). Режим команды включает amemo team init строкой meta 'team' (amemo/team.py): после неё
-- служба не читает файл токенов. id выдаёт только amemo/ids.py.

-- участник сервера — участник командного кристалла; исключённый остаётся строкой (его записи — с его именем)
CREATE TABLE member (
    person     uuid PRIMARY KEY REFERENCES person (uid) ON UPDATE CASCADE,
    role       text NOT NULL CHECK (role IN ('reader', 'member', 'admin')),
    joined_at  timestamptz NOT NULL DEFAULT now(),
    invited_by uuid REFERENCES person (uid) ON UPDATE CASCADE,
    removed_at timestamptz,
    removed_by uuid REFERENCES person (uid) ON UPDATE CASCADE,
    CHECK (removed_by IS NULL OR removed_at IS NOT NULL)
);
CREATE INDEX member_admin ON member (role) WHERE removed_at IS NULL;

-- токен — 256 случайных бит; хранится только sha256 (hash), сам токен показывается один раз
CREATE TABLE access_token (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    hash         text NOT NULL UNIQUE CHECK (hash ~ '^sha256:[0-9a-f]{64}$'),
    person       uuid NOT NULL REFERENCES member (person) ON UPDATE CASCADE,
    device       text NOT NULL CHECK (btrim(device) <> '' AND length(device) <= 200),
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    revoked_at   timestamptz,
    revoked_by   uuid REFERENCES person (uid) ON UPDATE CASCADE
);
CREATE INDEX access_token_person ON access_token (person) WHERE revoked_at IS NULL;

-- приглашение: код — 256 случайных бит, хранится sha256; одноразовое, со сроком. Обычное несёт роль нового
-- участника; приглашение устройства (member) — для уже принятого участника: его второе устройство, роль — его
CREATE TABLE invitation (
    id         uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    hash       text NOT NULL UNIQUE CHECK (hash ~ '^sha256:[0-9a-f]{64}$'),
    role       text CHECK (role IN ('reader', 'member', 'admin')),
    member     uuid REFERENCES member (person) ON UPDATE CASCADE,
    created_by uuid REFERENCES person (uid) ON UPDATE CASCADE,       -- NULL — CLI сервера (amemo team)
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    used_by    uuid REFERENCES person (uid) ON UPDATE CASCADE,
    CHECK ((role IS NULL) <> (member IS NULL)),
    CHECK ((used_at IS NULL) = (used_by IS NULL)),
    CHECK (expires_at > created_at)
);

-- журнал доступа: только добавление. actor и person — uid без внешнего ключа: строка журнала не меняется и тогда,
-- когда amemo identity adopt меняет uid
CREATE TABLE access_log (
    id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at      timestamptz NOT NULL DEFAULT now(),
    action  text NOT NULL CHECK (action IN ('team_init', 'invite', 'device_invite', 'device_invite_for_member',
                                             'invitation_delete', 'join', 'join_device', 'join_refused',
                                             'token_revoke', 'role_change', 'member_remove', 'sign_in_refused')),
    actor   uuid,
    person  uuid,
    address text,
    detail  jsonb
);
CREATE INDEX access_log_at ON access_log (at);
CREATE TRIGGER access_log_immutable BEFORE UPDATE OR DELETE ON access_log
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER access_log_no_truncate BEFORE TRUNCATE ON access_log
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();

-- в своём amemo: подключённый командный кристалл (amemo remote add). Токен — открытым текстом в локальной базе,
-- как ключи Катализа (спорное решение 5); в резервную копию строки не попадают (amemo/backup.py: NO_DATA)
CREATE TABLE remote (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    name         text NOT NULL UNIQUE CHECK (name ~ '^[a-z0-9][a-z0-9_.-]{0,62}$'),
    url          text NOT NULL,
    token        text NOT NULL,
    token_id     uuid,
    crystal      uuid,
    crystal_name text,
    role         text CHECK (role IN ('reader', 'member', 'admin')),
    member       uuid,
    added_at     timestamptz NOT NULL DEFAULT now(),
    checked_at   timestamptz,
    state        text
);
