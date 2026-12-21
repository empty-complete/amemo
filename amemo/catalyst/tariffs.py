"""Standard, text-only Responses on api.openai.com with tools disabled.

USD cents per million tokens, checked 2026-12-21 on the providers' public pages:
https://developers.openai.com/api/docs/pricing (gpt-5.4 $2.50/$15, gpt-5.4-mini $0.75/$4.50).
Our 16k token request cap is below the long-context threshold. We request the default tier explicitly and
reserve the 10% regional uplift even on the global endpoint. The reservation uses the larger rate for every
token (including reasoning output).

An old table is a warning in Settings, never a refusal: prices change rarely, the reservation already rounds up,
and the owner's own budget is the hard limit.
"""
from datetime import date, datetime, timezone

from .dispatch import Connection, Refused

VERSION = "openai-standard-2026-12-21"
CHECKED = date(2026, 12, 21)
REVIEW_BY = date(2027, 3, 21)
TOKENS = 16384
# model -> input, output, official model pricing
RATES = {
    "gpt-5.4-mini-2026-03-17": (75, 450, "https://developers.openai.com/api/docs/models/gpt-5.4-mini"),
    "gpt-5.4-2026-03-05": (250, 1500, "https://developers.openai.com/api/docs/models/gpt-5.4"),
}


def stale(today=None):
    return (today or datetime.now(timezone.utc).date()) > REVIEW_BY


def status():
    """What Settings shows next to the job limits."""
    return {"version": VERSION, "checked": CHECKED.isoformat(), "review_by": REVIEW_BY.isoformat(),
            "stale": stale()}


def candidates(conn):
    account = conn.execute("SELECT id FROM keeper_account WHERE provider='openai' AND active FOR SHARE").fetchone()
    if not account:
        raise Refused("api_account_required", 409)
    return tuple(Connection(str(account[0]), "codex-api", model, None,
                            (max(inputs, outputs) * TOKENS * 110 + 99_999_999) // 100_000_000,
                            TOKENS, 1)
                 for model, (inputs, outputs, _) in RATES.items())
