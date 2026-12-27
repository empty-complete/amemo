"""Keeper accounts per provider, like Orca's Settings → Claude → Accounts (spec 2026-12-10-amemo-ui-polish-design,
item 13).

Every provider has the system login: the client's own sign-in on this computer (for Claude, the Claude Code
subscription; for OpenAI, the Codex sign-in). The owner can add API-key accounts for the providers in KEY_PROVIDERS;
one of them, or the system login, is active per provider. For OpenAI the kind of the active account picks the client
at run time (openai_client): the sign-in runs codex, a key runs codex-api.

Claude Code runs on the subscription unless the owner chose an API-key account. A user-level ANTHROPIC_API_KEY (or
ANTHROPIC_AUTH_TOKEN) in the service environment makes `claude` bill that key instead of the subscription, so
claude_env() removes both from the environment of every Claude Code child (chat, background runs, probes, alias
resolution, the login terminal). The key of an explicitly added account reaches the child only through effective()
→ CLAUDE_KEY → claude_env().

Secrets: a key is stored in keeper_account (migration 0030), left out of backup dumps (backup.NO_DATA), never logged
and never returned; responses carry only hint, the masked end of the key.
"""
from __future__ import annotations

import uuid

from ..ids import uuid7

SYSTEM = "system"
KEY_PROVIDERS = ("claude", "openai")
CLAUDE_KEY = "AMEMO_KEEPER_ANTHROPIC_KEY"          # private: the key of the active Claude API-key account
OPENAI_ACCOUNT = "AMEMO_KEEPER_OPENAI_KEY"         # private: set while an OpenAI API-key account is active
CLAUDE_STRIP = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")
CACHE_TTL = "CLAUDE_CODE_PROMPT_CACHE_TTL"          # documented by Claude Code: 5m or 1h; older versions ignore it
PRIVATE = (CLAUDE_KEY, OPENAI_ACCOUNT)
LABEL_MAX = 80
KEY_MIN, KEY_MAX = 8, 400


class AccountError(ValueError):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code = status, code


def drop_private(env) -> dict:
    """The environment without amemo's private account variables (for any child that is not Claude Code)."""
    return {k: v for k, v in env.items() if k.upper() not in PRIVATE}


def claude_env(env) -> dict:
    """The environment of a Claude Code child: no ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN from the service
    environment, so Claude Code uses its own login (the subscription). Only the key of an API-key account the owner
    added and chose (CLAUDE_KEY, set by effective()) becomes ANTHROPIC_API_KEY.

    The prompt cache lives five minutes: every call of a run comes sooner and nobody returns to a run that is over,
    while the hour that a subscription takes by default writes at twice the input price instead of 1.25."""
    key = next((v for k, v in env.items() if k.upper() == CLAUDE_KEY), "")
    out = {k: v for k, v in env.items() if k.upper() not in (*CLAUDE_STRIP, *PRIVATE, CACHE_TTL)}
    out[CACHE_TTL] = "5m"
    if isinstance(key, str) and key.strip():
        out["ANTHROPIC_API_KEY"] = key.strip()
    return out


def _ready(conn) -> bool:
    return conn.execute("SELECT to_regclass('keeper_account') IS NOT NULL").fetchone()[0]


def effective(conn, env) -> dict:
    """The service environment with the owner's active API-key accounts applied: Claude → CLAUDE_KEY (read only by
    claude_env), OpenAI → OPENAI_API_KEY and OPENAI_ACCOUNT. Without an active account the system login stays."""
    out = drop_private(env)
    if not _ready(conn):
        return out
    for provider, secret in conn.execute("SELECT provider, secret FROM keeper_account WHERE active").fetchall():
        if provider == "claude":
            out[CLAUDE_KEY] = secret
        elif provider == "openai":
            out["OPENAI_API_KEY"] = secret
            out[OPENAI_ACCOUNT] = "1"
    return out


def openai_client(env) -> str:
    """Клиент OpenAI для окружения effective(): codex-api с ключом активной учётной записи, иначе codex со своим
    входом."""
    return "codex-api" if env.get(OPENAI_ACCOUNT) else "codex"


def hint(secret: str) -> str:
    """The masked key: its last four characters only."""
    return "…" + secret[-4:]


