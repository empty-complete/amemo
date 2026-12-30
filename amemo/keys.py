"""Ключи, id и подписанные утверждения: набор `mldsa44-ed25519` (net-5, «Личность», часть 1).

Подпись — составная подпись RFC 10073 `id-MLDSA44-Ed25519-SHA512` (разделы 2.2, 3.2, 3.3, 4 и 6 RFC), собранная из
двух вызовов `cryptography`: `MLDSA44PrivateKey.sign(M', context=Label)` и `Ed25519PrivateKey.sign(M')`. Своей
криптографии здесь нет, только рамка RFC:

    M' = Prefix ‖ Label ‖ len(ctx) ‖ ctx ‖ SHA-512(M)
    s  = ML-DSA-44.Sign(M', ctx=Label) ‖ Ed25519.Sign(M')          — 2420 + 64 = 2484 байта
    pk = открытый ключ ML-DSA-44 (1312) ‖ открытый ключ Ed25519 (32) — 1344 байта

Подпись верна, только если верны обе части. Утверждения amemo подписываются с ctx = `amem.sign/1`; образец RFC
(`amemo/keys-sample.json`, приложение E) проверяется теми же строками со своим ctx и без него.

    python -m amemo.keys --check     образец RFC и своя подпись; JSON в stdout; код 0 — работает, 1 — нет

Модуль зависит только от стандартной библиотеки, `cryptography` и `rfc8785`: задание CI `keys` зовёт его без базы.
"""
from __future__ import annotations

import base64
import hashlib
import json
import platform
import sys
import time
from dataclasses import dataclass
from importlib import resources
from typing import Any, Mapping

SET = "mldsa44-ed25519"
PREFIX = b"CompositeAlgorithmSignatures2025"            # RFC 10073, раздел 2.2
LABEL = b"COMPSIG-MLDSA44-Ed25519-SHA512"               # RFC 10073, раздел 6, id-MLDSA44-Ed25519-SHA512
CONTEXT = b"amem.sign/1"                                # ctx утверждений amemo: len(ctx) = 0x0B
MLDSA_PUBLIC, ED_PUBLIC = 1312, 32                      # RFC 10073, раздел 4.1
MLDSA_SIG, ED_SIG = 2420, 64                            # RFC 10073, раздел 4.3
PUBLIC_SIZE, SIG_SIZE = MLDSA_PUBLIC + ED_PUBLIC, MLDSA_SIG + ED_SIG
SEED = 32
MAX_SIGNED = 4096                                       # `signed` до 4 КБ (общая страница, раздел 10)
SAMPLE = "keys-sample.json"

FITS, BAD, UNCHECKED = "fits", "bad", "unchecked"
COMMON = ("v", "set", "what", "at")
# поля каждого вида (общая страница, раздел 2): имя → (обязательно ли, вид значения). Незнакомое поле или вид —
# unchecked; нет обязательного поля или вид значения не тот — bad. Виды: str — строка (id, имена, адреса); int — целое,
# не bool; true — только true; strs — список строк; str|null — строка или null; str|int; str|strs.
REQ, OPT = True, False
SCHEMA: dict[str, dict[str, tuple[bool, str]]] = {
    "person": {"uid": (REQ, "str"), "id": (REQ, "str"), "key": (REQ, "str")},
    "computer": {"id": (REQ, "str"), "key": (REQ, "str")},
    "cancel": {"id": (REQ, "str"), "key": (REQ, "str")},
    "replace": {"uid": (REQ, "str"), "from": (REQ, "str"), "to": (REQ, "str"), "why": (REQ, "str")},
    "join": {"server": (REQ, "str"), "crystal": (REQ, "str"), "uid": (REQ, "str"), "id": (REQ, "str"),
             "key": (REQ, "str"), "code": (OPT, "str"), "nonce": (OPT, "str"), "link": (OPT, "str"),
             "pair": (OPT, "str")},                          # ровно одно из code и nonce
    "text": {"as": (REQ, "str"), "uid": (REQ, "str"), "id": (REQ, "str"), "key": (REQ, "str"),
             "record": (REQ, "str"), "base": (REQ, "str|null"), "text": (REQ, "str"),
             "with": (OPT, "strs")},                         # with есть ровно у as = together
    "witness": {"uid": (REQ, "str"), "id": (REQ, "str"), "key": (REQ, "str"), "record": (REQ, "str"),
                "text": (REQ, "str"), "source": (REQ, "str"), "digest": (REQ, "str"), "quote": (REQ, "str"),
                "verdict": (REQ, "str"), "page": (OPT, "str|int")},
    # name is absent in a revocation (gone) and in a pointer (now): amemo/people.py checks which fields go together
    "card": {"id": (REQ, "str"), "n": (REQ, "int"), "name": (OPT, "str"), "about": (OPT, "str"),
             "was": (OPT, "strs"), "now": (OPT, "str"), "not": (OPT, "true"), "gone": (OPT, "true"),
             "key": (OPT, "str"), "site": (OPT, "str"), "link": (OPT, "str")},
    "crystal": {"crystal": (REQ, "str"), "url": (REQ, "str"), "was": (OPT, "str"), "n": (REQ, "int"),
                "id": (REQ, "str")},
    # владелец id назначил владельцем to; moved — отпечаток его последнего «Нового адреса» (amemo/owner_chain.py)
    "owner": {"crystal": (REQ, "str"), "id": (REQ, "str"), "to": (REQ, "str"), "n": (REQ, "int"),
              "moved": (OPT, "str")},
}
FIELDS: dict[str, frozenset[str]] = {what: frozenset(COMMON) | frozenset(fields) for what, fields in SCHEMA.items()}
# закрытые списки значений: незнакомое значение — unchecked
VALUES: dict[tuple[str, str], frozenset[str]] = {
    ("text", "as"): frozenset({"author", "agent", "together", "sender"}),
    ("replace", "why"): frozenset({"merge", "lost", "set"}),
}
MAX_DEPTH = 3                                           # объект → список → строка; глубже не нужно ни одному виду
VERSION = 1

