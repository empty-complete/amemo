"""Подпись текста, который уходит в облако (net-11, «Личность» 6 и 8; общая страница, раздел 2).

Каждый новый текст, который своя служба отправляет серверу с отметкой `signatures`, несёт утверждение `text`,
подписанное ключом этого компьютера: {as, uid, id, key, record, base, text}. `text` — ключ версии тела на проводе
(`text_key`), `record` — id записи на сервере, `base` — ревизия сервера, от которой сделана правка, или null. Роль
(`as`) ставит служба по тому, как текст появился здесь (`role`); заявленной роли в запросе нет.

Сервер сверяет подпись и `text` над своей сохранённой ревизией и пишет её в `revision_signature` в той же транзакции
(`keep`). Ответ `kept` или `refused`; текст принят всегда. Копия получает подписи в документе ревизии и хранит их так
же. Проверка и пометки у имени — вторая половина net-11 (`check`).

Не подписывается: сервер без `signatures` или с другими `key_sets`, ключи не работают, своего id нет, ключ компьютера
не предъявлен; новая запись без id сервера; итог, составленный сервером.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable, Mapping

from psycopg.types.json import Jsonb

from . import authorship, keys

FEATURE = "signatures"
ROLES = ("author", "agent", "together", "sender")
KEPT, REFUSED = "kept", "refused"
MAX_SIGNED = 4096                                       # revision_signature.signed
MAX_SIG = 16384                                         # revision_signature.sig

_log = logging.getLogger("amemo.keys")


def _iso(at: datetime | None = None) -> str:
    return (at or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec="seconds") \
        .replace("+00:00", "Z")


# --- ключ версии: одна функция для дома, сервера и копии ---

def _needed_files(body: Mapping[str, Any]) -> set[tuple[str, int]]:
    out: set[tuple[str, int]] = set()
    for part in ("sources", "attachments"):
        for item in body.get(part) or []:
            if isinstance(item, dict) and isinstance(item.get("object"), str) \
                    and type(item.get("object_version")) is int and not item.get("digest"):
                out.add((item["object"], item["object_version"]))
    return out


def _local_object(conn, ids, wire: str) -> str:
    """Свой id файла под id сервера: обратное к Ids.object_wire (тот же sync_object). Без ids — сервер или копия,
    там id файла и есть свой."""
    if ids is None:
        return wire
    try:
        wanted = uuid.UUID(wire)
    except ValueError:
        return wire
    row = conn.execute("SELECT object_id FROM sync_object WHERE remote = %s AND coalesce(wire, object_id) = %s "
                       "ORDER BY object_id LIMIT 1", (ids.remote_id, wanted)).fetchone()
    if row is None:
        return wire
    if ids.object_wire(row[0]) != wanted:              # тот же путь, что у тела на проводе
        return wire
    return str(row[0])


def text_key(conn, crystal, wire_body: Mapping[str, Any], ids=None) -> str:
    """Ключ версии `vk1` тела на проводе: content.version_key с ids={} (в теле уже id сервера) и files с ключами
    (obj:<id файла на сервере>, версия) → digest своей строки object_version. Сервер и копия зовут её же над своими
    строками (ids=None). Второго способа посчитать `text` нет.

    У карточки ключ считается после cards.wire (литература, 10.4, пункт 2): сервер хранит в тексте и поля, которых
    копия не шлёт (cards.filled), подпись их не покрывает и остаётся верной; откуда они — home_stands."""
    from . import cards
    from .versions import content

    wire_body = cards.wire(dict(wire_body))
    files: dict[tuple[str, int], str] = {}
    for ref, n in sorted(_needed_files(wire_body)):
        wire = ref.split(":", 1)[-1]
        local = _local_object(conn, ids, wire)
        try:
            row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                               (uuid.UUID(local), n)).fetchone()
        except ValueError:
            row = None
        if row and row[0]:
            files[(ref, n)] = row[0]
    return content.version_key(wire_body, ids={}, files=files)


# --- роль: таблица «Чья подпись у текста» ---

def decide(*, typed: bool = False, writer: str | None = None, imported: bool = False, restored: bool = False,
           received: bool = False, rename: str | None = "-", card: str | None = "-", room: Mapping | None = None,
           in_room: bool = False, before: str | None = "-", key: bool = True, server_id: bool = True,
           composed: bool = False) -> str | None:
    """Таблица «Чья подпись у текста» (общая страница, раздел 2) одной функцией: роль или None — без подписи.
    "-" — признака нет. Строки сверху вниз: первая подошедшая решает; ни одна — sender (строки 3, 4, 5, 10)."""
    if composed or not key or not server_id:            # 13: составил сервер; 12: ключа нет, нет id сервера
        return None
    if in_room:                                         # 9: общий текст из обычного редактора
        return None
    if room is not None:                                # 8: ответ room.freeze прошёл через свою службу
        if room.get("unknown"):
            return None
        return "together" if room.get("with") else "author"
    if before != "-":                                   # 11: потерянная сервером — роль моей прежней подписи
        return before if before in ("author", "agent", "sender") else None
    if rename != "-":                                   # 6: роль ревизии под переименованием
        return rename if rename in ROLES else "sender"
    if card != "-":                                     # 7: карточка — по происхождению полей; нет функции — sender
        return card if card in ("author", "agent", "sender") else "sender"
    if typed:                                           # 1: набрал человек в редакторе
        return "author"
    if (writer or "").startswith("model:") and not imported and not restored and not received:
        return "agent"                                  # 2: написала модель здесь
    return "sender"


def role(conn, revision) -> str | None:
    """Роль одной ревизии, когда она уходит (roles). None — без подписи."""
    revision = uuid.UUID(str(revision))
    return roles(conn, [revision])[revision]


def roles(conn, revisions: Iterable) -> dict[uuid.UUID, str | None]:
    """Роль каждой ревизии, когда она уходит: признаки из базы → decide (строки 1, 2, 3–5, 6, 11). None — без
    подписи. Спрашивается сразу для всех ревизий единицы: отчёт проверки пакета описывает все его записи, и чтение
    его у каждой записи занимало больше времени, чем всё остальное в отправке. Здесь он читается раз на пакет, и
    только его вид."""
    from . import keyfile

    out: dict[uuid.UUID, str | None] = {uuid.UUID(str(r)): None for r in revisions}
    rows = conn.execute("SELECT id, atom_id, n, changeset_id FROM atom_revision WHERE id = ANY(%s)",
                        (list(out),)).fetchall()
    if not rows:
        return out
    packages = {r[0]: r[1:] for r in conn.execute(
        "SELECT id, person, CASE jsonb_typeof(check_report) WHEN 'object' THEN check_report->>'format' "
        "WHEN 'string' THEN check_report #>> '{}' END, agent FROM changeset WHERE id = ANY(%s)",
        (list({r[3] for r in rows}),)).fetchall()}
    # новый тег, поправленное оформление и служебная ревизия 0029 — прежний текст (authorship.neutral_sql)
    renamed = _under_renames(conn, [r[0] for r in rows if packages[r[3]][1] in authorship.RELABELLED
                                    or packages[r[3]][2] == authorship.MIGRATION_AGENT and r[2] > 1])
    if renamed:                                         # 6: роль ревизии под переименованием
        below = roles(conn, {under for rev, under in renamed.items() if under is not None and under != rev})
        for rev, under in renamed.items():
            out[rev] = decide(rename=below.get(under, "sender"))
    left = {rev: changeset for rev, _, _, changeset in rows if rev not in renamed}
    if not left:
        return out
    own = keyfile._own(conn)
    me = own[1] if own else None
    before = dict(conn.execute("SELECT DISTINCT ON (revision) revision, role FROM revision_signature "
                               "WHERE revision = ANY(%s) AND role <> 'none' AND person = %s "
                               "ORDER BY revision, first_seen", (list(left), me)).fetchall())
    others = {r[0] for r in conn.execute("SELECT revision FROM revision_signature WHERE revision = ANY(%s) "
                                         "AND role <> 'none' AND person IS DISTINCT FROM %s",
                                         (list(left), me)).fetchall()}
    typed = {r[0] for r in conn.execute("SELECT changeset FROM written_here WHERE changeset = ANY(%s) "
                                        "AND how = 'author'", (list(set(left.values())),)).fetchall()}
    unknown = []
    for rev, changeset in left.items():
        person = packages[changeset][0]
        if rev in before:
            out[rev] = decide(before=before[rev])       # 11: роль моей прежней подписи
        elif rev in others or (person is not None and person != me):
            out[rev] = "sender"                         # текст другого человека: «передал, сам не писал»
        elif changeset in typed:
            out[rev] = decide(typed=True)               # 1: кто записал текст, здесь уже не спрашивается
        else:
            unknown.append(rev)
    credit = _credits(conn, unknown)
    for rev in unknown:
        got = credit.get(str(rev)) or {}
        out[rev] = decide(writer=got.get("writer"), imported=packages[left[rev]][1] == authorship.IMPORT_REPORT,
                          restored=bool(got.get("restored_from")))
    return out


def unit_roles(conn, server_state, revisions: Iterable) -> dict[uuid.UUID, str | None]:
    """Роли ревизий одной единицы для sign_revision. Пусто — сервер подписей не берёт или роли не прочлись: тогда
    каждая ревизия спросит свою сама."""
    if not can_sign(server_state):
        return {}
    try:
        return roles(conn, revisions)
    except Exception:                                   # подпись не останавливает отправку текста
        _log.info("the roles of a unit are not read together", exc_info=True)
        return {}


def _under_renames(conn, revisions: list) -> dict[uuid.UUID, uuid.UUID | None]:
    """Ревизия с текстом под каждой ревизией переименования тега, правки оформления или служебной; None — нет."""
    if not revisions:
        return {}
    return dict(conn.execute(f"SELECT x.id, {authorship.text_revision_sql('x.atom_id', 'x.n')} FROM atom_revision x "
                             "WHERE x.id = ANY(%s)", (revisions,)).fetchall())


def _credit(conn, revision) -> dict:
    from .catalyst import credits

    try:
        got = credits.revisions(conn, [revision])        # ключи — строки
        return got.get(str(revision)) or got.get(revision) or {}
    except Exception:                                   # чтение подписи автора не должно остановить отправку
        _log.debug("credit of %s is not read", revision, exc_info=True)
        return {}


def _credits(conn, revisions: list) -> dict[str, dict]:
    """_credit() сразу для многих ревизий: str(revision) → подпись автора."""
    from .catalyst import credits

    try:
        return credits.revisions(conn, revisions)
    except Exception:                                   # одна нечитаемая не лишает роли остальных
        return {str(r): _credit(conn, r) for r in revisions}


# --- подпись дома ---

def signer(conn, state) -> tuple[keys.Pair, str, str, uuid.UUID] | None:
    """(пара ключа компьютера, мой id, ключ компьютера, мой uid) или None: ключи не работают, файла нет, своего id
    нет, файл от другой базы."""
    from . import keyfile

    if state is None or not keyfile.works():
        return None
    try:
        doc = keyfile.read(state)
    except keyfile.KeyfileError:
        return None
    own = keyfile._own(conn)
    if doc is None or own is None or not isinstance(doc.get("computer"), dict):
        return None
    try:
        pair = keys.derive(keyfile._bytes(doc["computer"]["secret"], keyfile.COMPUTER_SECRET), "computer")
    except (KeyError, ValueError, keyfile.KeyfileError):
        return None
    return pair, own[0], pair.id(), own[1]


def can_sign(server_state: Mapping[str, Any] | None) -> bool:
    """Сервер берёт подписи: отметка signatures и наш набор в key_sets. Прежний сервер отверг бы всю единицу."""
    if not isinstance(server_state, Mapping):
        return False
    return FEATURE in (server_state.get("features") or []) and keys.SET in (server_state.get("key_sets") or [])


def sign(conn, state, *, record: str, base: str | None, text: str, as_: str | None,
         with_: Iterable[str] | None = None, at: datetime | None = None) -> dict | None:
    """Оболочка {signed, sig} утверждения text или None (подписывать нечем, роль не задана)."""
    if as_ not in ROLES:
        return None
    me = signer(conn, state)
    if me is None:
        return None
    pair, id_, key, uid = me
    claim: dict[str, Any] = {"what": "text", "at": _iso(at), "as": as_, "uid": str(uid), "id": id_, "key": key,
                             "record": str(record), "base": None if base is None else str(base), "text": text}
    if as_ == "together":
        claim["with"] = sorted(str(u) for u in (with_ or []))
    return keys.sign_claim(pair, claim)


def sign_revision(conn, state, server_state, *, revision, record_wire, base_wire, wire_body, ids,
                  crystal, known: Mapping[uuid.UUID, str | None] | None = None) -> dict | None:
    """Подпись одной ревизии, которая уходит (sync._unit_body, sync.forward, sync.resend_lost). None — без подписи;
    тело не трогается ни в каком случае. known — роли всей единицы, прочитанные вместе (unit_roles)."""
    if not can_sign(server_state):
        return None
    try:
        as_ = known[revision] if known and revision in known else role(conn, revision)
        if as_ is None:
            return None
        return sign(conn, state, record=str(record_wire), base=base_wire, as_=as_,
                    text=text_key(conn, crystal, wire_body, ids))
    except Exception:                                   # подпись не останавливает отправку текста
        _log.info("revision %s leaves without a signature", revision, exc_info=True)
        return None


def written(conn, changeset, how: str, pasted=None) -> None:
    """written_here: author — пакет человека из редактора (api._submit); sent — пакет сервера ушёл отсюда. pasted —
    места вставленных кусков текста [[от, до], …]: слова в них человек не набирал. Просьбами Каталисту они не
    бывают (amemo/catalyst/requests.py), а картинка по адресу оттуда ждёт «Показать» (amemo/pictures.py)."""
    conn.execute("INSERT INTO written_here (changeset, how, pasted) VALUES (%s, %s, %s) "
                 "ON CONFLICT (changeset) DO UPDATE SET how = coalesce(written_here.how, excluded.how)",
                 (changeset, how, Jsonb(pasted) if pasted else None))


def helped(conn, changeset) -> None:
    """The person pressed «Записать» under words that Catalyst put together in a talk (amemo/agents/chat_note.py): the
    record is theirs, and its page says for good that he helped. The mark never leaves this computer."""
    conn.execute("INSERT INTO written_here (changeset, helped) VALUES (%s, true) "
                 "ON CONFLICT (changeset) DO UPDATE SET helped = true", (changeset,))


# --- сервер и копия: хранение ---

def _valid_envelope(envelope: Any) -> bool:
    return isinstance(envelope, Mapping) and isinstance(envelope.get("signed"), str) \
        and isinstance(envelope.get("sig"), str) and len(envelope["signed"].encode()) <= MAX_SIGNED \
        and len(envelope["sig"]) <= MAX_SIG * 4 // 3 + 4


def keep(conn, revision, envelope: Any, *, record, base, wire_body: Mapping[str, Any], person: uuid.UUID | None,
         crystal=None, agent_token: bool = False) -> str:
    """Сервер: сверить подпись ревизии, которую он только что записал, и сохранить её в той же транзакции. Текст
    записан в любом случае; ответ kept или refused. Подпись не подходит, `text` не тот, запись или основа другие,
    роль не годится (токен агента — только agent и sender), uid не того человека — refused."""
    from . import person_keys

    if not _valid_envelope(envelope):
        return REFUSED
    claim = keys.parse_signed(envelope["signed"])
    if not claim or claim.get("what") != "text":
        return REFUSED
    try:
        if person_keys.checked(conn, envelope, "text") is None:
            return REFUSED
    except Exception:
        _log.info("the signature of %s is not checked", revision, exc_info=True)
        return REFUSED
    if claim.get("record") != str(record) or claim.get("base") != (None if base is None else str(base)):
        return REFUSED
    if person is not None and claim.get("uid") != str(person):
        return REFUSED
    if agent_token and claim.get("as") not in ("agent", "sender"):
        return REFUSED
    if claim.get("as") == "together":
        return REFUSED                                  # список комнаты сверяет net-15; до него — не принимаем
    if claim.get("text") != text_key(conn, crystal, wire_body, None):
        return REFUSED
    try:
        sig = keys.unb64url(envelope["sig"])
    except (ValueError, TypeError):
        return REFUSED
    person_id = person or uuid.UUID(claim["uid"])
    conn.execute("INSERT INTO revision_signature (revision, person, role, id, key, signed, sig, fits) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, true) ON CONFLICT (revision, person, role) DO NOTHING",
                 (revision, person_id, claim["as"], claim["id"], claim["key"], envelope["signed"], sig))
    keys.used(conn, claim["id"], claim["key"])
    return KEPT


def take(conn, revision, items: Any) -> int:
    """Копия: подписи из документа ревизии ([{signed, sig, first_seen}]). Хранятся как пришли, fits — не проверено
    (проверка — вторая половина net-11). Чужой набор или битая оболочка — пропуск."""
    n = 0
    for item in items if isinstance(items, list) else []:
        if not _valid_envelope(item):
            continue
        claim = keys.parse_signed(item["signed"])
        if not claim or claim.get("what") != "text" or claim.get("as") not in ROLES:
            continue
        try:
            person = uuid.UUID(str(claim.get("uid")))
            sig = keys.unb64url(item["sig"])
        except (ValueError, TypeError):
            continue
        first = item.get("first_seen") if isinstance(item.get("first_seen"), str) else None
        conn.execute("INSERT INTO revision_signature (revision, person, role, id, key, signed, sig, first_seen) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, coalesce(%s::timestamptz, now())) "
                     "ON CONFLICT (revision, person, role) DO NOTHING",
                     (revision, person, claim["as"], claim.get("id"), claim.get("key"), item["signed"], sig, first))
        n += 1
    if n:
        verify(conn, revision)
    return n


def take_bundled(conn, revision, items: Any, *, record: str, author: str | None,
                 proved: set[tuple[str, str]]) -> int:
    """Импорт подборки (часть 8): подписи показанной ревизии. Хранится только подпись, что сошлась здесь целиком:
    ключом компьютера, который заверен утверждением computer; `record` — id записи в подборке; `text` — ключ версии
    записанного тела; uid — человек ревизии в подборке (если он назван) и id этого uid доказан утверждением person.
    Третий человек узнаёт так, что текст подписал этот id; чей он — только со слов подборки."""
    row = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (revision,)).fetchone()
    if row is None:
        return 0
    text = None
    n = 0
    for item in items if isinstance(items, list) else []:
        if not _valid_envelope(item):
            continue
        claim = keys.parse_signed(item["signed"])
        if not claim or claim.get("what") != "text" or claim.get("as") not in ROLES:
            continue
        if claim.get("record") != record or (author is not None and claim.get("uid") != author):
            continue
        if (str(claim.get("uid")), claim.get("id")) not in proved and not conn.execute(
                "SELECT 1 FROM person_key WHERE person::text = %s AND id = %s AND signed IS NOT NULL",
                (str(claim.get("uid")), claim.get("id"))).fetchone():
            continue
        public = _public(conn, claim.get("key")) if keys.valid_id(claim.get("key")) else None
        if public is None or not _vouched_ever(conn, claim.get("id"), claim.get("key")):
            continue
        if keys.check({"signed": item["signed"], "sig": item["sig"]}, "text", public) != keys.FITS:
            continue
        if text is None:
            text = text_key(conn, None, row[0], None)
        if claim.get("text") != text or home_stands(conn, revision, claim.get("base")) is not True:
            continue
        try:
            person = uuid.UUID(str(claim["uid"]))
            sig = keys.unb64url(item["sig"])
        except (ValueError, TypeError):
            continue
        try:
            first = datetime.fromisoformat(item["first_seen"].replace("Z", "+00:00"))
            first = first if first.tzinfo is not None else None
        except (KeyError, AttributeError, ValueError):
            first = None
        conn.execute("INSERT INTO revision_signature (revision, person, role, id, key, signed, sig, fits, first_seen) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, true, least(coalesce(%s, now()), now())) "
                     "ON CONFLICT (revision, person, role) DO NOTHING",
                     (revision, person, claim["as"], claim["id"], claim["key"], item["signed"], sig, first))
        n += 1
    return n


def of_revisions(conn, revisions: Iterable) -> dict[uuid.UUID, list[dict]]:
    """Подписи ревизий для документа ревизии и подборки: revision → [{signed, sig, first_seen}]."""
    wanted = list(revisions)
    out: dict[uuid.UUID, list[dict]] = {}
    if not wanted:
        return out
    for rev, signed, sig, first in conn.execute(
            "SELECT revision, signed, sig, first_seen FROM revision_signature WHERE revision = ANY(%s) "
            "AND signed IS NOT NULL ORDER BY revision, first_seen, person, role", (wanted,)):
        out.setdefault(rev, []).append({"signed": signed, "sig": keys.b64url(bytes(sig)), "first_seen": _iso(first)})
    return out


# --- вторая половина: проверка копии и пометки («Личность» 7, «Проверка») ---

NEW_ID_DAYS = 30                                        # id принят взамен прежнего меньше 30 дней назад


def home_stands(conn, revision, base) -> bool | None:
    """Поля карточки, которых копия не шлёт, подпись не покрывает: сервер берёт их из текста основы (cards.filled).
    Другое значение приписало бы автору то, чего он не писал, и такой текст не подтверждён (False). base — id основы
    из утверждения; None — основы здесь ещё нет. Ключ цитаты ставит служба, он не сверяется; поля, которые есть только
    в этой копии, вписала она сама (sync.own_home_said), остальные поля такого текста сверяются как всегда."""
    from . import cards, sync
    from .sync_ids import Ids
    atom_id, payload, content_hash, origin_hash, crystal, remote = conn.execute(
        "SELECT r.atom_id, r.payload, r.content_hash, r.origin_hash, a.crystal, m.id FROM atom_revision r "
        "JOIN atom a ON a.id = r.atom_id LEFT JOIN remote m ON m.crystal = a.crystal WHERE r.id = %s",
        (revision,)).fetchone()
    names = [name for name in cards.home(payload) if name != "citation-key"]
    own = sync.own_home_said(conn, atom_id, revision) if names else []
    names = [name for name in names if name not in own]
    if not names:
        return True
    if not own and origin_hash is not None \
            and not Ids(conn, remote, crystal).same_body(payload, content_hash, None, origin_hash):
        return True                                     # текст ушёл отсюда: эти поля написаны здесь, на сервере их нет
    if base is None:
        return False
    row = conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND coalesce(origin, id)::text = %s",
                       (atom_id, str(base))).fetchone()
    return None if row is None else cards.home_same(row[0], payload, names)


def _public(conn, key: str) -> bytes | None:
    row = conn.execute("SELECT public FROM key_public WHERE id = %s", (key,)).fetchone()
    return bytes(row[0]) if row else None


def verify(conn, revision, *, record_wire: str | None = None) -> int:
    """Шаги 2–4 копии над строками ревизии с пустым fits: подпись над строкой как пришла (ключом компьютера, который
    она называет), вид и поля, uid — человек ревизии или его прежний uid, `text` посчитан здесь. fits true / false
    (why bad); набор незнаком или ключа ещё нет — остаётся пустым (проверится, когда ключ придёт). Число проверенных."""
    row = conn.execute("SELECT r.payload, cs.person, coalesce(a.origin, a.id), a.crystal FROM atom_revision r "
                       "JOIN changeset cs ON cs.id = r.changeset_id JOIN atom a ON a.id = r.atom_id "
                       "WHERE r.id = %s", (revision,)).fetchone()
    if row is None:
        return 0
    payload, person, record, crystal = row
    if crystal is not None:             # people-4: signed over the body as sent, before taken ids were replaced
        from .sync_ids import records_as_sent
        payload = records_as_sent(conn, crystal, payload)
    record = record_wire or str(record)
    n = 0
    for person_id, role_, signed, sig in conn.execute(
            "SELECT person, role, signed, sig FROM revision_signature WHERE revision = %s AND signed IS NOT NULL "
            "AND fits IS NULL", (revision,)).fetchall():
        claim = keys.parse_signed(signed)
        if not claim or claim.get("set", keys.SET) != keys.SET:
            continue                                    # шаг 1: набор незнаком — хранится, на экране без подписи
        public = _public(conn, claim.get("key")) if keys.valid_id(claim.get("key")) else None
        if public is None or not _vouched_ever(conn, claim.get("id"), claim.get("key")):
            continue                                    # ключа или его computer ещё нет: проверится, когда придут
        verdict = keys.check({"signed": signed, "sig": keys.b64url(bytes(sig))}, "text", public)
        if verdict == keys.UNCHECKED:
            continue                                    # шаг 3: поле или значение незнакомы — без пометки
        fits = verdict == keys.FITS and claim.get("record") == record \
            and claim.get("text") == text_key(conn, None, payload, None) \
            and (person is None or claim.get("uid") in _uids(conn, person))
        if fits:
            stands = home_stands(conn, revision, claim.get("base"))
            if stands is None:
                continue                                # основы ещё нет: без пометки
            fits = stands
        conn.execute("UPDATE revision_signature SET fits = %s, why = %s WHERE revision = %s AND person = %s "
                     "AND role = %s", (fits, None if fits else "bad", revision, person_id, role_))
        n += 1
    return n


def _uids(conn, person) -> set[str]:
    """Человек ревизии и его прежние uid (person_was)."""
    out = {str(person)}
    if conn.execute("SELECT 1 FROM person_key WHERE state = 'own' AND person = %s", (person,)).fetchone():
        out |= {str(r[0]) for r in conn.execute("SELECT uid FROM person_was").fetchall()}
    return out


def check(conn, revision) -> dict | None:
    """Пометка у имени по таблице пометок, первая сверху: {mark, why, date} или None (пометки нет). mark —
    unconfirmed («Автор не подтверждён») или new_id («Новый id · дата»); why — bad, other_id, revoked, not_yours,
    waiting. Шаг 6 (id и ключ) считается здесь, при показе: отзыв и решения о человеке меняют пометки сами."""
    rows = conn.execute(
        "SELECT s.person, s.role, s.id, s.key, s.fits, s.why, s.waiting, s.first_seen FROM revision_signature s "
        "WHERE s.revision = %s ORDER BY s.first_seen", (revision,)).fetchall()
    # people-3: the word of a crystal holds only for its own texts; a bundle's waiting row proves nothing
    home = conn.execute("SELECT a.crystal FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE r.id = %s",
                        (revision,)).fetchone()
    home = home[0] if home else None
    for person, role_, id_, key, fits, why, waiting, first_seen in rows:
        if role_ == "none":
            if why == "elsewhere":
                return {"mark": "unconfirmed", "why": "not_yours", "date": None}
            continue
        if fits is False:
            return {"mark": "unconfirmed", "why": "bad", "date": None}
        if fits is None:
            continue                                    # ключ ещё не заверен, unchecked — без пометки
        known = conn.execute("SELECT id, state, since, crystal, seen FROM person_key WHERE person = %s "
                             "AND (crystal = %s OR crystal IS NULL) AND NOT (by = 'import' AND state = 'waiting') "
                             "ORDER BY (by = 'import') DESC, since", (person, home)).fetchall()  # a bundle's word loses
        mine = {k: (state, since) for k, state, since, _, _ in known}
        if id_ in mine and mine[id_][0] == "barred" and mine[id_][1] < first_seen:
            return {"mark": "unconfirmed", "why": "other_id", "date": None}     # people-1: only texts after it
        cancelled = conn.execute("SELECT cancelled FROM computer_key WHERE id = %s AND key = %s",
                                 (id_, key)).fetchone()
        if cancelled and cancelled[0] is not None and cancelled[0] < first_seen:
            return {"mark": "unconfirmed", "why": "revoked", "date": None}
        good = {k for k, (state, _) in mine.items() if state in ("own", "accepted", "bound", "replaced")}
        if mine and id_ not in good and waiting is None and id_ not in mine:
            return {"mark": "unconfirmed", "why": "other_id", "date": None}
        if waiting is not None:
            return {"mark": "new_id", "why": "waiting", "date": waiting.isoformat()}
        state, since = mine.get(id_, (None, None))
        if state in ("accepted", "bound") and since is not None and _had_former(known, id_) \
                and (datetime.now(timezone.utc) - since).days < NEW_ID_DAYS:
            return {"mark": "new_id", "why": "waiting", "date": since.date().isoformat()}
    return None


def _had_former(known: list, id_: str) -> bool:
    """people-0: the person had an id before id_: a replaced one, or one barred in the same crystal that was known
    here before id_ (a device link of the administrator, «Принять» without a signed replacement). A strange id,
    seen after id_ and declined, is no former one."""
    if any(state == "replaced" for _, state, _, _, _ in known):
        return True
    rows = [(crystal, seen) for k, state, _, crystal, seen in known if k == id_ and state in ("accepted", "bound")]
    return any(state == "barred" and seen < at and (c is None or crystal is None or c == crystal)
               for _, state, _, crystal, seen in known for c, at in rows)


def sign_line(conn, revision, recorded_at: datetime | None = None) -> dict | None:
    """Строка «Версий»: {state, date}. state — on («подписано 3 марта», только когда подпись старше записи больше чем
    на сутки), none («без подписи»), или причина пометки (bad, other_id, revoked, not_yours). None — ничего."""
    mark = check(conn, revision)
    if mark is not None and mark["why"] != "waiting":
        return {"state": mark["why"], "date": None}
    rows = conn.execute("SELECT role, signed FROM revision_signature WHERE revision = %s ORDER BY first_seen",
                        (revision,)).fetchall()
    if not rows:
        return None
    if all(r[0] == "none" for r in rows):
        return {"state": "none", "date": None}
    claim = keys.parse_signed(next(r[1] for r in rows if r[1]))
    at = claim.get("at") if claim else None
    if isinstance(at, str) and recorded_at is not None:
        try:
            signed_at = datetime.fromisoformat(at.replace("Z", "+00:00"))
        except ValueError:
            return None
        if abs((signed_at - recorded_at).total_seconds()) > 86400:
            return {"state": "on", "date": signed_at.date().isoformat()}
    return None


def checks(conn, revisions: Iterable) -> dict[str, dict]:
    """check() для многих ревизий: str(revision) → пометка; без пометки — нет ключа."""
    out: dict[str, dict] = {}
    wanted = [r for r in revisions if r is not None]
    if not wanted:
        return out
    signed = {r[0] for r in conn.execute("SELECT DISTINCT revision FROM revision_signature WHERE revision = ANY(%s)",
                                         (wanted,)).fetchall()}
    for r in wanted:
        if (r if isinstance(r, uuid.UUID) else uuid.UUID(str(r))) in signed:
            got = check(conn, r)
            if got is not None:
                out[str(r)] = got
    return out


def _vouched_ever(conn, id_, key) -> bool:
    """Есть утверждение computer этого id о ключе (отзыв считается при показе, по first_seen)."""
    return conn.execute("SELECT 1 FROM computer_key WHERE id = %s AND key = %s AND signed IS NOT NULL",
                        (id_, key)).fetchone() is not None


def recheck(conn, person) -> int:
    """Пришёл computer или открытый ключ человека: проверяются только его строки с пустым fits; потом решения
    «не с ваших компьютеров» смотрятся снова (reclaim). Число проверенных строк."""
    n = 0
    for (rev,) in conn.execute("SELECT DISTINCT revision FROM revision_signature WHERE person = %s "
                               "AND signed IS NOT NULL AND fits IS NULL", (person,)).fetchall():
        n += verify(conn, rev)
    reclaim(conn)
    from . import witness                   # the person's unchecked witnesses too (read-8 live-witness-4)
    witness.rekey(conn, person)
    return n


# --- «без подписи» и текст под моим uid («Проверка») ---

def _server_signs(conn, crystal) -> bool:
    from . import sync
    return crystal is not None and sync.server_has(conn, crystal, FEATURE)


def unsigned(conn, crystal, revision, *, complete: bool) -> bool:
    """Копия получила ревизию без подписи: строка none («без подписи»), если id человека в этом кристалле здесь уже
    был. Решается один раз, при получении. При первом полном чтении (remote.complete = false) строка не пишется: id
    приходит вместе со старыми текстами, и новый участник увидел бы неподписанными все старые записи. По времени это
    не решить: seen в копии — время сервера (person_keys._take_id)."""
    if not complete or not _server_signs(conn, crystal):
        return False
    if conn.execute("SELECT 1 FROM revision_signature WHERE revision = %s", (revision,)).fetchone():
        return False
    row = conn.execute("SELECT cs.person FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
                       "WHERE r.id = %s AND EXISTS (SELECT 1 FROM person_key k WHERE k.person = cs.person "
                       "AND (k.crystal = %s OR k.crystal IS NULL))", (revision, crystal)).fetchone()
    if row is None:
        return False
    conn.execute("INSERT INTO revision_signature (revision, person, role) VALUES (%s, %s, 'none') "
                 "ON CONFLICT (revision, person, role) DO NOTHING", (revision, row[0]))
    return True


def own_ids(conn, uid) -> set[str]:
    """people-0: the ids this computer knows as mine without the word of a server: rows decided here (crystal NULL:
    own, accepted, replaced) and every id reached from them by a stored signed replacement (next_signed). A row
    `bound` written only because a server said so is not among them: the server, or an administrator with a device
    link, could name any key."""
    known = {r[0] for r in conn.execute("SELECT id FROM person_key WHERE person = %s AND crystal IS NULL "
                                        "AND state IN ('own', 'accepted', 'replaced')", (uid,)).fetchall()}
    steps = conn.execute("SELECT id, next_id FROM person_key WHERE person = %s AND next_id IS NOT NULL "
                         "AND next_signed IS NOT NULL", (uid,)).fetchall()
    grew = True
    while grew:
        grew = False
        for old, new in steps:
            if old in known and new not in known:
                known.add(new)
                grew = True
    return known


def _proved(conn, revision, uid, changeset) -> bool:
    """Признак, что текст мой: верная подпись моего ключа (own_ids), заверенного и не отозванного раньше first_seen;
    или id пакета — моя единица (sync_outbox.id) или written_here sent."""
    mine = sorted(own_ids(conn, uid))
    if mine and conn.execute(
            "SELECT 1 FROM revision_signature s JOIN computer_key c ON c.id = s.id AND c.key = s.key "
            "AND c.signed IS NOT NULL WHERE s.revision = %s AND s.fits AND s.id = ANY(%s) "
            "AND (c.cancelled IS NULL OR c.cancelled >= s.first_seen)", (revision, mine)).fetchone():
        return True
    return changeset is not None and conn.execute(
        "SELECT 1 FROM sync_outbox WHERE id = %(c)s UNION ALL SELECT 1 FROM written_here WHERE changeset = %(c)s "
        "AND how = 'sent'", {"c": changeset}).fetchone() is not None


def elsewhere(conn, crystal, revision, *, uid, changeset, recorded_at) -> bool:
    """Текст под моим uid пришёл обменом, а признаков, что он мой, нет: True. Пометки нет у текстов старше моего
    ключа в этом кристалле, на сервере без signatures, пока ждёт ответа «Ноутбук ваш?» или мой id ждёт здесь."""
    if not _server_signs(conn, crystal):
        return False
    if not conn.execute("SELECT 1 FROM person_key WHERE person = %s AND crystal IS NULL AND state = 'own'",
                        (uid,)).fetchone():
        return False                    # no own key here yet (a second computer before «Это вы?»): nothing to prove
    rows = conn.execute("SELECT id, state, crystal, seen FROM person_key WHERE person = %s "
                        "AND (crystal = %s OR crystal IS NULL)", (uid, crystal)).fetchall()
    if not rows:
        return False
    if any(state == "waiting" for _, state, c, _ in rows if c is not None):
        return False
    here = [seen for _, _, c, seen in rows if c is not None] or [seen for _, state, c, seen in rows if state == "own"]
    if not here:
        return False
    if conn.execute("SELECT %s::timestamptz < %s::timestamptz", (recorded_at, min(here))).fetchone()[0]:
        return False
    if conn.execute("SELECT 1 FROM computer_key WHERE id = ANY(%s) AND signed IS NULL AND cancelled IS NULL",
                    ([r[0] for r in rows],)).fetchone():
        return False                                    # «Ноутбук ваш?» ждёт ответа
    return not _proved(conn, revision, uid, changeset)


def mark_elsewhere(conn, revision, uid) -> None:
    """Решение «не с ваших компьютеров» — строка none, why elsewhere (check() читает её)."""
    conn.execute("INSERT INTO revision_signature (revision, person, role, why) VALUES (%s, %s, 'none', 'elsewhere') "
                 "ON CONFLICT (revision, person, role) DO UPDATE SET why = 'elsewhere'", (revision, uid))


def is_elsewhere(conn, revision) -> bool:
    return conn.execute("SELECT 1 FROM revision_signature WHERE revision = %s AND role = 'none' "
                        "AND why = 'elsewhere'", (revision,)).fetchone() is not None


def clear_elsewhere(conn, revision) -> None:
    """Текст снова мой: строка none остаётся «без подписи», если подписи нет; иначе уходит."""
    conn.execute("DELETE FROM revision_signature WHERE revision = %s AND role = 'none' AND why = 'elsewhere' "
                 "AND EXISTS (SELECT 1 FROM revision_signature s WHERE s.revision = %s AND s.role <> 'none')",
                 (revision, revision))
    conn.execute("UPDATE revision_signature SET why = NULL WHERE revision = %s AND role = 'none' "
                 "AND why = 'elsewhere'", (revision,))


def reclaim(conn) -> int:
    """Обратный ход: пришёл computer, «Да» на «Ноутбук ваш?» или запоздавшая строка sent — credit.writer снова мой
    агент, why пустеет, текст снова в «Моих». changeset.agent не меняется (его закрывает триггер)."""
    from .catalyst import credits

    n = 0
    for rev, uid, changeset in conn.execute(
            "SELECT s.revision, s.person, r.changeset_id FROM revision_signature s JOIN atom_revision r "
            "ON r.id = s.revision WHERE s.role = 'none' AND s.why = 'elsewhere'").fetchall():
        if not _proved(conn, rev, uid, changeset):
            continue
        own = conn.execute("SELECT agent FROM person WHERE uid = %s AND agent IS NOT NULL", (uid,)).fetchone()
        if own is not None:
            credit = _credit(conn, rev)
            if credit:                                  # a text under my former uid (person_was) names me as I am now
                person = {**credit["person"], "uid": str(uid)} if credit.get("person") else None
                credits.save(conn, rev, {**credit, "writer": own[0], "person": person})
        clear_elsewhere(conn, rev)
        n += 1
    return n
