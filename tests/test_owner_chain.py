"""The chain of owners of a cloud crystal (a20): every threat the head of amemo/owner_chain.py names is held here
without a database — a seized server, a former owner, a stranger — on follow, behind and stands."""
import secrets
from datetime import datetime, timedelta, timezone

import pytest

from amemo import about, keys, owner_chain

CRYSTAL, OTHER = "0190a000-0000-7000-8000-000000000001", "0190a000-0000-7000-8000-000000000002"
ANNA, BORIS, VERA, MALLORY = (keys.derive(secrets.token_bytes(16), "identity") for _ in range(4))


def _at(days: float = 0) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days)).isoformat(timespec="seconds").replace("+00:00", "Z")


def _signed(pair, claim: dict) -> dict:
    return {**keys.sign_claim(pair, claim), "public": keys.b64url(pair.public())}


def step(pair, to, n, *, crystal=CRYSTAL, at=None, id_=None, moved=None) -> dict:
    """The hand-over from pair to `to` (a pair or a text); moved — the last statement of the giver."""
    claim = {"what": "owner", "at": at or _at(), "crystal": crystal, "id": id_ or pair.id(),
             "to": to if isinstance(to, str) else to.id(), "n": n}
    return _signed(pair, {**claim, "moved": owner_chain.digest(moved["signed"])} if moved else claim)


def address(pair, n, *, url="https://new.example.org", at=None) -> dict:
    return _signed(pair, {"what": "crystal", "at": at or _at(), "crystal": CRYSTAL, "url": url, "n": n,
                          "id": pair.id()})


def follow(steps, start=ANNA, n=0) -> tuple:
    return owner_chain.follow(steps, owner_id=start.id(), crystal=CRYSTAL, n=n)


def refused(statement, owner, former) -> str:
    with pytest.raises(about.AboutError) as e:
        about.judge_moved(statement, owner_id=owner.id(), crystal=CRYSTAL, moved_n=None, former=former)
    return e.value.code


def test_a_signed_step_leads_to_the_new_owner_and_two_lead_on():
    one, two = step(ANNA, BORIS, 1), step(BORIS, VERA, 2)
    assert follow([one]) == (BORIS.id(), 1, [])
    assert follow([two, one]) == (VERA.id(), 2, [])              # the order of the page does not matter
    assert follow([one, two], BORIS, 1) == (VERA.id(), 2, [])


@pytest.mark.parametrize("shown", [
    step(MALLORY, VERA, 1),                                                                  # a stranger's own step
    step(MALLORY, VERA, 1, id_=ANNA.id()),                                                   # it names Anna
    {**step(MALLORY, VERA, 1, id_=ANNA.id()), "public": keys.b64url(ANNA.public())},         # and shows her key
    {**(one := step(ANNA, BORIS, 1)), "signed": one["signed"].replace(BORIS.id(), MALLORY.id())},
    step(ANNA, BORIS, 1, crystal=OTHER),
    step(ANNA, BORIS, 1, at=_at(3)),
    step(ANNA, BORIS, 0), step(ANNA, BORIS, owner_chain.N_MAX), step(ANNA, ANNA, 1), step(ANNA, "x", 1),
    address(ANNA, 1),                                                                        # not a hand-over
    {"signed": 1, "sig": "", "public": ""}, {"signed": "x" * 20_000, "sig": "", "public": ""}, "step", None,
], ids=["stranger", "forged-id", "forged-key", "changed-text", "other-crystal", "future", "n-0", "n-big", "to-self",
        "to-junk", "statement", "junk", "long", "text", "none"])
def test_a_seized_server_or_a_stranger_leads_a_member_nowhere(shown):
    assert follow([shown]) == (ANNA.id(), 0, [])
    assert follow([shown, step(ANNA, BORIS, 1)])[0] == BORIS.id()       # and it does not hide a good step


