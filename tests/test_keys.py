"""amemo/keys.py: вектор RFC 10073 (приложение E, id-MLDSA44-Ed25519-SHA512) из amemo/keys-sample.json, порча каждой
из двух частей подписи, ключи из секрета, id, оболочка и `keys.check`. Ворота подписи — net-5, раздел 3.1 плана."""
from __future__ import annotations

import base64
import hashlib
import json
import re

import pytest

from amemo import keys

S = keys.sample()
M, CTX = base64.b64decode(S["m"]), base64.b64decode(S["ctx"])
PK, SK = base64.b64decode(S["pk"]), base64.b64decode(S["sk"])
SIG, SIG_CTX = base64.b64decode(S["s"]), base64.b64decode(S["sWithContext"])
AT = "2026-12-24T05:00:00Z"


def damaged(sig: bytes, at: int) -> bytes:
    return sig[:at] + bytes([sig[at] ^ 0x80]) + sig[at + 1:]


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def raw_envelope(pair: keys.Pair, signed: str) -> dict:
    return {"signed": signed, "sig": b64url(pair.sign(signed.encode()))}


# --- образец RFC ---

def test_sample_is_the_published_vector():
    assert S["tcId"] == "id-MLDSA44-Ed25519-SHA512"
    assert S["source"] == "https://www.rfc-editor.org/rfc/rfc10073.txt"
    assert re.fullmatch(r"2026-12-\d\dT\d\d:\d\d:\d\dZ", S["read"])
    assert M == b"The quick brown fox jumps over the lazy dog."
    assert CTX == b"The lethargic, colorless dog sat beneath the energetic, stationary fox."
    assert (len(PK), len(SK), len(SIG), len(SIG_CTX)) == (1344, 64, 2484, 2484)   # RFC 10073, приложение A


def test_public_key_from_the_published_private_key():
    assert keys.Pair.from_private_bytes(SK).public() == PK


def test_published_signatures_verify_with_and_without_context():
    assert keys.verify(PK, M, SIG, b"")
    assert keys.verify(PK, M, SIG_CTX, CTX)
    assert not keys.verify(PK, M, SIG, CTX)
    assert not keys.verify(PK, M, SIG_CTX, b"")
    assert not keys.verify(PK, M + b" ", SIG, b"")


@pytest.mark.parametrize("at", [0, 1000, keys.MLDSA_SIG - 1,             # ML-DSA-44
                                keys.MLDSA_SIG, keys.MLDSA_SIG + 31, keys.SIG_SIZE - 1])   # Ed25519
@pytest.mark.parametrize("which", ["s", "sWithContext"])
def test_damaged_half_is_refused(at, which):
    sig, ctx = (SIG, b"") if which == "s" else (SIG_CTX, CTX)
    assert not keys.verify(PK, M, damaged(sig, at), ctx)


def test_one_half_alone_or_swapped_is_refused():
    ml, ed = SIG[:keys.MLDSA_SIG], SIG[keys.MLDSA_SIG:]
    assert not keys.verify(PK, M, ml + bytes(64), b"")
    assert not keys.verify(PK, M, bytes(keys.MLDSA_SIG) + ed, b"")
    assert not keys.verify(PK, M, ml + SIG_CTX[keys.MLDSA_SIG:], b"")          # Ed25519 от другого ctx
    assert not keys.verify(PK, M, SIG[:-1], b"")
    assert not keys.verify(PK, M, SIG + b"\0", b"")


def test_damaged_public_key_is_refused():
    assert not keys.verify(damaged(PK, 5), M, SIG, b"")                         # ML-DSA-44
    assert not keys.verify(damaged(PK, keys.MLDSA_PUBLIC + 3), M, SIG, b"")    # Ed25519
    assert not keys.verify(PK[:-1], M, SIG, b"")


def test_own_signature_with_the_sample_key():
    pair = keys.Pair.from_private_bytes(SK)
    for ctx in (b"", CTX, keys.CONTEXT):
        sig = pair.sign(M, ctx)
        assert len(sig) == keys.SIG_SIZE
        assert keys.verify(PK, M, sig, ctx)
        assert not keys.verify(PK, M, damaged(sig, 7), ctx)
        assert not keys.verify(PK, M, damaged(sig, keys.MLDSA_SIG + 7), ctx)
    assert not keys.verify(PK, M, pair.sign(M, CTX), keys.CONTEXT)


