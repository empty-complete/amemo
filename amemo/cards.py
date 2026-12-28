"""Карточка документа (спецификация литературы, главы 4 и 5): запись вида document с блоком bib.

is_card — запись карточка; label — название по правилу 5.5; keys — ключи card_key в приведённом виде (4.3);
patch — заплатка машины по полям с правилами происхождения 5.4; holder — держатель файла для цитаты (5.9);
own_file — имя файла собственного источника; present — его версия сейчас (6.6). Правило 6: у полученного тела
(received) ничего не дописывается.
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
import uuid
from functools import lru_cache
from importlib.resources import files
from pathlib import PurePosixPath, PureWindowsPath

import yaml

from . import visibility

RETIRED = ("rejected", "deprecated", "superseded")


# the own card of a pair (version_pair vp); joined into another one it is that card now (documents-pages-5): the card
# that stays took the file with its sources
MINE = ("coalesce((SELECT l.dst_atom FROM link l JOIN atom j ON j.id = l.src_atom AND j.status = 'superseded' "
        "WHERE l.src_atom = vp.mine AND l.rel = 'merged_into' AND l.retired_at IS NULL "
        "ORDER BY l.created_at DESC LIMIT 1), vp.mine)")


def current_sql(atom: str) -> str:
    """SQL: the id of the current revision of the record {atom}, by the index (atom_id, n): the choice of the view
    atom_current, which a join reads whole."""
    return (f"(SELECT cu.id FROM atom_revision cu WHERE cu.atom_id = {atom} AND cu.review_state <> 'declined' "
            "ORDER BY (cu.review_state = 'pending'), cu.n DESC LIMIT 1)")


# SQL: a current record of the kind document or edition holds the file o as its own source, without a quote
HOLDER = ("SELECT 1 FROM source hs JOIN atom_revision hr ON hr.id = hs.atom_revision_id JOIN atom ha "
          "ON ha.id = hr.atom_id WHERE hs.object_id = o.id AND hs.quote IS NULL AND ha.kind IN ('document', 'edition') "
          f"AND ha.status <> ALL(%(retired)s) AND hr.id = {current_sql('ha.id')}")


def or_joined(column: str, card: str) -> str:
    """SQL: column names the card or a card joined into it. A merge leaves the rows of Zotero with the card they came
    to, so that an undone merge finds them again; one step is enough, a merge leads the earlier links on. An array and
    not OR: the index of the column is used for every card of the list (read-20 files-2)."""
    return (f"{column} = ANY(ARRAY(SELECT {card} UNION ALL SELECT oj.src_atom FROM link oj "
            f"WHERE oj.rel = 'merged_into' AND oj.dst_atom = {card} AND oj.retired_at IS NULL))")


def not_copy(alias: str = "a", source: str | None = "s") -> str:
    """SQL: the card {alias} is not the cloud copy of a live own card that holds the same file (read-5 pages-2).
    Publishing a record with its card (publish_copy) or «Ещё файл» leaves two cards on one file; the own card is the
    holder for every crystal — sync_ids.held translates it on sending. A copy with its own changes (different) counts.
    source None — whatever the own card holds, when this call may read it and it still lies at home: the list of
    documents, where a card may have no file."""
    from .versions import view

    retired = ", ".join(f"'{r}'" for r in RETIRED)
    same = (f" AND EXISTS (SELECT 1 FROM atom_current mr JOIN source ms ON ms.atom_revision_id = mr.id "
            f"WHERE mr.atom_id = m.id AND ms.object_id = {source}.object_id AND ms.quote IS NULL)" if source
            else f" AND {visibility.sql('m')} AND {view._home('m')}")
    return (f"NOT EXISTS (SELECT 1 FROM version_pair vp JOIN atom m ON m.id = {MINE} "
            f"WHERE vp.cloud = {alias}.id AND vp.different IS NULL AND m.status <> ALL(ARRAY[{retired}]){same})")


BIB_FIELDS = ("bib", "bib_en", "bib_by")
SERVICE = ("zotero", "import", "service")       # доверенные машины: Zotero, файл ссылок, ответ сети после «Верно»
RANKS = {**{o: 1 for o in SERVICE}, "agent": 2, "pattern": 3, "file": 4}


@lru_cache(maxsize=1)
def types() -> list[dict]:
    """Семнадцать простых типов (packs/core/bib/types.yaml)."""
    text = files("amemo").joinpath("packs/core/bib/types.yaml").read_text(encoding="utf-8")
    return yaml.safe_load(text)["types"]


def designated() -> frozenset[str]:
    """Типы CSL с обозначением: стандарт, закон, патент."""
    return frozenset(t["csl"] for t in types() if t.get("designation"))


_TAG = re.compile(r"^(?![^\s:]+:).+$")                   # the rule of tags in the model (amemo_v1.yaml)


def tag(value) -> str | None:
    """A tag from another program as the record keeps it (cards-zotero-3): trimmed, without a leading «#», a «:» in
    its first word as «/» («status:read» → «status/read»); one the rule still refuses — None."""
    text = str(value or "").strip().lstrip("#").strip()
    text = re.sub(r"^\S+", lambda m: m.group(0).replace(":", "/"), text)
    return text if text and _TAG.match(text) else None


def is_card(kind: str | None, payload: dict | None) -> bool:
    """Запись вида document с блоком bib."""
    return kind == "document" and isinstance(payload, dict) and isinstance(payload.get("bib"), dict)


def _text(value) -> str:
    return " ".join(str(value).split()) if isinstance(value, (str, int, float)) else ""


def _stem(name: str | None) -> str:
    if not name:
        return ""
    base = PureWindowsPath(name).name if "\\" in name else PurePosixPath(name).name
    return base.rsplit(".", 1)[0] if "." in base.strip(".") else base


def language(bib: dict) -> str:
    """Слот языка карточки — только слот LangString (lang.LANGS): первые две буквы bib.language, когда это ru или en;
    другой язык (de, fr, zh) — ru у кириллического названия, en у остальных; без языка — ru. bib.language при этом
    остаётся как был: он нужен ссылке."""
    from .lang import LANGS
    given = _text(bib.get("language"))
    lang = given.lower()[:2]
    if lang in LANGS or not given:
        return lang or "ru"
    return "ru" if re.search(r"[А-Яа-яЁё]", _text(bib.get("title"))) else "en"


def label(bib: dict, bib_en: dict | None = None, file_name: str | None = None) -> dict[str, str]:
    """Название по правилу 5.5: у типа с обозначением — «обозначение название», иначе название, без названия — имя
    файла без расширения. bib_en.title даёт слот en."""
    def one(block: dict) -> str:
        title = _text(block.get("title"))
        if (bib.get("type") or "document") in designated():
            return " ".join(x for x in (_text(block.get("number")), title) if x)
        return title
    out: dict[str, str] = {}
    main = one(bib) or _stem(file_name)
    if main:
        out[language(bib)] = main
    if isinstance(bib_en, dict) and _text(bib_en.get("title")):
        out["en"] = one({**bib_en, "number": bib_en.get("number") or bib.get("number")})
    return out


def named(payload: dict, old: dict | None, file_name: str | None = None) -> dict:
    """Тело карточки с названием по правилу 5.5; old — тело, от которого начата ревизия. Карточка, у которой title не
    было и нет, держит имя, которое ей дал человек, а не имя файла (4.7; cards-page-4)."""
    was = (old or {}).get("bib")
    name = label(payload["bib"], payload.get("bib_en"), file_name)
    if not name or (old and not payload["bib"].get("title") and not (isinstance(was, dict) and was.get("title"))):
        return payload
    return {**payload, "label": name}


def titled(payload: dict, old: dict) -> dict:
    """Имя, которое человек набрал над карточкой, уходит в её title: label собирает служба (named), и набранное без
    этого пропало бы. Только слот, у которого title в этой же правке не трогали; обозначение остаётся своим полем."""
    was, name, before = old.get("bib"), payload.get("label"), old.get("label")
    if not (isinstance(was, dict) and isinstance(name, dict) and isinstance(before, dict)):
        return payload
    bib, latin = payload["bib"], payload.get("bib_en") or {}
    main = language(bib)
    blocks = [("bib", main, bib, was), ("bib_en", "en", latin, old.get("bib_en") or {})]
    if main == "en":
        blocks.pop(0 if _text(latin.get("title")) else 1)       # слот en один: его даёт bib_en, если он есть (label)
    out = dict(payload)
    for key, slot, block, prior in blocks:
        typed = _text(name.get(slot))
        if not typed or typed == _text(before.get(slot)) or _text(block.get("title")) != _text(prior.get("title")):
            continue
        if (bib.get("type") or "document") in designated():
            # обозначение могли сменить в той же правке: в набранном имени стоит ещё прежнее
            numbers = (_text(a.get("number") or b.get("number")) for a, b in ((block, bib), (prior, was)))
            number = next((n for n in numbers if n and (typed + " ").startswith(n + " ")), "")
            typed = typed[len(number):].strip()
        out[key] = {k: v for k, v in block.items() if k != "title"} | ({"title": typed} if typed else {})
    return out


# --- происхождение ---

def rank(origin: str | None) -> int:
    """Порядок происхождения: 0 — человек, 1 — Zotero, импорт, сеть, 2 — агент, 3 — образец, 4 — файл."""
    if isinstance(origin, str) and origin.startswith("person:"):
        return 0
    return RANKS.get(origin or "", 5)


def trusted(origin: str | None) -> bool:
    return rank(origin) <= 1


def patch(bib: dict, by: dict, changes: dict, origin: str, *, verified: bool = False) -> tuple[dict, dict, dict]:
    """Заплатка машины (5.4): (новый bib, новый bib_by, предложения {поле: {value, origin}}).
    1 — пустое поле заполняется; 2 — значение заменяется, только если происхождение выше; 3 — поле человека не
    заменяется никогда; 4 — у проверенной карточки ничего не меняется; 5 — поля вне заплатки не трогаются.
    Отличие, которое не записано, становится предложением."""
    bib, by, offers = dict(bib), dict(by), {}
    for name, value in changes.items():
        if bib.get(name) == value:
            continue
        empty = bib.get(name) in (None, "", [], {})
        if name == "citation-key" and not empty:
            continue                    # a label a card has is never changed by a machine (8.3), nor offered
        older = by.get(name)
        if not verified and (empty or (rank(older) != 0 and rank(origin) < rank(older))):
            bib[name], by[name] = value, origin
        else:
            offers[name] = {"value": value, "origin": origin}
    return bib, by, offers


def written_by(old_bib: dict | None, old_by: dict | None, bib: dict, agent: str) -> dict:
    """bib_by новой ревизии, которую пишет человек: изменённое и новое поле — его; прежнее — с прежним происхождением.
    Из тела bib_by не берётся (4.1)."""
    old_bib, old_by = old_bib or {}, old_by or {}
    return {name: (old_by[name] if name in old_by and old_bib.get(name) == value else agent)
            for name, value in bib.items()}


def as_saved(payload: dict, old: dict, agent: str, file_name: str | None = None) -> dict:
    """Правка карточки, как её запишет сервер (check._card_body), в виде для отправки: записи person: и название
    ставит служба, а в ключ версии входят и они. Копия шлёт и подписывает уже это тело: подпись человека покрывает
    записанный текст (10.4). old — текст основы на сервере, agent — имя человека там."""
    was = old.get("bib") if isinstance(old.get("bib"), dict) else None
    by = old.get("bib_by") if isinstance(old.get("bib_by"), dict) else None
    payload = titled(payload, old)
    return wire(named({**payload, "bib_by": written_by(was, by, payload["bib"], agent)}, old, file_name))


# --- ключи ---

_LOOK = str.maketrans("АВЕКМНОРСТХаеорсухIі", "ABEKMHOPCTXaeopcyxII")      # похожие буквы двух алфавитов


def _fold(text: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text).translate(_LOOK)).strip().upper()


def doi(value) -> str | None:
    text = _text(value).lower()
    text = re.sub(r"^(https?://(dx\.)?doi\.org/|doi:\s*)", "", text)
    return text if text.startswith("10.") and "/" in text else None


def isbn13(value) -> str | None:
    digits = re.sub(r"[^0-9Xx]", "", _text(value)).upper()
    if len(digits) == 10 and digits[:9].isdigit():
        core = "978" + digits[:9]
    elif len(digits) == 13 and digits.isdigit():
        core = digits[:12]
    else:
        return None
    check = (10 - sum(int(d) * (1 if i % 2 == 0 else 3) for i, d in enumerate(core)) % 10) % 10
    return core + str(check)


def arxiv(value) -> str | None:
    text = re.sub(r"^(arxiv:\s*|https?://arxiv\.org/abs/)", "", _text(value), flags=re.I)
    m = re.fullmatch(r"(\d{4}\.\d{4,5}|[a-z\-]+(\.[A-Z]{2})?/\d{7})(v\d+)?", text)
    return m.group(1) if m else None


def _first_family(bib: dict) -> str:
    for who in bib.get("author") or bib.get("editor") or []:
        if isinstance(who, dict):
            name = _text(who.get("family") or who.get("literal"))
            if name:
                return name.split()[0].lower()
    return ""


def _year(bib: dict) -> str:
    issued = bib.get("issued")
    if isinstance(issued, dict):
        parts = issued.get("date-parts") or []
        if isinstance(parts, list) and parts and isinstance(parts[0], list) and parts[0]:   # a wrong shape: raw
            return str(parts[0][0])
        return _text(issued.get("raw"))[:4]
    return _text(issued)[:4]


def keys(bib: dict, by: dict | None = None) -> list[tuple[str, str, str | None, bool]]:
    """Ключи card_key: (kind, value, origin, trusted) в приведённом виде (4.3)."""
    by = by or {}
    out: list[tuple[str, str, str | None, bool]] = []

    def add(kind, value, field):
        if value:
            out.append((kind, value, by.get(field), trusted(by.get(field))))
    add("doi", doi(bib.get("DOI")), "DOI")
    for raw in (bib.get("ISBN") if isinstance(bib.get("ISBN"), list) else [bib.get("ISBN")]):
        add("isbn", isbn13(raw), "ISBN")
    add("arxiv", arxiv(bib.get("arxiv")) or (arxiv(bib.get("number")) if bib.get("type") == "article" else None),
        "arxiv")
    kind = bib.get("type") or "document"
    number = _text(bib.get("number"))
    if number and kind == "patent":
        add("patent", re.sub(r"\s+", "", _fold(" ".join(x for x in (_text(bib.get("authority")), number) if x))),
            "number")
    elif number and kind in designated():
        add("number", _fold(number), "number")
    title = _text(bib.get("title")).lower()
    if title:
        key = "|".join((title, _year(bib), _first_family(bib)))
        # a btree row holds about 2.7 KB: a very long title is kept by its hash (read-8 import-second-3)
        add("title", key if len(key) <= 500 else "sha256:" + hashlib.sha256(key.encode("utf-8")).hexdigest(),
            "title")
    seen, unique = set(), []
    for k in out:
        if (k[0], k[1]) not in seen:
            seen.add((k[0], k[1]))
            unique.append(k)
    return unique


def query_keys(query: str) -> list[tuple[str, str]]:
    """Ключи card_key, которым может быть равен запрос поиска: DOI, ISBN, arXiv, обозначение, патент (без названия)."""
    text = _text(query)
    if not text or len(text) > 200:
        return []
    out = [("doi", doi(text)), ("isbn", isbn13(text)), ("arxiv", arxiv(text))]
    if any(ch.isdigit() for ch in text):
        out += [("number", _fold(text)), ("patent", re.sub(r"\s+", "", _fold(text)))]
    return list(dict.fromkeys((k, v) for k, v in out if v))


def refresh_keys(conn, atom_id: uuid.UUID, kind: str | None, payload: dict | None) -> None:
    """card_key записи заново из её текущей ревизии (выведено, строится в любой момент, 4.6)."""
    conn.execute("DELETE FROM card_key WHERE atom_id = %s", (atom_id,))
    if not is_card(kind, payload):
        return
    for k, value, origin, trust in keys(payload["bib"], payload.get("bib_by") or {}):
        conn.execute("INSERT INTO card_key (atom_id, kind, value, origin, trusted) VALUES (%s, %s, %s, %s, %s) "
                     "ON CONFLICT DO NOTHING", (atom_id, k, value, origin, trust))


# --- вид для отправки (10.3) ---

# поля bib, которые уходят в облачный кристалл и в подборку выбранных записей; остальные (abstract, note, keyword,
# accessed, citation-key, поля архива и шифра, другие адреса) остаются дома
WIRE_FIELDS = ("type", "title", "title-short", "author", "editor", "translator", "container-title",
               "collection-title", "volume", "issue", "page", "number-of-pages", "number-of-volumes", "edition",
               "issued", "publisher", "publisher-place", "number", "authority", "genre", "status", "event-title",
               "event-place", "DOI", "ISBN", "ISSN", "language")
# имена узлов, которые не открыты всем: этот компьютер, его сеть, домены внутренних сетей
_PRIVATE_SUFFIXES = (".local", ".localhost", ".lan", ".home", ".internal", ".intranet", ".corp", ".private", ".arpa")


def open_url(value) -> str | None:
    """URL, который может уйти: http или https, открытое имя узла, без имени пользователя, запроса и якоря."""
    import ipaddress
    from urllib.parse import urlsplit
    if not isinstance(value, str) or not value.strip() or any(ch.isspace() for ch in value.strip()):
        return None
    try:
        parts = urlsplit(value.strip())
        host = (parts.hostname or "").rstrip(".").lower()
        parts.port                                          # noqa: B018 — неверный порт — ValueError
    except ValueError:
        return None
    if parts.scheme.lower() not in ("http", "https") or not host or parts.username is not None \
            or parts.password is not None or parts.query or parts.fragment or "@" in parts.netloc:
        return None
    try:
        address = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        if "." not in host or host == "localhost" or host.endswith(_PRIVATE_SUFFIXES):
            return None
    else:
        if not address.is_global:
            return None
    return value.strip()


def _wire_block(block) -> dict | None:
    if not isinstance(block, dict):
        return None
    out = {k: block[k] for k in WIRE_FIELDS if k in block}
    url = open_url(block.get("URL"))
    if url:
        out["URL"] = url
    return out


def wire(payload: dict) -> dict:
    """Тело карточки в виде для отправки (10.3): bib и bib_en — по постоянному списку полей, URL — только открытый;
    из bib_by — только записи person:<uid> о полях, которые уходят. Тело не карточки — как есть. Одна функция для
    обмена, подборки, предпросмотра и ключа версии: уходит ровно то, что показано и подписано."""
    if not is_card(payload.get("kind"), payload):
        return payload
    out = dict(payload)
    out["bib"] = _wire_block(payload["bib"])
    sent = set(out["bib"])
    if "bib_en" in payload:
        en = _wire_block(payload.get("bib_en"))
        if en:
            out["bib_en"] = en
            sent |= set(en)
        else:
            out.pop("bib_en")
    if "bib_by" in payload:
        by = {k: v for k, v in (payload.get("bib_by") or {}).items()
              if k in sent and isinstance(v, str) and v.startswith("person:")} \
            if isinstance(payload.get("bib_by"), dict) else {}
        if by:
            out["bib_by"] = by
        else:
            out.pop("bib_by")
    return out


# имя поля блока bib_en в списках home и home_removed: bib_en.<поле>; поле bib — просто своим именем
_EN = "bib_en."


def _home_block(block) -> dict:
    """Поля блока, которых wire не отправляет: вне WIRE_FIELDS и закрытый URL."""
    return {k: v for k, v in block.items() if k not in WIRE_FIELDS and not (k == "URL" and open_url(v))} \
        if isinstance(block, dict) else {}


def home(payload: dict | None) -> list[str]:
    """Имена полей карточки, которые не покидают компьютер (10.3); только имена, значений здесь нет."""
    payload = payload if isinstance(payload, dict) else {}
    if not is_card(payload.get("kind"), payload):
        return []
    return sorted(_home_block(payload["bib"])) + [_EN + k for k in sorted(_home_block(payload.get("bib_en")))]


def home_names(value) -> bool:
    """Присланный список home_removed: имена полей, не больше, чем полей у карточки."""
    return isinstance(value, list) and len(value) <= 100 \
        and all(isinstance(name, str) and 0 < len(name) <= 100 for name in value)


def home_gone(names, payload: dict) -> list[str]:
    """Те из полей дома names (home), которых в тексте payload нет. Из правки человека такие имена уходят списком
    home_removed: он их убрал, и сервер убирает ровно их."""
    return [name for name in names if _value(payload, name) in (None, "", [], {})]


def home_lost(base: dict | None, sent: dict) -> list[str]:
    """Поля дома текста base, которых нет в присланной карточке sent: сервер без отметки card_home стёр бы их. Без
    ключа цитаты: его держит cite_key, и сервер любой версии возвращает его сам (citekeys.fill)."""
    return [name for name in home_gone(home(base), sent) if name != "citation-key"]


def _value(payload: dict | None, name: str):
    """Значение поля по имени списков home и home_removed."""
    block = (payload or {}).get("bib_en" if name.startswith(_EN) else "bib")
    return block.get(name.removeprefix(_EN)) if isinstance(block, dict) else None


def home_same(base: dict | None, payload: dict, names) -> bool:
    """У полей names в payload те же значения, что в тексте base."""
    return all(_value(base, name) == _value(payload, name) for name in names)


def filled(base: dict | None, sent: dict, removed=()) -> dict:
    """Тело sent, пришедшее из копии, с полями дома текста base, от которого начата правка (10.3): копия их не шлёт,
    и молчание о поле — не удаление. removed — имена, которые человек убрал сам (home_removed). Поле, которое sent
    несёт, берётся как есть. Отправляемая часть не меняется: wire(filled(base, sent)) == wire(sent), поэтому подпись
    правки остаётся верной."""
    base = base if isinstance(base, dict) else {}
    if not (is_card(base.get("kind"), base) and is_card(sent.get("kind"), sent)):
        return sent
    out, dropped = dict(sent), set(removed)
    for block, prefix in (("bib", ""), ("bib_en", _EN)):
        theirs = sent.get(block) if isinstance(sent.get(block), dict) else {}
        kept = {k: v for k, v in _home_block(base.get(block)).items() if k not in theirs and prefix + k not in dropped}
        if kept:
            out[block] = {**theirs, **kept}
    own_by = base.get("bib_by") if isinstance(base.get("bib_by"), dict) else {}
    by = dict(sent["bib_by"]) if isinstance(sent.get("bib_by"), dict) else {}
    leaves = {*(_wire_block(out["bib"]) or {}), *(_wire_block(out.get("bib_en")) or {})}
    for name, who in own_by.items():
        now, was = ([body[b].get(name) if isinstance(body.get(b), dict) else None for b in ("bib", "bib_en")]
                    for body in (out, base))
        # запись person: об отправляемом поле решает сама правка: добавленная здесь, она вошла бы в ключ версии
        if name not in by and now == was != [None, None] and not (name in leaves and str(who).startswith("person:")):
            by[name] = who
    if by:
        out["bib_by"] = by
    return out


def with_own(base: dict, body: dict, names) -> dict:
    """Тело body, пришедшее с сервера, с полями дома names текста base, которые есть только в этой копии: сервер о них
    не знает. Поле, которое body несёт, берётся как есть. Отправляемая часть не меняется, как у filled."""
    out = dict(body)
    by = dict(body["bib_by"]) if isinstance(body.get("bib_by"), dict) else {}
    own_by = base.get("bib_by") if isinstance(base.get("bib_by"), dict) else {}
    for name in names:
        block, field = "bib_en" if name.startswith(_EN) else "bib", name.removeprefix(_EN)
        theirs = out.get(block) if isinstance(out.get(block), dict) else {}
        value = _value(base, name)
        if field in theirs or value in (None, "", [], {}):
            continue
        out[block] = {**theirs, field: value}
        if field in own_by:
            by.setdefault(field, own_by[field])
    return {**out, "bib_by": by} if by else out


def without(payload: dict, names) -> dict:
    """Обратное with_own: тело без полей дома names и без записей об их происхождении."""
    out = dict(payload)
    fields = {name.removeprefix(_EN) for name in names}
    for name in names:
        block, field = "bib_en" if name.startswith(_EN) else "bib", name.removeprefix(_EN)
        if isinstance(out.get(block), dict) and field in out[block]:
            out[block] = {k: v for k, v in out[block].items() if k != field}
            if block == "bib_en" and not out[block]:
                out.pop(block)
    if fields and isinstance(out.get("bib_by"), dict):
        left = {k: v for k, v in out["bib_by"].items() if k not in fields or k in (out.get("bib") or {})
                or k in (out.get("bib_en") or {})}
        out.pop("bib_by")
        if left:
            out["bib_by"] = left
    return out


def keep_home(own: dict, taken: dict) -> dict:
    """Тело taken (облачная карточка, взятая в свою) с полями своей карточки, которых wire не отправляет: аннотация,
    заметка, ключевые слова, дата визита, ключ цитаты, закрытый URL (export-lists-0). Поля из WIRE_FIELDS и
    открытый URL — как у taken; их происхождение — taken, у неизменённого поля — своё."""
    if not (is_card(own.get("kind"), own) and is_card(taken.get("kind"), taken)):
        return taken
    out = dict(taken)
    own_by = own.get("bib_by") if isinstance(own.get("bib_by"), dict) else {}
    by = {}
    for name in ("bib", "bib_en"):
        mine = own.get(name) if isinstance(own.get(name), dict) else {}
        theirs = taken.get(name) if isinstance(taken.get(name), dict) else {}
        block = _home_block(mine)
        block.update(_wire_block(theirs) or {})
        if name == "bib" or block:
            out[name] = block
        else:
            out.pop(name, None)
        for k in block:
            if k in mine and mine[k] == block[k] and k in own_by:
                by[k] = own_by[k]
    taken_by = taken.get("bib_by") if isinstance(taken.get("bib_by"), dict) else {}
    by.update({k: v for k, v in taken_by.items() if k in (out.get("bib") or {}) or k in (out.get("bib_en") or {})})
    if by:
        out["bib_by"] = by
    else:
        out.pop("bib_by", None)
    return out


# --- роль ревизии (10.4, пункт 7) ---

MACHINE = ("file", "pattern", "import", "service", "zotero")      # роль sender: ни одно поле не писал человек


def origin(conn, revision_id: uuid.UUID) -> str | None:
    """Роль ревизии карточки по происхождению полей, которые она меняет относительно прежней ревизии: author —
    хотя бы одно поле от person:<uid> или человек правил поле вне bib; agent — ни одного от человека, хотя бы одно
    от агента или Каталиста; sender — только file, pattern, import, service, zotero. Роль из тела не берётся.
    Не карточка — None."""
    row = conn.execute("SELECT r.atom_id, r.n, r.payload, a.kind, cs.agent FROM atom_revision r "
                       "JOIN atom a ON a.id = r.atom_id JOIN changeset cs ON cs.id = r.changeset_id "
                       "WHERE r.id = %s", (revision_id,)).fetchone()
    if row is None or not is_card(row[3], row[2]):
        return None
    atom_id, n, payload, _kind, agent = row
    before = conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n < %s ORDER BY n DESC LIMIT 1",
                          (atom_id, n)).fetchone()
    old = before[0] if before and isinstance(before[0], dict) else {}
    by = payload.get("bib_by") if isinstance(payload.get("bib_by"), dict) else {}
    origins = []
    for block in ("bib", "bib_en"):
        new_b = payload.get(block) if isinstance(payload.get(block), dict) else {}
        old_b = old.get(block) if isinstance(old.get(block), dict) else {}
        origins += [by.get(k) for k in set(new_b) | set(old_b) if new_b.get(k) != old_b.get(k)]
    outside = {k for k in set(payload) | set(old)
               if k not in ("bib", "bib_en", "bib_by", "label") and payload.get(k) != old.get(k)}
    if any(isinstance(o, str) and o.startswith("person:") for o in origins) \
            or (outside and isinstance(agent, str) and agent.startswith("person:")):
        return "author"
    if any(o not in MACHINE for o in origins) or outside:
        return "agent"
    return "sender"


# --- тишина (5.7) ---

# Карточки, которых не цитирует ни одна текущая запись: у них нет вектора (5.7, «Векторы»). Цитирует — текущая
# ревизия другой записи держит карточку держателем (source.edition_id) или цитирует (с цитатой) файл, который
# карточка называет своим источником. Запрос без связи с внешней строкой: база считает его один раз за запрос.
QUIET_SQL = (
    "SELECT qa.id FROM atom qa JOIN atom_current qr ON qr.atom_id = qa.id "
    "WHERE qa.kind = 'document' AND qr.payload ? 'bib' "
    "AND qa.id NOT IN (SELECT qs.edition_id FROM source qs JOIN atom_current qc ON qc.id = qs.atom_revision_id "
    "WHERE qs.edition_id IS NOT NULL AND qc.atom_id <> qs.edition_id) "
    "AND NOT EXISTS (SELECT 1 FROM source qo JOIN source qs ON qs.object_id = qo.object_id AND qs.quote IS NOT NULL "
    "JOIN atom_revision qc ON qc.id = qs.atom_revision_id AND qc.atom_id <> qa.id "
    "WHERE qo.atom_revision_id = qr.id AND qo.quote IS NULL "
    "AND qc.id = (SELECT cc.id FROM atom_current cc WHERE cc.atom_id = qc.atom_id))")


# --- держатель файла ---

def _pages(value) -> tuple[int, int] | None:
    m = re.fullmatch(r"\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*", _text(value))
    if not m:
        return None
    lo = int(m.group(1))
    return lo, int(m.group(2) or lo)


def holder(conn, object_id: uuid.UUID, version: int, page: int | None = None) -> str | None:
    """Держатель файла для цитаты (5.9), первое подходящее: карточка с диапазоном part, в который попадает страница;
    текущая запись вида edition (или со строкой edition), которая цитирует объект, — сначала ту же версию, потом
    любую; единственная текущая карточка всего файла. Два кандидата на одном шаге — None."""
    retired = list(RETIRED)
    cards = conn.execute(
        "SELECT DISTINCT a.id, r.payload FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
        "JOIN atom a ON a.id = r.atom_id WHERE a.kind = 'document' AND r.payload ? 'bib' "
        "AND a.status <> ALL(%s) AND s.object_id = %s AND s.quote IS NULL AND " + not_copy(),
        (retired, object_id)).fetchall()
    if page is not None:
        inside = []
        for atom_id, payload in cards:
            for src in payload.get("sources") or []:
                for sel in src.get("selectors") or []:
                    span = _pages(sel.get("value")) if sel.get("type") == "part" else None
                    if span and span[0] <= page <= span[1] and str(src.get("object", "")).endswith(str(object_id)):
                        inside.append(atom_id)
        if len(set(inside)) > 1:
            return None
        if inside:
            return f"atm:{inside[0]}"
    for same in (True, False):
        rows = conn.execute(
            "SELECT DISTINCT a.id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
            "JOIN atom a ON a.id = r.atom_id WHERE (a.kind = 'edition' OR EXISTS (SELECT 1 FROM edition ed "
            "WHERE ed.atom_id = a.id)) AND a.status <> ALL(%s) AND s.object_id = %s"
            + (" AND s.object_version = %s" if same else ""),
            (retired, object_id, version) if same else (retired, object_id)).fetchall()
        if len(rows) > 1:
            return None
        if rows:
            return f"atm:{rows[0][0]}"
    # a card of some pages (part) answers for those pages only: the rest of the file is the card of the whole file, and
    # with no such card a quote of an unknown page still gets the only card there is
    whole = [atom_id for atom_id, payload in cards if part_of(payload, object_id) is None]
    if not whole and page is None:
        whole = [atom_id for atom_id, _ in cards]
    return f"atm:{whole[0]}" if len(whole) == 1 else None


def part_of(payload: dict, object_id) -> tuple[int, int] | None:
    """Диапазон страниц файла object_id в собственном источнике карточки (селектор part, 6.10) или None."""
    for src in payload.get("sources") or []:
        if src.get("quote") or not str(src.get("object", "")).endswith(str(object_id)):
            continue
        for sel in src.get("selectors") or []:
            if sel.get("type") == "part" and (span := _pages(sel.get("value"))):
                return span
    return None


def file_cards(conn, object_id: uuid.UUID) -> list[dict]:
    """Текущие карточки, которые держат файл своим источником без цитаты: id, диапазон part (строка «120-131» или
    None) и payload — для «Страницы» блока файла и карточки черновика «В запись» (lit-19)."""
    rows = conn.execute(
        "SELECT DISTINCT a.id, r.payload FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
        "JOIN atom a ON a.id = r.atom_id WHERE a.kind = 'document' AND r.payload ? 'bib' "
        "AND a.status <> ALL(%s) AND s.object_id = %s AND s.quote IS NULL AND " + not_copy() + " ORDER BY a.id",
        (list(RETIRED), object_id)).fetchall()
    out = []
    for atom_id, payload in rows:
        span = part_of(payload, object_id)
        out.append({"id": f"atm:{atom_id}", "part": f"{span[0]}-{span[1]}" if span else None, "payload": payload})
    return out


# --- печатная страница и короткая ссылка (7.2, 7.1) ---

def pdf_labels(file) -> list[str] | None:
    """Подписи страниц PDF (Page.get_label в PyMuPDF) по порядку; у PDF без подписей, у битого или чужого файла —
    None."""
    try:
        import pymupdf
        with pymupdf.open(file) as doc:
            if not doc.is_pdf or not doc.get_page_labels():
                return None
            return [page.get_label() or "" for page in doc]
    except Exception:                                   # noqa: BLE001 — подписи необязательны
        return None


def printed(page: int, labels: list[str] | None, bib: dict | None, span: tuple[int, int] | None,
            total: int | None) -> str | None:
    """Печатная страница для страницы файла page (7.2): подпись страницы PDF; иначе первое число поля page
    карточки плюс сдвиг, когда диапазон карточки сходится с числом страниц файла (у карточки диапазона part — с
    числом страниц диапазона); иначе None."""
    if labels and 0 < page <= len(labels) and labels[page - 1].strip():
        return labels[page - 1].strip()
    pages = _pages((bib or {}).get("page"))
    if pages is None:
        return None
    first, count = (span[0], span[1] - span[0] + 1) if span else (1, total)
    if count and pages[1] - pages[0] + 1 == count and first <= page < first + count:
        return str(pages[0] + page - first)
    return None


def short(bib: dict, lang: str = "ru", printed_page: str | None = None, file_page: int | None = None) -> str:
    """Короткая ссылка источника на записи: «Иванов, 2020, с. 12» / "Ivanov, 2020, p. 12" (7.1, docs.short)."""
    who = ""
    for one in bib.get("author") or bib.get("editor") or []:
        if isinstance(one, dict) and (who := _text(one.get("family") or one.get("literal")).strip()):
            break
    head = who or _text(bib.get("title-short") or bib.get("title")).strip()
    year = _year(bib)
    page = ""
    if printed_page:
        page = ("с. " if lang == "ru" else "p. ") + printed_page
    elif file_page:
        page = ("стр. файла " if lang == "ru" else "file page ") + str(file_page)
    return ", ".join(x for x in (head, year, page) if x)


# --- собственный источник ---

def present_sql(obj: str, n: str) -> str:
    """SQL: the version that stands for the file {obj} in a card whose own source names version {n}. The source of a
    card says «this is my file», so it goes on with a file changed at its place: the last version, or the earlier one
    put back at the path the last one had, while that one is nowhere else (the rows of moved.put_back; whether the file
    answers is for its state). A quote keeps the version it was taken from. The file of a cloud crystal (pulled) and
    every file of a server keep the version the card names: its members see that one."""
    return (
        "(CASE WHEN EXISTS (SELECT 1 FROM meta WHERE key = 'team') "
        f"OR EXISTS (SELECT 1 FROM sync_object ps WHERE ps.object_id = {obj} AND ps.origin = 'pulled') THEN {n} "
        "ELSE coalesce((SELECT coalesce((SELECT max(pb.n) FROM object_place pb JOIN object_place pg "
        "ON pg.object_id = pb.object_id AND pg.key = pb.key AND pg.kind = 'path' AND pg.gone_at IS NOT NULL "
        "WHERE pb.object_id = pv.object_id AND pb.n < pv.n AND pg.n = pv.n AND pb.kind = 'path' AND pb.gone_at IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM object_place pl WHERE pl.object_id = pv.object_id AND pl.n = pv.n "
        "AND pl.kind <> 'url' AND pl.gone_at IS NULL) "
        "AND NOT EXISTS (SELECT 1 FROM object_copy pc WHERE pc.digest = pv.digest) "
        "AND NOT EXISTS (SELECT 1 FROM object_held ph WHERE ph.digest = pv.digest)), pv.n) "
        f"FROM object_version pv WHERE pv.object_id = {obj} AND pv.digest IS NOT NULL "
        f"ORDER BY pv.n DESC LIMIT 1), {n}) END)")


def present(conn, object_id, n: int | None) -> tuple[int | None, str | None]:
    """(версия, отпечаток) файла, который карточка называет своим версией n, сейчас (present_sql); нет такой версии —
    (None, None)."""
    row = conn.execute(
        "SELECT v.n, v.digest FROM object_version v WHERE v.object_id = %(o)s::uuid AND v.n = "
        + present_sql("%(o)s::uuid", "%(n)s::integer"), {"o": object_id, "n": n}).fetchone()
    return row if row is not None else (None, None)


def file_names(conn, bodies: list[dict]) -> dict[str, tuple]:
    """{id файла: (имя,)} для собственных источников многих карточек одним запросом — names для own_file."""
    ids = {str(src["object"])[4:] for body in bodies for src in body.get("sources") or []
           if str(src.get("object") or "").startswith("obj:") and not src.get("quote")}
    return {r[0]: r[1:] for r in conn.execute("SELECT id::text, original_name FROM object WHERE id = ANY(%s::uuid[])",
                                              (list(ids),))} if ids else {}


def own_file(conn, payload: dict, names: dict[str, tuple] | None = None) -> str | None:
    """Имя файла собственного источника карточки (источник без цитаты, который называет файл). У карточки диапазона
    part — с диапазоном перед расширением: «Сборник, 120–131.pdf» (название по правилу 5.5 без title). names — имена,
    прочитанные заранее (file_names)."""
    for src in payload.get("sources") or []:
        ref = src.get("object")
        if isinstance(ref, str) and ref.startswith("obj:") and not src.get("quote"):
            row = names.get(ref[4:]) if names is not None else conn.execute(
                "SELECT original_name FROM object WHERE id = %s", (ref[4:],)).fetchone()
            if row:
                span = part_of({"sources": [src]}, ref[4:])
                if span is None or not row[0]:
                    return row[0]
                stem = _stem(row[0])
                return f"{stem}, {span[0]}–{span[1]}" + row[0][len(PurePosixPath(row[0]).stem):] \
                    if PurePosixPath(row[0]).stem == stem else f"{stem}, {span[0]}–{span[1]}"
    return None


# --- публикация копией (10.8) ---

# поля, которые остаются дома, в порядке строки «Остаются дома: …» (docs_cloud.stay); URL — только закрытый адрес
STAY = ("abstract", "note", "keyword", "accessed", "citation-key", "URL", "call-number")


def card_ids(conn, ids) -> set[uuid.UUID]:
    """Те из ids, что сейчас карточки (вид document с bib)."""
    ids = sorted({uuid.UUID(str(i)) for i in ids}, key=str)
    if not ids:
        return set()
    return {r[0] for r in conn.execute(
        "SELECT a.id FROM atom a JOIN atom_current c ON c.atom_id = a.id WHERE a.id = ANY(%s) "
        "AND a.kind = 'document' AND c.payload ? 'bib'", (ids,)).fetchall()}


def stays(payload: dict) -> list[str]:
    """Поля карточки, которые есть у неё и не уходят в облачный кристалл (по STAY)."""
    if not is_card(payload.get("kind"), payload):
        return []
    sent = (wire(payload).get("bib") or {})
    own = payload.get("bib") or {}
    return [f for f in STAY if own.get(f) not in (None, "", [], {}) and f not in sent]


def cut(payload: dict, before: dict | None) -> list[str]:
    """Поля bib и bib_en правки облачной карточки, которые wire срезал бы (поле дома, URL с запросом), а в нынешнем
    теле их такими нет: человек их ввёл, и без отказа они пропали бы молча (cards-page-2)."""
    if not is_card(payload.get("kind"), payload):
        return []
    sent, before = wire(payload), before or {}
    out: list[str] = []
    for block in ("bib", "bib_en"):
        new, went, old = payload.get(block), sent.get(block) or {}, before.get(block) or {}
        for name, value in (new.items() if isinstance(new, dict) else ()):
            if went.get(name) != value and old.get(name) != value and name not in out:
                out.append(name)
    return out


def publish_copy(conn, crystal, card, *, agent: str) -> uuid.UUID:
    """Копия своей карточки в облачном кристалле crystal (10.8): новая строка со своим id, тело — wire, первая
    ревизия, пара version_pair с found = 'publish'. Своя карточка не меняется. Кристалл уже держит версию карточки —
    ничего нового, ответ — та строка. Вернуть id строки кристалла."""
    from . import records
    from .sync_ids import held
    from .versions import store

    crystal, card = uuid.UUID(str(crystal)), uuid.UUID(str(card))
    there = held(conn, crystal, [card])
    if card in there:
        row = conn.execute("SELECT cloud FROM version_pair WHERE mine = %s AND crystal = %s AND different IS NULL",
                           (card, crystal)).fetchone()
        return row[0] if row and row[0] else there[card]
    status, payload = conn.execute("SELECT a.status, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                                   "WHERE a.id = %s", (card,)).fetchone()
    made = records.commit(conn, [records.Item("atom", wire(payload),
                                              status="verified" if status == "verified" else "auto_verified")],
                          agent=agent, crystal=crystal).revisions[0]
    copy = made.record_id
    pair = store.make_pair(conn, card, crystal, copy, copy, "publish")
    store.answer(conn, pair, "same", agent=store.SILENT, seen_revision=made.revision_id)   # documents-pages-0
    return copy