@pytest.mark.parametrize("steps", [None, "x", {"0": step(ANNA, BORIS, 1)}, 7])
def test_a_list_that_is_no_list_leads_nowhere(steps):
    assert follow(steps) == (ANNA.id(), 0, [])


def test_a_hidden_step_stops_the_member_until_it_is_shown():
    one, two, three = step(ANNA, BORIS, 1), step(BORIS, VERA, 2), step(VERA, ANNA, 3)
    assert follow([one, three]) == (BORIS.id(), 1, [])
    assert follow([one, two, three], BORIS, 1) == (ANNA.id(), 3, [])


def test_a_repeated_or_a_smaller_number_leads_nowhere():
    """Boris is the owner for the second time since the step 3: his step of the first round, shown again, and one
    with the number that is taken do not lead away."""
    shown = [step(BORIS, MALLORY, 2), step(MALLORY, BORIS, 3), step(BORIS, VERA, 3)]
    assert follow(shown, BORIS, 3) == (BORIS.id(), 3, [])


def test_the_crystal_comes_back_to_a_former_owner():
    away, back = step(ANNA, BORIS, 1), step(BORIS, ANNA, 2)
    assert follow([away, back]) == (ANNA.id(), 2, [])
    assert follow([away], ANNA, 2) == (ANNA.id(), 2, [])                # the old step again
    assert follow([away, back, step(ANNA, VERA, 3)]) == (VERA.id(), 3, [])
    assert follow([away, step(ANNA, VERA, 3)]) == (VERA.id(), 3, [])    # nobody signed the way back


def test_a_page_shows_at_most_twenty_steps():
    steps = [step(*((ANNA, BORIS) if n % 2 else (BORIS, ANNA)), n) for n in range(1, owner_chain.STEPS_MAX + 2)]
    assert follow(steps) == (ANNA.id(), 0, [])                          # a longer list is not read at all
    assert follow(steps[1:]) == (BORIS.id(), owner_chain.STEPS_MAX + 1, [])


def test_of_a_former_owner_only_the_statement_named_in_the_step_counts():
    last = address(ANNA, 1)
    owner_id, _, former = follow([step(ANNA, BORIS, 2, moved=last)])
    assert owner_id == BORIS.id()
    assert about.judge_moved(last, owner_id=owner_id, crystal=CRYSTAL, moved_n=None, former=former)["n"] == 1
    evil = "https://evil.example.org"
    for later in (address(ANNA, 3, url=evil), address(ANNA, 1, url=evil), address(ANNA, 1, url=evil, at=_at(-30))):
        assert refused(later, BORIS, former) == "not_owner"
    assert refused(address(MALLORY, 1), BORIS, former) == "not_owner"
    assert about.judge_moved(address(BORIS, 3), owner_id=owner_id, crystal=CRYSTAL, moved_n=None, former=former)
    # a step that names none leaves none
    assert refused(last, BORIS, follow([step(ANNA, BORIS, 2)])[2]) == "not_owner"


@pytest.mark.parametrize("statement", [address(ANNA, 1, at=_at(0.5)), address(ANNA, 2), address(ANNA, 5)],
                         ids=["dated-after", "same-number", "greater-number"])
def test_a_named_statement_after_the_step_of_its_signer_is_refused(statement):
    assert refused(statement, BORIS, follow([step(ANNA, BORIS, 2, moved=statement)])[2]) == "not_owner"


def test_an_owner_between_two_rounds_of_another_left_a_statement_too():
    """Anna → Boris → Anna → Vera, and the crystal moved while it was Boris's: a member who still remembers Anna goes
    straight to Vera, and Boris's address counts."""
    his = address(BORIS, 2)
    steps = [step(ANNA, BORIS, 1), step(BORIS, ANNA, 3, moved=his), step(ANNA, VERA, 4)]
    owner_id, n, former = follow(steps)
    assert (owner_id, n) == (VERA.id(), 4)
    assert about.judge_moved(his, owner_id=owner_id, crystal=CRYSTAL, moved_n=None, former=former)["n"] == 2
    # not of a round the member is past already
    assert follow(steps, ANNA, 3) == (VERA.id(), 4, [])


