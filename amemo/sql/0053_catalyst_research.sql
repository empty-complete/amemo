-- Owner decisions never leave this vault. A proposal is not an execution.
CREATE TABLE catalyst_research_offer (
    id uuid PRIMARY KEY CHECK (substring(id::text,15,1)='7'),
    owner text NOT NULL, login text NOT NULL, fingerprint text NOT NULL, spec jsonb NOT NULL,
    status text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered','skipped','starting','started')),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
    client_key text, receipt jsonb, UNIQUE(owner,login,fingerprint)
);
CREATE TABLE catalyst_browser_policy (
    owner text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false,
    denied text[] NOT NULL DEFAULT '{}', allowed text[] NOT NULL DEFAULT '{}', generation bigint NOT NULL DEFAULT 0
);
CREATE TABLE catalyst_research_grant (
    owner text NOT NULL, fingerprint text NOT NULL, expires_at timestamptz NOT NULL,
    PRIMARY KEY (owner, fingerprint)
);
CREATE TABLE document_preference (
    object_id uuid PRIMARY KEY REFERENCES object(id), version integer NOT NULL,
    remote_url text, archived boolean NOT NULL DEFAULT false,
    FOREIGN KEY(object_id,version) REFERENCES object_version(object_id,n)
);
CREATE TABLE document_attachment (
    id uuid PRIMARY KEY CHECK (substring(id::text,15,1)='7'),
    owner text NOT NULL, target uuid NOT NULL REFERENCES object(id), digest text NOT NULL,
    expected_version integer, receipt_version integer, receipt_action text CHECK(receipt_action IN ('unchanged','append')),
    bytes bytea NOT NULL CHECK(octet_length(bytes)<=16777216),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
