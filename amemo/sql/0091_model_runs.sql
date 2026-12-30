-- What the work of Catalyst costs and what it has to say (a20, «Расходы»): every start of a model, the readings of
-- the provider's limit and the notices. This computer only (amemo/sync_schema.py, local). No text, no title, no
-- question and no record id in any of the three; an account is only a hash. catalyst_usage (0048) stays the ledger of
-- reservations.

-- One row per start of a model, whoever asked for it. NULL tokens: the program did not say, never a zero. input holds
-- no cached part, reasoning is a part of output. weight is the list price of the tokens in millionths of a dollar and
-- only compares runs with each other; cost_micros is money and stands only for the person's own key. ref names the run
-- of a pass or the job without a foreign key: the row outlives them.
CREATE TABLE model_run (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    started_at timestamptz NOT NULL,
    finished_at timestamptz NOT NULL,
    purpose text NOT NULL CHECK (purpose ~ '^[a-z_]{1,32}$'),
    asked boolean NOT NULL,
    provider text NOT NULL CHECK (provider ~ '^[a-z]{1,32}$'),
    client text NOT NULL CHECK (client ~ '^[a-z-]{1,32}$'),
    model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 160),
    observed boolean NOT NULL DEFAULT false,       -- the model was named by the run itself, not only asked for
    effort text CHECK (char_length(effort) <= 32),
    account text CHECK (account ~ '^[0-9a-f]{64}$'),
    own_key boolean NOT NULL DEFAULT false,
    input bigint CHECK (input >= 0),
    cache_write bigint CHECK (cache_write >= 0),
    cache_read bigint CHECK (cache_read >= 0),
    output bigint CHECK (output >= 0),
    reasoning bigint CHECK (reasoning >= 0),
    weight bigint CHECK (weight >= 0),
    cost_micros bigint CHECK (cost_micros >= 0),
    state text NOT NULL CHECK (state IN ('done', 'failed', 'skipped')),
    reason text CHECK (reason ~ '^[a-z0-9_:-]{1,64}$'),
    items integer CHECK (items >= 0),
    ref_kind text CHECK (ref_kind ~ '^[a-z]{1,32}$'),
    ref uuid,
    CHECK (finished_at >= started_at),
    CHECK (own_key OR cost_micros IS NULL),
    CHECK (ref IS NULL OR ref_kind IS NOT NULL)
);
CREATE INDEX model_run_started ON model_run (started_at);

-- A window of the limit as the provider itself named it. While percent and reset stay the same there are two rows,
-- the first reading and the last one. account NULL: the program does not name the account it is signed in to.
CREATE TABLE limit_reading (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    provider text NOT NULL CHECK (provider ~ '^[a-z]{1,32}$'),
    account text CHECK (account ~ '^[0-9a-f]{64}$'),
    kind text NOT NULL CHECK (kind IN ('session', 'week', 'model', 'other')),
    scope text CHECK (char_length(scope) BETWEEN 1 AND 160),       -- the model of a window that is only for one
    minutes integer CHECK (minutes > 0),
    percent smallint NOT NULL CHECK (percent BETWEEN 0 AND 100),
    resets_at timestamptz,
    read_at timestamptz NOT NULL
);
CREATE INDEX limit_reading_window ON limit_reading (provider, kind, read_at);

-- What Catalyst has to say and the answer of the person, for the next part of a20. data holds only numbers; one open
-- row per key. It stays in the backup: a restore must not ask again what was already refused.
CREATE TABLE catalyst_notice (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    kind text NOT NULL CHECK (kind ~ '^[a-z_]{1,32}$'),
    key text NOT NULL CHECK (key ~ '^[a-z0-9_:.-]{1,120}$'),
    data jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(data) = 'object'
        AND NOT jsonb_path_exists(data, '$.* ? (@.type() != "number")')),
    created_at timestamptz NOT NULL DEFAULT now(),
    seen_at timestamptz,
    answered_at timestamptz,
    answer text CHECK (answer IN ('yes', 'no', 'later')),
    quiet_until timestamptz,
    setting text CHECK (setting ~ '^[a-z_.]{1,64}$'),
    old_value jsonb,
    new_value jsonb,
    CHECK ((answered_at IS NULL) = (answer IS NULL))
);
CREATE UNIQUE INDEX catalyst_notice_open ON catalyst_notice (key) WHERE answered_at IS NULL;