_SHOWN = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"              # id на экране: 20 знаков по 5 бит, первые 100 бит хэша
_ID_LAST = "AEIMQUYcgkosw048"                           # последний знак base64url 32 байт: 4 бита и два нуля


class KeyProblem(ValueError):
    """Неверный ключ, id или подпись по форме."""


# --- составная подпись RFC 10073 ---

def message(data: bytes, ctx: bytes) -> bytes:
    """M' = Prefix ‖ Label ‖ len(ctx) ‖ ctx ‖ SHA-512(M) (RFC 10073, раздел 3.2, шаг 2)."""
    if len(ctx) > 255:
        raise KeyProblem("ctx is longer than 255 bytes")
    return PREFIX + LABEL + bytes([len(ctx)]) + ctx + hashlib.sha512(data).digest()


@dataclass(frozen=True)
class Pair:
    """Составной закрытый ключ: семя ML-DSA-44 (32 байта) и закрытый ключ Ed25519 (32 байта)."""

    mldsa_seed: bytes
    ed_secret: bytes

    @classmethod
    def from_private_bytes(cls, data: bytes) -> "Pair":
        """sk RFC 10073, раздел 4.2: mldsaSeed ‖ tradSK."""
        if len(data) != 2 * SEED:
            raise KeyProblem(f"a private key of {SET} is {2 * SEED} bytes, not {len(data)}")
        return cls(bytes(data[:SEED]), bytes(data[SEED:]))

    def private_bytes(self) -> bytes:
        return self.mldsa_seed + self.ed_secret

    def _keys(self):
        from cryptography.hazmat.primitives.asymmetric import ed25519, mldsa

        return (mldsa.MLDSA44PrivateKey.from_seed_bytes(self.mldsa_seed),
                ed25519.Ed25519PrivateKey.from_private_bytes(self.ed_secret))

    def public(self) -> bytes:
        """pk RFC 10073, раздел 4.1: mldsaPK ‖ tradPK, 1344 байта."""
        ml, ed = self._keys()
        return ml.public_key().public_bytes_raw() + ed.public_key().public_bytes_raw()

    def id(self) -> str:
        return key_id(self.public())

    def sign(self, data: bytes, ctx: bytes = CONTEXT) -> bytes:
        """Composite-ML-DSA.Sign(sk, M, ctx) — RFC 10073, раздел 3.2."""
        m = message(data, ctx)
        ml, ed = self._keys()
        return ml.sign(m, LABEL) + ed.sign(m)