def listing(conn) -> dict[str, list[dict]]:
    """Accounts of every provider, the system login first: {provider: [KeeperAccount]}. No secret is returned."""
    rows = conn.execute("SELECT id, provider, label, hint, active FROM keeper_account "
                        "ORDER BY created_at, id").fetchall() if _ready(conn) else []
    out: dict[str, list[dict]] = {}
    for provider in KEY_PROVIDERS:
        mine = [r for r in rows if r[1] == provider]
        out[provider] = [{"id": SYSTEM, "kind": "system", "label": None, "hint": None,
                          "active": not any(r[4] for r in mine)}]
        out[provider] += [{"id": str(r[0]), "kind": "api_key", "label": r[2], "hint": r[3], "active": r[4]}
                          for r in mine]
    return out


def keyed(conn) -> frozenset:
    """The providers that run on an API key the owner chose: their own sign-in and its limit are not used."""
    return frozenset(p for p, rows in listing(conn).items() if any(r["active"] and r["id"] != SYSTEM for r in rows))


def _provider(provider) -> str:
    if provider not in KEY_PROVIDERS:
        raise AccountError(404, "not_found", "this provider has no API-key accounts")
    return provider


def _text_ok(value: str) -> bool:
    return "\x00" not in value and not any(0xD800 <= ord(c) <= 0xDFFF for c in value)


def add(conn, provider, label, secret, *, activate: bool = True) -> str:
    """Add an API-key account; by default it becomes the provider's active account. Returns its id."""
    provider = _provider(provider)
    if not isinstance(label, str) or not label.strip() or not _text_ok(label):
        raise AccountError(400, "bad_request", "label: a name is required")
    if len(label.strip()) > LABEL_MAX:
        raise AccountError(400, "too_long", f"label: at most {LABEL_MAX} characters")
    if (not isinstance(secret, str) or not KEY_MIN <= len(secret.strip()) <= KEY_MAX
            or any(c.isspace() for c in secret.strip()) or not secret.strip().isprintable()):
        raise AccountError(400, "invalid_key", "key: the API key as the provider issued it")
    secret = secret.strip()
    account = uuid7()
    with conn.transaction():
        if activate:
            conn.execute("UPDATE keeper_account SET active = false WHERE provider = %s AND active", (provider,))
        conn.execute("INSERT INTO keeper_account (id, provider, label, secret, hint, active) "
                     "VALUES (%s, %s, %s, %s, %s, %s)", (account, provider, label.strip(), secret, hint(secret),
                                                         activate))
    return str(account)


def _id(account) -> uuid.UUID:
    try:
        return uuid.UUID(str(account))
    except ValueError:
        raise AccountError(404, "not_found", "no such account") from None


def activate(conn, provider, account) -> None:
    """Make account (an id, or SYSTEM for the system login) the provider's active account."""
    provider = _provider(provider)
    with conn.transaction():
        if account == SYSTEM:
            conn.execute("UPDATE keeper_account SET active = false WHERE provider = %s AND active", (provider,))
            return
        account = _id(account)
        if not conn.execute("SELECT 1 FROM keeper_account WHERE id = %s AND provider = %s",
                            (account, provider)).fetchone():
            raise AccountError(404, "not_found", "no such account")
        conn.execute("UPDATE keeper_account SET active = false WHERE provider = %s AND active", (provider,))
        conn.execute("UPDATE keeper_account SET active = true WHERE id = %s", (account,))


def remove(conn, provider, account) -> None:
    """Delete an API-key account and its key; when it was active, the system login becomes active."""
    provider = _provider(provider)
    if account == SYSTEM:
        raise AccountError(409, "system_account", "the system login cannot be removed")
    if not conn.execute("DELETE FROM keeper_account WHERE id = %s AND provider = %s RETURNING 1",
                        (_id(account), provider)).fetchone():
        raise AccountError(404, "not_found", "no such account")


def for_attempt(conn, *, provider, account):
    """Credentials for a registered, text-only adapter, independent of the global active account.

    API transports get just their own key. System sign-ins require a separately isolated
    client adapter and are never emulated by forwarding the service environment.
    """
    provider = _provider(provider)
    if account == SYSTEM:
        return {}
    row = conn.execute("SELECT secret FROM keeper_account WHERE provider=%s AND id=%s",
                       (provider, _id(account))).fetchone()
    if not row:
        raise AccountError(404, "not_found", "no such account")
    return {"ANTHROPIC_API_KEY" if provider == "claude" else "OPENAI_API_KEY": row[0]}