def test_a_hand_over_signed_late_keeps_the_statement_the_new_owner_made_before():
    """Boris became the owner without a signature and signed an address; Anna signed the hand-over afterwards."""
    his = address(BORIS, 1)
    owner_id, _, former = follow([step(ANNA, BORIS, 2)])
    assert about.judge_moved(his, owner_id=owner_id, crystal=CRYSTAL, moved_n=None, former=former)["n"] == 1


def test_a_new_member_starts_behind_every_step_of_the_past():
    """They meet the crystal at Boris, who has it for the second time, given back without a signature."""
    hers = address(ANNA, 1)
    steps = [step(ANNA, BORIS, 2, moved=hers), step(BORIS, VERA, 3)]
    n, former = owner_chain.behind(steps, owner_id=BORIS.id(), crystal=CRYSTAL)
    assert n == 3 and follow(steps, BORIS, n) == (BORIS.id(), 3, [])
    assert about.judge_moved(hers, owner_id=BORIS.id(), crystal=CRYSTAL, moved_n=None, former=former)["n"] == 1
    assert follow([*steps, step(BORIS, ANNA, 4)], BORIS, n)[0] == ANNA.id()
    assert owner_chain.behind(None, owner_id=BORIS.id(), crystal=CRYSTAL) == (0, [])


def test_a_step_of_a_stranger_does_not_stop_a_new_member_at_the_owner_they_met():
    """A seized server shows steps of made-up keys with the largest number, one of them to this very owner: the
    later hand-over of the owner still leads the member on."""
    top = owner_chain.latest(datetime.now(timezone.utc))
    shown = [step(ANNA, BORIS, 2), step(MALLORY, VERA, top), step(MALLORY, BORIS, top)]
    n, _ = owner_chain.behind(shown, owner_id=BORIS.id(), crystal=CRYSTAL)
    assert n == 0 and follow([*shown, step(BORIS, VERA, 3)], BORIS, n) == (VERA.id(), 3, [])


def test_a_number_a_server_only_says_does_not_use_the_counter_up():
    assert owner_chain.next_n([]) == 1
    assert owner_chain.next_n([None, 3], [7, None, "9", True, 2**31 - 1]) == 8
    # the largest one that counts was heard yesterday, so Anna signed right above it: Boris still hears her number on
    # a new computer, and there is room above it
    yesterday = datetime.now(timezone.utc) - timedelta(days=1)
    one = step(ANNA, BORIS, owner_chain.latest(yesterday) + 1, at=_at(-1))
    n = owner_chain.next_n([], [owner_chain.latest(yesterday) + 1])
    assert follow([one, step(BORIS, VERA, n)]) == (VERA.id(), owner_chain.latest(yesterday) + 2, [])


def test_the_newest_steps_go_where_there_is_little_room():
    steps = [{"signed": str(n) * 100} for n in range(3)]                # 113 characters each, and a comma
    assert owner_chain.fitting(steps, 228) == steps[1:]
    assert owner_chain.fitting(steps, 100) == owner_chain.fitting(None, 1000) == []


def test_the_page_of_a_crystal_without_a_chain_keeps_its_hash():
    """So the members of a crystal that never changed its owner read nothing again after the update of the server."""
    row = {"about": None, "topics": [], "owner": None, "moved_n": None}
    plain = about.page_hash(CRYSTAL, "lab", row)
    assert about.page_hash(CRYSTAL, "lab", row, chain={}) == plain
    assert len({plain, *(about.page_hash(CRYSTAL, "lab", row, chain=chain) for chain in (
        {"n": 1}, {"n": 2}, {"n": 2, "handover": {"uid": "u", "name": "Anna", "able": True}}))}) == 4
