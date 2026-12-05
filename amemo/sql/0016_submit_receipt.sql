-- Capture idempotency (plan 2026-12-04-amemo-offline-capture): a client sends /submit with a client_key, and a
-- repeated key (a retry after a lost response, a replay of an on-disk draft after a crash or a restart) returns
-- the first response instead of writing a second copy. digest is sha256 of the request body as received; the same
-- key with another body or another agent is refused (409 client_key_reused). A rejected batch leaves no receipt.
CREATE TABLE submit_receipt (
    client_key  text PRIMARY KEY CHECK (client_key ~ '^[A-Za-z0-9:_.-]{8,200}$'),
    agent       text NOT NULL,
    digest      text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    response    jsonb NOT NULL CHECK (jsonb_typeof(response) = 'object'),
    created_at  timestamptz NOT NULL DEFAULT now()
);