def verify(public: bytes, data: bytes, sig: bytes, ctx: bytes = CONTEXT) -> bool:
    """Composite-ML-DSA.Verify(pk, M, s, ctx) — RFC 10073, раздел 3.3: True, только если верны обе части."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric import ed25519, mldsa

    if len(public) != PUBLIC_SIZE or len(sig) != SIG_SIZE:
        return False
    m = message(data, ctx)
    try:
        ml = mldsa.MLDSA44PublicKey.from_public_bytes(bytes(public[:MLDSA_PUBLIC]))
        ed = ed25519.Ed25519PublicKey.from_public_bytes(bytes(public[MLDSA_PUBLIC:]))
    except ValueError:
        return False
    try:
        ml.verify(bytes(sig[:MLDSA_SIG]), m, LABEL)
        ed.verify(bytes(sig[MLDSA_SIG:]), m)
    except (InvalidSignature, ValueError):           # RFC 10073, 3.3: неверная форма части — «Invalid signature»
        return False
    return True


# --- ключи amemo из секрета ---

def derive(secret: bytes, role: str) -> Pair:
    """Пара из секрета: HKDF-SHA256(salt "amem.key/1", info "amem.key/1|набор|роль|часть"), по 32 байта на часть
    (общая страница, раздел 1). Роль `identity` — секрет человека, 16 байт; `computer` — свои 32 случайных байта."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    sizes = {"identity": 16, "computer": 32}
    if role not in sizes:
        raise KeyProblem(f"unknown role {role!r}")
    if len(secret) != sizes[role]:
        raise KeyProblem(f"the {role} secret is {sizes[role]} bytes, not {len(secret)}")

    def part(name: str) -> bytes:
        info = f"amem.key/1|{SET}|{role}|{name}".encode("ascii")
        return HKDF(algorithm=hashes.SHA256(), length=32, salt=b"amem.key/1", info=info).derive(secret)

    return Pair(part("mldsa44"), part("ed25519"))


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64url(text: str) -> bytes:
    if not isinstance(text, str) or not text or not text.isascii() or "=" in text or any(c.isspace() for c in text):
        raise KeyProblem("not base64url")
    try:
        data = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except (ValueError, TypeError) as e:
        raise KeyProblem("not base64url") from e
    if _b64url(data) != text:
        raise KeyProblem("not canonical base64url")
    return data


b64url, unb64url = _b64url, _unb64url                 # для amemo/keyfile.py: те же строгие правила


def key_id(public: bytes) -> str:
    """base64url(SHA-256("amem.key/1\\n" + набор + "\\n" + открытый ключ)): 43 знака."""
    if len(public) != PUBLIC_SIZE:
        raise KeyProblem(f"a public key of {SET} is {PUBLIC_SIZE} bytes, not {len(public)}")
    return _b64url(hashlib.sha256(b"amem.key/1\n" + SET.encode("ascii") + b"\n" + public).digest())


def valid_id(text: Any) -> bool:
    """43 знака base64url, последний из `AEIMQUYcgkosw048`: ровно 32 байта."""
    if not isinstance(text, str) or len(text) != 43 or text[-1] not in _ID_LAST:
        return False
    try:
        return len(_unb64url(text)) == 32
    except KeyProblem:
        return False


def shown(id_: str) -> str:
    """id на экране: первые 100 бит хэша — 20 знаков из `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`, по 4 через дефис."""
    if not valid_id(id_):
        raise KeyProblem("not an id")
    bits = int.from_bytes(_unb64url(id_), "big") >> (256 - 100)
    chars = "".join(_SHOWN[(bits >> (5 * (19 - i))) & 31] for i in range(20))
    return "-".join(chars[i:i + 4] for i in range(0, 20, 4))


# --- утверждения и оболочка ---

def _reject_float(text: str):
    raise ValueError(f"a number that is not an integer: {text}")


def _pairs(items):
    seen: dict = {}
    for key, value in items:
        if key in seen:
            raise ValueError(f"a repeated key: {key}")
        seen[key] = value
    return seen


def _too_deep(value: Any, depth: int = 0) -> bool:
    if depth > MAX_DEPTH:
        return True
    if isinstance(value, dict):
        return any(_too_deep(v, depth + 1) for v in value.values())
    if isinstance(value, (list, tuple)):
        return any(_too_deep(v, depth + 1) for v in value)
    return False


