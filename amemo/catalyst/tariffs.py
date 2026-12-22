"""The connections a team job can use, and the price table for the API ones.

Three kinds, any one is enough:
* the owner's own Claude Code or Codex, signed in on this computer and chosen for the keeper (Settings → Catalyst):
  run headless through their documented command lines (adapters.signin_response), the way the keeper runs them. A
  subscription has no per-token price, so these cost 0 and count runs (resources: the "runs" limit);
* an active Claude API key account: standard Messages on api.anthropic.com, text only;
* an active OpenAI API key account: standard, text-only Responses on api.openai.com with tools disabled.

USD cents per million tokens, checked 2026-12-21 on the providers' public pages:
https://developers.openai.com/api/docs/pricing (gpt-5.4 $2.50/$15, gpt-5.4-mini $0.75/$4.50);
https://platform.claude.com/docs/en/about-claude/pricing (Claude Opus 5.5 $4/$20, Claude Sonnet 5.5 $2/$10).
Our 16k token request cap is below the long-context threshold. We request the default tier explicitly and
reserve the 10% regional uplift even on the global endpoint. The reservation uses the larger rate for every
token (including reasoning output).

An old table is a warning in Settings, never a refusal: prices change rarely, the reservation already rounds up,
and the owner's own budget is the hard limit.
"""
from datetime import date, datetime, timezone

from .dispatch import Connection, Refused

VERSION = "standard-2026-12-21"
CHECKED = date(2026, 12, 21)
REVIEW_BY = date(2027, 3, 21)
TOKENS = 16384
# model -> input, output, official model pricing
OPENAI = {
    "gpt-5.4-mini-2026-03-17": (75, 450, "https://developers.openai.com/api/docs/models/gpt-5.4-mini"),
    "gpt-5.4-2026-03-05": (250, 1500, "https://developers.openai.com/api/docs/models/gpt-5.4"),
}
CLAUDE = {
    "claude-sonnet-5-5": (200, 1000, "https://platform.claude.com/docs/en/about-claude/pricing"),
    "claude-opus-5-5": (400, 2000, "https://platform.claude.com/docs/en/about-claude/pricing"),
}
RATES = {**OPENAI, **CLAUDE}
# provider account -> client, table, effort. Claude models always think; "low" keeps the answer inside the cap.
API = (("claude", "claude-api", CLAUDE, "low"), ("openai", "codex-api", OPENAI, None))
SIGNIN = ("claude-code", "codex")
SIGNIN_ID = "signin"


def stale(today=None):
    return (today or datetime.now(timezone.utc).date()) > REVIEW_BY


def status():
    """What Settings shows next to the job limits."""
    return {"version": VERSION, "checked": CHECKED.isoformat(), "review_by": REVIEW_BY.isoformat(),
            "stale": stale()}


def reservation(inputs, outputs):
    return (max(inputs, outputs) * TOKENS * 110 + 99_999_999) // 100_000_000


def signins(conn, env=None):
    """The keeper's Claude Code or Codex when it is installed, signed in through its own login and set to an exact
    model. Nothing here reads another program's files: availability is the executable on PATH (executors).

    A provider with an active API-key account in the keeper is not offered as a sign-in: its client then runs on
    the key (the keeper chat reads the same accounts.effective environment), and a turn without the key would have
    no login of its own."""
    import os

    from ..agents import accounts
    from ..maintenance import runner
    env = accounts.effective(conn, os.environ if env is None else env)
    keyed = {"claude-code": bool(env.get(accounts.CLAUDE_KEY)), "codex": bool(env.get(accounts.OPENAI_ACCOUNT))}
    seen, out = set(), []
    for role in runner.configured(conn, env).values():
        key = (role.client, role.model, role.effort)
        # A sign-in the owner chose stays one of the job's connections while its program is missing: its turn is
        # refused (provider_refused) and the job asks before a paid key takes over.
        chosen = role.problem == "executor_missing" and role.source in ("settings", "env")
        if role.client in SIGNIN and not keyed[role.client] and (role.problem is None or chosen) and key not in seen:
            seen.add(key)
            out.append(Connection(SIGNIN_ID, role.client, role.model, role.effort, 0, 0, 1))
    return out


def candidates(conn):
    out = []
    for provider, client, table, effort in API:
        account = conn.execute("SELECT id FROM keeper_account WHERE provider=%s AND active FOR SHARE",
                               (provider,)).fetchone()
        if account:
            out += [Connection(str(account[0]), client, model, effort, reservation(i, o), TOKENS, 1)
                    for model, (i, o, _) in table.items()]
    out += signins(conn)
    if not out:
        raise Refused("connection_required", 409)
    return tuple(out)
