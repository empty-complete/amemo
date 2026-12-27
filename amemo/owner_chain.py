"""The chain of owners of a cloud crystal (a20; spec «Кристаллы», «Кристалл переехал»).

A member's amemo remembers the id of the owner from the first page that named one and takes a new address only from
that id. When the owner changes, the former one signs a step, the claim `owner` {crystal, id, to, n, moved?}: from now
on the owner is `to`. The server keeps the steps and shows them on the page and beside the statement of a new address;
the member's amemo walks them (follow) from the id it remembers and remembers where it came to, the number of the last
step and what the former owners left valid.

n is one counter of a crystal for its steps and its statements: a step is numbered above the last statement of its
signer, and the next owner numbers above that step. It goes up by one and is never ahead of its time (latest). moved is
the digest of that last statement: of everything a former owner ever signed only this one still counts (stands), so
nobody loses an address given before the hand-over.

Who can do what:
- A seized server has the base and the page, but no private key. It can hide steps, name anyone as the owner, show old
  steps again and steps of keys made up for it. The members then stay at the owner they remember: a step counts only
  when the id they are at signed it, for this crystal, with a number above every step they took, and not dated in the
  future. It cannot make them take another id, nor use the numbers up for a member or an owner who meets the crystal
  anew (behind, next_n). Nor can it get its own id signed as the next owner in place of a colleague's: the owner's
  amemo signs only for the id it heard first of that person, or for one that id signed the replacement to
  (person_keys.proven, held by tests/test_owner_change.py). What stays with it is the first meeting: a member who
  joins while it is seized remembers the owner it names, and the first id it ever names for a colleague is taken for
  theirs. So the window shows the id that is signed, to be compared.
- A former owner has the private key. For a member who took their step they can sign neither a new address nor another
  hand-over, even dated back: the step names the one statement that counts, word for word. Nor can they sign a number
  so high that the next owner has none left. A member the step never reached is still at the former owner: together
  with a seized server that hides the step they can lead such a member away, exactly as before the hand-over.
- A stranger, an administrator included, can sign whatever they like: no member stands at their id, and the server
  does not keep such a step (about.set_owner).

Nothing here reads the base: every rule of the chain is held by a test on follow and stands (tests/test_owner_chain.py).
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone

from . import keys

STEPS_MAX = 20                     # steps a page shows and a member's amemo reads
STEP_MAX = keys.MAX_SIGNED * 3     # characters of {signed, sig, public}: about 5 600 in fact
N_MAX = 2**31 - 1                  # the integer column of the numbers; those that count stay far below it (latest)
AHEAD = timedelta(days=1)          # a claim dated later than tomorrow is refused: the clock of its maker is wrong
PARTS = ("signed", "sig", "public")


class StepRefused(ValueError):
    def __init__(self, message: str, *, code: str, status: int = 400):
        super().__init__(message)
        self.code, self.status = code, status


def moment(claim: dict) -> datetime | None:
    """The time `at` of a claim, or None: not a time or without a zone."""
    try:
        at = datetime.fromisoformat(str(claim.get("at")).replace("Z", "+00:00"))
    except ValueError:
        return None
    return at if at.tzinfo else None


def latest(at: datetime) -> int:
    """The greatest number of its time: the minutes since 1970. A counter that goes up by one stays far below it, so a
    greater number is made up: a step with one is refused, and one a server only says does not count. A bound that
    stood still could be reached once and for all; above this one there is room again a minute later."""
    return int(at.timestamp()) // 60


def digest(signed: str) -> str:
    """The mark of one statement in a step (moved): base64url of the SHA-256 of its text."""
    return keys.b64url(hashlib.sha256(signed.encode("utf-8")).digest())


def step(envelope, crystal) -> dict:
    """The claim of one step, or StepRefused: signed by the id it names, about this crystal, to another id."""
    if not isinstance(envelope, dict) or not all(isinstance(envelope.get(k), str) for k in PARTS) \
            or sum(len(envelope[k]) for k in PARTS) > STEP_MAX:
        raise StepRefused("handover: {signed, sig, public} is required", code="bad_request")
    try:
        public = keys.unb64url(envelope["public"])
        signer = keys.key_id(public)
    except keys.KeyProblem:
        raise StepRefused("public: not a key", code="bad_request") from None
    if keys.check({"signed": envelope["signed"], "sig": envelope["sig"]}, "owner", public) != keys.FITS:
        raise StepRefused("the signature of the hand-over does not fit", code="bad_signature", status=403)
    claim = keys.parse_signed(envelope["signed"]) or {}
    if claim["id"] != signer:
        raise StepRefused("the hand-over names another owner", code="not_owner", status=403)
    if claim["crystal"] != str(crystal):
        raise StepRefused("the hand-over is about another crystal", code="other_crystal", status=409)
    at = moment(claim)
    if at is None or at > datetime.now(timezone.utc) + AHEAD:
        raise StepRefused("the hand-over is dated in the future", code="clock", status=409)
    if not keys.valid_id(claim["to"]) or claim["to"] == signer or not 1 <= claim["n"] <= latest(at) + 1:
        raise StepRefused("to: another id, n: from 1 and not ahead of its time", code="bad_request")
    return claim


def _good(steps, crystal) -> list[dict]:
    """The claims of the steps that hold on their own; a list that is no list, or longer than a page may show, gives
    none: the work of a reader is bounded."""
    if not isinstance(steps, list) or len(steps) > STEPS_MAX:
        return []
    out = []
    for one in steps:
        try:
            out.append(step(one, crystal))
        except StepRefused:
            continue
    return out


def walk(claims: list[dict], at: str, n: int = 0) -> tuple[str, int]:
    """From the id `at` along the newest step of every id met, numbers only growing: (the last id, the number of the
    last step). A crystal may come back to a former owner: the number tells the rounds apart, and the newest step
    leads on even when a return in between was never signed."""
    while True:
        ahead = [c for c in claims if c["id"] == at and c["n"] > n]
        if not ahead:
            return at, n
        best = max(ahead, key=lambda c: c["n"])
        at, n = best["to"], best["n"]


def _passed(claims: list[dict], at: str, n: int, last: int) -> list[dict]:
    """The steps up to the number `last` whose signers were owners after (at, n), the ones walk passes by too: an
    owner between two rounds of another one left a statement as well."""
    out, since = [], {at: n}
    for c in sorted(claims, key=lambda c: c["n"]):
        if c["n"] <= last and c["n"] > since.get(c["id"], last):
            out.append(c)
            since.setdefault(c["to"], c["n"])
    return out


def _left(claims: list[dict]) -> list[dict]:
    """What the steps leave of their signers: the statement each one names, with the step's bounds."""
    return [{k: c[k] for k in ("id", "n", "at", "moved")} for c in claims if c.get("moved")]