def canonical(claim: Mapping[str, Any]) -> str:
    """Утверждение в виде RFC 8785; числа только целые, вложенность до MAX_DEPTH, строки — настоящий UTF-8."""
    import rfc8785

    if _too_deep(claim):
        raise KeyProblem("the claim is nested too deep")

    def walk(value):
        if isinstance(value, float):
            raise KeyProblem("a number that is not an integer")
        if isinstance(value, str):
            try:
                value.encode("utf-8")
            except UnicodeError as e:
                raise KeyProblem("a string that is not UTF-8 (a lone surrogate)") from e
        if isinstance(value, dict):
            for k, v in value.items():
                walk(k)
                walk(v)
        elif isinstance(value, (list, tuple)):
            for v in value:
                walk(v)
    walk(claim)
    try:
        return rfc8785.dumps(claim).decode("utf-8")
    except (rfc8785.CanonicalizationError, UnicodeError, RecursionError) as e:
        raise KeyProblem(f"the claim cannot be written by RFC 8785: {type(e).__name__}") from e


def parse_signed(signed: Any) -> dict | None:
    """Строку `signed` разбирают и собирают заново: объект, без повторов ключей, числа целые, вложенность до
    MAX_DEPTH, без одиноких суррогатов, текст совпал. Чужой ввод: любая неудача — None, а не исключение."""
    if not isinstance(signed, str):
        return None
    try:
        if len(signed.encode("utf-8")) > MAX_SIGNED:
            return None
        claim = json.loads(signed, object_pairs_hook=_pairs, parse_float=_reject_float, parse_constant=_reject_float)
    except (ValueError, UnicodeError, RecursionError):
        return None
    if not isinstance(claim, dict):
        return None
    try:
        again = canonical(claim)
    except KeyProblem:
        return None
    return claim if again == signed else None


def _kind_fits(value: Any, kind: str) -> bool:
    def is_str(v):
        return isinstance(v, str)

    def is_strs(v):
        return isinstance(v, list) and all(isinstance(x, str) for x in v)

    def is_int(v):
        return type(v) is int

    return {"str": is_str, "int": is_int, "true": lambda v: v is True, "strs": is_strs,
            "str|null": lambda v: v is None or is_str(v), "str|int": lambda v: is_str(v) or is_int(v),
            "str|strs": lambda v: is_str(v) or is_strs(v)}[kind](value)


def judge(claim: Mapping[str, Any], what: str) -> str:
    """Поля утверждения знакомого вида с уже верной подписью: FITS, BAD (нет обязательного поля, вид значения не
    тот) или UNCHECKED (версия, поле или значение незнакомы)."""
    if any(not isinstance(claim.get(k), str) for k in ("set", "what", "at")) or type(claim.get("v")) is not int:
        return BAD
    if claim["v"] != VERSION:
        return UNCHECKED
    for name, (required, kind) in SCHEMA[what].items():
        if name not in claim:
            if required:
                return BAD
        elif not _kind_fits(claim[name], kind):
            return BAD
    if what == "join" and ("code" in claim) == ("nonce" in claim):
        return BAD
    if what == "text" and claim.get("as") in VALUES[("text", "as")] and \
            ("with" in claim) != (claim.get("as") == "together"):
        return BAD
    if set(claim) - FIELDS[what]:
        return UNCHECKED
    for (kind, name), allowed in VALUES.items():
        if kind == what and claim.get(name) not in allowed:
            return UNCHECKED
    return FITS


def sign_claim(pair: Pair, claim: Mapping[str, Any], *, pair_to: Pair | None = None) -> dict:
    """Оболочка {"signed", "sig"} (у `replace` ещё "sig_to" — подпись нового ключа над тем же текстом)."""
    body = {"v": VERSION, "set": SET, **claim}
    what = body.get("what")
    if what not in FIELDS:
        raise KeyProblem(f"unknown claim {what!r}")
    extra = set(body) - FIELDS[what]
    if extra:
        raise KeyProblem(f"fields not in a {what} claim: {', '.join(sorted(extra))}")
    if judge(body, what) != FITS:
        raise KeyProblem(f"a {what} claim with missing fields, a wrong kind of value or an unknown value")
    if (what == "replace") != (pair_to is not None):
        raise KeyProblem("only a replace claim is signed by two keys")
    signed = canonical(body)
    envelope = {"signed": signed, "sig": _b64url(pair.sign(signed.encode("utf-8")))}
    if pair_to is not None:
        envelope["sig_to"] = _b64url(pair_to.sign(signed.encode("utf-8")))
    return envelope


