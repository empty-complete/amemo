-- Доступ из облачных чатов (план 2026-12-15-amemo-cloud-access): настройка, клиенты OAuth, ожидающие запросы,
-- выданный доступ и токены. Только локально: не уходит на сервер команды и не участвует в синхронизации
-- (amemo/sync_schema.py, local). Секреты — только sha256 (hex); сами токены и коды показываются клиенту один раз.

-- Одна строка: включён ли доступ, публичный адрес (https://host без пути) и метка этой службы для проверки адреса.
CREATE TABLE cloud_access (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    enabled boolean NOT NULL DEFAULT false,
    public_url text CHECK (public_url ~ '^https://[a-z0-9.-]+$'),
    instance text NOT NULL CHECK (instance ~ '^[A-Za-z0-9_-]{16,64}$'),
    checked_at timestamptz,
    check_ok boolean,
    window_until timestamptz,          -- окно «Подключить чат»: входы принимаются только пока оно открыто
    changed_at timestamptz NOT NULL DEFAULT now()
);

-- Клиент OAuth: зарегистрированный (dcr, id выдан службой) или по документу метаданных (cimd, id — его https-адрес).
CREATE TABLE oauth_client (
    id text PRIMARY KEY CHECK (char_length(id) BETWEEN 8 AND 512),
    kind text NOT NULL CHECK (kind IN ('dcr', 'cimd')),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 5),
    created_at timestamptz NOT NULL DEFAULT now(),
    fetched_at timestamptz
);

-- Выданный доступ: что человек подтвердил. Отзыв (человеком или при повторе кода и обновления) гасит все его токены.
CREATE TABLE oauth_grant (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    client text NOT NULL REFERENCES oauth_client (id) ON DELETE CASCADE,
    client_name text NOT NULL,
    client_host text NOT NULL,
    agent text NOT NULL CHECK (agent ~ '^model:cloud-[a-z0-9_.-]+$'),
    scope text NOT NULL CHECK (scope IN ('amemo.read', 'amemo.read amemo.write')),
    crystals uuid[] NOT NULL CHECK (cardinality(crystals) >= 1),   -- кристаллы, которые видит чат (amemo/cloud_scope.py)
    resource text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    revoked_at timestamptz,
    revoked_why text CHECK (revoked_why IN ('person', 'code_reuse', 'refresh_reuse', 'client', 'restored'))
);

-- Запрос входа ждёт решения человека в приложении. handle — секрет страницы ожидания (sha256), confirm — короткий
-- код сверки: его видно только на странице входа, человек вводит его в приложении. После одобрения — один код (code_hash), не дольше CODE_TTL.
CREATE TABLE oauth_request (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    handle_hash text NOT NULL UNIQUE,
    confirm text NOT NULL CHECK (confirm ~ '^[A-Z0-9]{3}-[A-Z0-9]{3}$'),
    confirm_tries integer NOT NULL DEFAULT 0 CHECK (confirm_tries >= 0),
    client text NOT NULL REFERENCES oauth_client (id) ON DELETE CASCADE,
    redirect_uri text NOT NULL,
    state text,
    code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
    scope text NOT NULL,
    resource text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    decision text CHECK (decision IN ('approved', 'denied')),
    approved_at timestamptz,           -- человек нажал «Пустить» в приложении; код ещё не введён на странице входа
    approved_scope text CHECK (approved_scope IN ('amemo.read', 'amemo.read amemo.write')),
    approved_crystals uuid[],
    decided_at timestamptz,
    grant_id uuid REFERENCES oauth_grant (id) ON DELETE CASCADE,
    code_hash text UNIQUE,
    code_expires_at timestamptz,
    code_used_at timestamptz
);
CREATE INDEX oauth_request_waiting ON oauth_request (expires_at) WHERE decision IS NULL;

-- Токены доступа и обновления; used_at у обновления — уже заменён новым (повтор — отзыв доступа).
CREATE TABLE oauth_token (
    hash text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
    grant_id uuid NOT NULL REFERENCES oauth_grant (id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('access', 'refresh')),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    parent text                         -- sha256 обновления, которым выдан токен (повтор в окне REFRESH_GRACE)
);
CREATE INDEX oauth_token_grant ON oauth_token (grant_id);
CREATE INDEX oauth_token_parent ON oauth_token (parent) WHERE parent IS NOT NULL;