def test_message_representative_is_the_rfc_framing():
    m = keys.message(b"x", keys.CONTEXT)
    assert m == (b"CompositeAlgorithmSignatures2025" + b"COMPSIG-MLDSA44-Ed25519-SHA512" + b"\x0b" + b"amem.sign/1"
                 + hashlib.sha512(b"x").digest())
    assert keys.message(b"x", b"")[62:63] == b"\x00"
    with pytest.raises(keys.KeyProblem):
        keys.message(b"x", bytes(256))


def test_check_command(capsys):
    assert keys.main(["--check"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["result"] == "fits" and report["sample"] == "id-MLDSA44-Ed25519-SHA512"
    assert keys.main(["--nothing"]) == 2


# --- ключи amemo из секрета ---

def test_known_secret_gives_the_same_keys():
    a, b = keys.derive(bytes(range(16)), "identity"), keys.derive(bytes(range(16)), "identity")
    assert a == b and a.public() == b.public() and len(a.public()) == keys.PUBLIC_SIZE
    assert keys.derive(bytes(range(1, 17)), "identity").id() != a.id()
    assert keys.derive(bytes(range(16)) * 2, "computer").id() != a.id()                  # роль входит в вывод
    assert a.mldsa_seed != a.ed_secret                                         # две части — разные ключи
    with pytest.raises(keys.KeyProblem):
        keys.derive(bytes(32), "identity")
    with pytest.raises(keys.KeyProblem):
        keys.derive(bytes(16), "computer")
    with pytest.raises(keys.KeyProblem):
        keys.derive(bytes(16), "other")


def test_id_form():
    pair = keys.derive(bytes(range(16)), "identity")
    id_ = pair.id()
    assert keys.valid_id(id_) and len(id_) == 43 and id_[-1] in "AEIMQUYcgkosw048"
    assert id_ == b64url(hashlib.sha256(b"amem.key/1\nmldsa44-ed25519\n" + pair.public()).digest())
    other_last = next(c for c in "BFJNRVZdhlptx159" if c != id_[-1])
    assert not keys.valid_id(id_[:-1] + other_last)
    assert not keys.valid_id(id_ + "A")
    assert not keys.valid_id(id_[:-1])
    assert not keys.valid_id(id_[:-1] + "=")
    assert not keys.valid_id(None)
    assert re.fullmatch(r"[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){4}", keys.shown(id_))
    assert keys.shown(id_) != keys.shown(keys.derive(bytes(range(1, 17)), "identity").id())


# --- оболочка и keys.check ---

PAIR = keys.derive(bytes(range(16)), "identity")
OTHER = keys.derive(bytes(range(1, 17)), "identity")


def computer_claim(**extra) -> dict:
    return {"what": "computer", "at": AT, "id": PAIR.id(), "key": OTHER.id(), **extra}


def test_signed_claim_fits():
    envelope = keys.sign_claim(PAIR, computer_claim())
    assert set(envelope) == {"signed", "sig"}
    claim = json.loads(envelope["signed"])
    assert claim["v"] == 1 and claim["set"] == "mldsa44-ed25519" and claim["what"] == "computer"
    assert len(base64.urlsafe_b64decode(envelope["sig"] + "==")) == keys.SIG_SIZE
    assert keys.check(envelope, "computer", PAIR.public()) == keys.FITS
    assert keys.check(envelope, "computer", OTHER.public()) == keys.BAD       # подписал не тот ключ


def test_claim_presented_as_another_kind_is_bad():
    envelope = keys.sign_claim(PAIR, computer_claim())
    assert keys.check(envelope, "cancel", PAIR.public()) == keys.BAD
    assert keys.check(envelope, "person", PAIR.public()) == keys.BAD


@pytest.mark.parametrize("at", [0, keys.MLDSA_SIG + 1])
def test_damaged_half_of_an_envelope_is_bad(at):
    envelope = keys.sign_claim(PAIR, computer_claim())
    sig = base64.urlsafe_b64decode(envelope["sig"] + "==")
    assert keys.check({**envelope, "sig": b64url(damaged(sig, at))}, "computer", PAIR.public()) == keys.BAD


def test_changed_text_is_bad():
    envelope = keys.sign_claim(PAIR, computer_claim())
    signed = envelope["signed"].replace(OTHER.id(), PAIR.id())
    assert keys.check({**envelope, "signed": signed}, "computer", PAIR.public()) == keys.BAD


@pytest.mark.parametrize("signed", [
    '{"at":"%s", "id":"a","key":"b","set":"mldsa44-ed25519","v":1,"what":"computer"}' % AT,     # не RFC 8785
    '{"at":"%s","id":"a","key":"b","set":"mldsa44-ed25519","v":1,"what":"computer","what":"computer"}' % AT,
    '{"at":"%s","id":"a","key":"b","set":"mldsa44-ed25519","v":1.5,"what":"computer"}' % AT,
    '{"at":"%s","id":"a","key":"b","set":"mldsa44-ed25519","v":1.0,"what":"computer"}' % AT,
    '["computer"]',
    "not json",
])
def test_signed_not_canonical_is_bad_even_with_a_good_signature(signed):
    assert keys.check(raw_envelope(PAIR, signed), "computer", PAIR.public()) == keys.BAD


def test_canonical_hand_made_text_fits():
    signed = '{"at":"%s","id":"a","key":"b","set":"mldsa44-ed25519","v":1,"what":"computer"}' % AT
    assert keys.check(raw_envelope(PAIR, signed), "computer", PAIR.public()) == keys.FITS


def test_unknown_set_kind_field_and_version_are_unchecked():
    unknown_set = '{"at":"%s","id":"a","key":"b","set":"slh-dsa-x","v":1,"what":"computer"}' % AT
    assert keys.check(raw_envelope(PAIR, unknown_set), "computer", PAIR.public()) == keys.UNCHECKED
    unknown_kind = '{"at":"%s","id":"a","set":"mldsa44-ed25519","v":1,"what":"later"}' % AT
    assert keys.check(raw_envelope(PAIR, unknown_kind), "computer", PAIR.public()) == keys.UNCHECKED
    unknown_field = '{"at":"%s","id":"a","key":"b","more":2,"set":"mldsa44-ed25519","v":1,"what":"computer"}' % AT
    assert keys.check(raw_envelope(PAIR, unknown_field), "computer", PAIR.public()) == keys.UNCHECKED
    unknown_version = '{"at":"%s","id":"a","key":"b","set":"mldsa44-ed25519","v":2,"what":"computer"}' % AT
    assert keys.check(raw_envelope(PAIR, unknown_version), "computer", PAIR.public()) == keys.UNCHECKED


def test_unknown_field_with_a_damaged_signature_is_bad():
    signed = '{"at":"%s","id":"a","key":"b","more":2,"set":"mldsa44-ed25519","v":1,"what":"computer"}' % AT
    envelope = raw_envelope(PAIR, signed)
    sig = base64.urlsafe_b64decode(envelope["sig"] + "==")
    assert keys.check({**envelope, "sig": b64url(damaged(sig, 3))}, "computer", PAIR.public()) == keys.BAD


def test_envelope_form():
    envelope = keys.sign_claim(PAIR, computer_claim())
    assert keys.check(None, "computer", PAIR.public()) == keys.BAD
    assert keys.check({"signed": envelope["signed"]}, "computer", PAIR.public()) == keys.BAD
    assert keys.check({**envelope, "sig": envelope["sig"] + "=="}, "computer", PAIR.public()) == keys.BAD
    assert keys.check({**envelope, "sig_to": envelope["sig"]}, "computer", PAIR.public()) == keys.BAD
    assert keys.check({**envelope, "signed": "x" * 5000}, "computer", PAIR.public()) == keys.BAD
    with pytest.raises(keys.KeyProblem):
        keys.check(envelope, "later", PAIR.public())


def test_replace_needs_both_keys():
    claim = {"what": "replace", "at": AT, "uid": "u", "from": PAIR.id(), "to": OTHER.id(), "why": "lost"}
    envelope = keys.sign_claim(PAIR, claim, pair_to=OTHER)
    assert keys.check(envelope, "replace", PAIR.public(), public_to=OTHER.public()) == keys.FITS
    assert keys.check(envelope, "replace", PAIR.public()) == keys.BAD
    assert keys.check(envelope, "replace", PAIR.public(), public_to=PAIR.public()) == keys.BAD
    assert keys.check({k: v for k, v in envelope.items() if k != "sig_to"}, "replace", PAIR.public(),
                      public_to=OTHER.public()) == keys.BAD
    with pytest.raises(keys.KeyProblem):
        keys.sign_claim(PAIR, claim)


def test_sign_claim_refuses_what_it_cannot_write():
    with pytest.raises(keys.KeyProblem):
        keys.sign_claim(PAIR, {"what": "later", "at": AT})
    with pytest.raises(keys.KeyProblem):
        keys.sign_claim(PAIR, computer_claim(more=1))
    with pytest.raises(keys.KeyProblem):
        keys.sign_claim(PAIR, computer_claim(key=1.5))