def check(envelope: Any, what: str, public: bytes, *, public_to: bytes | None = None) -> str:
    """`fits`, `bad` или `unchecked`. `what` — вид, которого ждут; `public` — открытый ключ того, кто обязан был
    подписать (у `replace` `public_to` — новый ключ). Подпись проверяется над строкой как она пришла, вместе с
    незнакомыми полями: не сошлась при знакомом наборе — `bad`; сошлась, но вид, поле или версия незнакомы —
    `unchecked`; набор незнаком — `unchecked`, проверить нечем (размер `sig` тогда не смотрят: размер всей оболочки
    ограничивает вызывающий). Нет обязательного поля или вид значения не тот — `bad`. Настоящее ли время `at` и
    близко ли оно к сейчас, решают вызывающие в своих частях, не здесь. Чужой ввод исключений не даёт."""
    if what not in FIELDS:
        raise KeyProblem(f"unknown claim {what!r}")
    if not isinstance(envelope, Mapping):
        return BAD
    claim = parse_signed(envelope.get("signed"))
    if claim is None:
        return BAD
    if claim.get("set") != SET:
        return UNCHECKED if isinstance(claim.get("set"), str) else BAD
    data = envelope["signed"].encode("utf-8")        # parse_signed уже проверил, что это UTF-8
    try:
        sig = _unb64url(envelope.get("sig"))
    except KeyProblem:
        return BAD
    if not verify(public, data, sig):
        return BAD
    if what == "replace" or "sig_to" in envelope:
        if what != "replace" or public_to is None:
            return BAD
        try:
            sig_to = _unb64url(envelope.get("sig_to"))
        except KeyProblem:
            return BAD
        if not verify(public_to, data, sig_to):
            return BAD
    found = claim.get("what")
    if found != what:
        return BAD if found in FIELDS else UNCHECKED
    return judge(claim, what)


# --- решения о ключах в базе (net-6): сами строки — amemo/person_keys.py; здесь имена для других частей, без импорта
# базы при загрузке модуля (задание CI keys зовёт этот файл без psycopg) ---

def present(conn, uid, proof, how, **kw):
    """id предъявлен при входе или PUT /sync/keys: таблица how (person_keys.present)."""
    from . import person_keys
    return person_keys.present(conn, uid, proof, how, **kw)


def known(conn, uid, crystal=None):
    from . import person_keys
    return person_keys.known(conn, uid, crystal)


def vouched(conn, id_, key):
    from . import person_keys
    return person_keys.vouched(conn, id_, key)


def used(conn, id_, key):
    from . import person_keys
    return person_keys.used(conn, id_, key)


def last_signed(conn, id_):
    """День последней подписи текста этим id (для «Прежний id ещё пишет»): date или None."""
    row = conn.execute("SELECT max(first_seen) FROM revision_signature WHERE id = %s AND signed IS NOT NULL",
                       (id_,)).fetchone()
    return row[0].date() if row and row[0] is not None else None


def accept_here(conn, uid, id_, yes: bool) -> None:
    """«Один человек» (yes) и «Разделить» (no): id принят здесь у этого uid (person_key, crystal NULL, accepted,
    by here) — его подписи под этим uid не помечаются. Решение только здесь, никуда не уходит; снимается только
    своё решение, слово сервера не трогается."""
    if yes:
        conn.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'accepted', 'here') "
                     "ON CONFLICT (person, crystal, id) DO NOTHING", (uid, id_))
    else:
        conn.execute("DELETE FROM person_key WHERE person = %s AND crystal IS NULL AND id = %s AND state = 'accepted' "
                     "AND by = 'here'", (uid, id_))


# --- секрет под паролем (файл ключа amem.secret/1; amemo/keyfile.py зовёт только эти две функции) ---

