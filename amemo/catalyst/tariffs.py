"""Standard, text-only Responses on api.openai.com with tools disabled.

USD cents per million tokens, checked 2026-12-21. Our 16k token request cap is
below the long-context threshold. We request the default tier explicitly and
reserve the 10% regional uplift even on the global endpoint. The reservation
uses the larger rate for every token (including reasoning output).
"""
from datetime import date, datetime, timezone

from .dispatch import Connection, Refused

VERSION = "openai-standard-2026-12-21"
VALID_THROUGH = date(2027, 1, 21)
TOKENS = 16384
# model -> input, output, official model pricing
RATES = {
    "gpt-5.4-mini-2026-03-17": (75, 450, "https://developers.openai.com/api/docs/models/gpt-5.4-mini"),
    "gpt-5.4-2026-03-05": (250, 1500, "https://developers.openai.com/api/docs/models/gpt-5.4"),
}


def candidates(conn):
    if datetime.now(timezone.utc).date() > VALID_THROUGH:
        raise Refused("tariff_expired", 409)
    account = conn.execute("SELECT id FROM keeper_account WHERE provider='openai' AND active FOR SHARE").fetchone()
    if not account:
        raise Refused("api_account_required", 409)
    return tuple(Connection(str(account[0]), "codex-api", model, None,
                            (max(inputs, outputs) * TOKENS * 110 + 99_999_999) // 100_000_000,
                            TOKENS, 1)
                 for model, (inputs, outputs, _) in RATES.items())