def follow(steps, *, owner_id: str, crystal, n: int = 0) -> tuple[str, int, list[dict]]:
    """The owner a member's amemo comes to from the remembered owner_id and the number of the last step it took:
    (id, n, what the former owners on the way left valid). Steps that lead nowhere from there change nothing."""
    claims = _good(steps, crystal)
    at, last = walk(claims, owner_id, n)
    return at, last, _left(_passed(claims, owner_id, n, last))


def behind(steps, *, owner_id: str, crystal) -> tuple[int, list[dict]]:
    """For an amemo that meets the crystal at this owner: the greatest number of the steps this owner signed, all of
    them history by now, so none of them leads away later; and what the owners before left valid. The number of a step
    of anyone else proves nothing of this owner, whoever it names: it would stop the member at them for ever."""
    claims, at, bound, taken = _good(steps, crystal), owner_id, N_MAX + 1, []
    while True:
        before = [c for c in claims if c["to"] == at and c["n"] < bound]
        if not before:
            return max((c["n"] for c in claims if c["id"] == owner_id), default=0), _left(taken[::-1])
        best = max(before, key=lambda c: c["n"])
        taken.append(best)
        at, bound = best["id"], best["n"]


def stands(former, claim: dict, signed: str) -> bool:
    """A statement of a former owner still counts: a step of the same id names exactly this text, and the statement is
    neither numbered nor dated after the step."""
    at = moment(claim)
    for one in former or []:
        if one["id"] == claim.get("id") and one["moved"] == digest(signed) and claim["n"] < one["n"]:
            until = moment(one)
            if at is not None and until is not None and at <= until:
                return True
    return False


def next_n(sure, heard=()) -> int:
    """The number of the next step or statement: above those known here (sure) and those a server shows (heard), the
    ones ahead of their time apart."""
    top = latest(datetime.now(timezone.utc))
    return max([0, *(n for n in sure if n), *(n for n in heard if type(n) is int and n <= top)]) + 1


def fitting(steps, room: int) -> list[dict]:
    """The newest steps that take at most `room` characters of JSON, in their order."""
    out: list[dict] = []
    for one in reversed(steps if isinstance(steps, list) else []):
        room -= len(json.dumps(one, ensure_ascii=False, separators=(",", ":"))) + 1
        if room < 0:
            break
        out.insert(0, one)
    return out