def lock(password: bytes, plain: bytes, fields: Mapping[str, Any], *, salt: bytes, nonce: bytes, memory: int,
         passes: int, lanes: int) -> bytes:
    """AES-256-GCM под ключом Argon2id(password): дополнительные данные — RFC 8785 открытых полей файла (fields,
    без `box`), так что их правка ломает расшифровку. Пароль — уже байты NFC (keyfile.password_bytes)."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    return AESGCM(_argon2id(password, salt, memory, passes, lanes)).encrypt(nonce, plain, _aad(fields))


def unlock(password: bytes, box: bytes, fields: Mapping[str, Any], *, salt: bytes, nonce: bytes, memory: int,
           passes: int, lanes: int) -> bytes:
    """Обратное lock; неверный пароль или правленые поля — KeyProblem("wrong password") без подробностей."""
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    try:
        return AESGCM(_argon2id(password, salt, memory, passes, lanes)).decrypt(nonce, box, _aad(fields))
    except InvalidTag:
        raise KeyProblem("wrong password") from None


def _argon2id(password: bytes, salt: bytes, memory: int, passes: int, lanes: int) -> bytes:
    from cryptography.hazmat.primitives.kdf.argon2 import Argon2id

    return Argon2id(salt=salt, length=32, iterations=passes, lanes=lanes, memory_cost=memory).derive(password)


def _aad(fields: Mapping[str, Any]) -> bytes:
    import rfc8785

    return rfc8785.dumps(dict(fields))


# --- образец RFC и проверка на этом компьютере ---

def sample() -> dict:
    """Образец RFC 10073 из пакета (importlib.resources: работает и из установленного колеса)."""
    return json.loads(resources.files("amemo").joinpath(SAMPLE).read_text(encoding="utf-8"))


def _damaged(sig: bytes, at: int) -> bytes:
    return sig[:at] + bytes([sig[at] ^ 0x01]) + sig[at + 1:]


def self_check(*, timing: int = 0) -> dict:
    """Образец RFC: открытый ключ из закрытого равен опубликованному; обе опубликованные подписи (без ctx и с ctx
    приложения E) верны; порча любой из двух частей — отказ; своя подпись тем же ключом верна, с другим ctx — нет.
    Затем своя пара из секрета и подписанное утверждение. Не вышло — RuntimeError с причиной."""
    import cryptography

    s = sample()
    b64 = base64.b64decode
    m, ctx, pk = b64(s["m"]), b64(s["ctx"]), b64(s["pk"])
    pair = Pair.from_private_bytes(b64(s["sk"]))
    problems = []
    if s.get("tcId") != "id-MLDSA44-Ed25519-SHA512":
        problems.append(f"the sample is {s.get('tcId')!r}")
    if pair.public() != pk:
        problems.append("the public key made from the published private key differs from the published one")
    for name, sig, c in (("s", b64(s["s"]), b""), ("sWithContext", b64(s["sWithContext"]), ctx)):
        if not verify(pk, m, sig, c):
            problems.append(f"the published {name} does not verify")
        if verify(pk, m, _damaged(sig, 0), c):
            problems.append(f"{name} with a damaged ML-DSA part verifies")
        if verify(pk, m, _damaged(sig, MLDSA_SIG), c):
            problems.append(f"{name} with a damaged Ed25519 part verifies")
        if verify(pk, m + b"!", sig, c):
            problems.append(f"{name} verifies over another message")
    if verify(pk, m, b64(s["s"]), ctx) or verify(pk, m, b64(s["sWithContext"]), b""):
        problems.append("a published signature verifies with the other context")
    own = pair.sign(m, ctx)
    if len(own) != SIG_SIZE or not verify(pk, m, own, ctx) or verify(pk, m, own, CONTEXT):
        problems.append("a new signature with the sample key does not verify as it should")
    mine = derive(bytes(range(16)), "identity")
    envelope = sign_claim(mine, {"what": "computer", "at": "2026-12-24T00:00:00Z", "id": mine.id(),
                                 "key": mine.id()})
    if check(envelope, "computer", mine.public()) != FITS or check(envelope, "person", mine.public()) != BAD:
        problems.append("an own claim does not check as it should")
    if problems:
        raise RuntimeError("; ".join(problems))
    result = {"set": SET, "sample": s["tcId"], "source": s["source"], "read": s["read"], "result": "fits",
              "cryptography": cryptography.__version__, "python": platform.python_version(),
              "platform": f"{sys.platform} {platform.machine()}",
              "own_id": mine.id()}                    # id секрета 00 01 … 0f: один на всех платформах
    try:
        from importlib.metadata import version

        result["rfc8785"] = version("rfc8785")
    except Exception:  # noqa: BLE001 — версия только для отчёта
        pass
    if timing:
        def median(run) -> float:
            times = []
            for _ in range(timing):
                start = time.perf_counter()
                run()
                times.append(time.perf_counter() - start)
            times.sort()
            return round(times[len(times) // 2] * 1000, 3)
        result["sign_ms"] = median(lambda: pair.sign(m, ctx))
        result["verify_ms"] = median(lambda: verify(pk, m, own, ctx))
        result["timing_runs"] = timing
    return result


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if args not in (["--check"], ["--check", "--time"]):
        print("usage: python -m amemo.keys --check [--time]", file=sys.stderr)
        return 2
    try:
        result = self_check(timing=200 if "--time" in args else 0)
    except Exception as e:  # noqa: BLE001 — любой сбой: подпись на этом компьютере не работает
        print(f"amemo keys: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
