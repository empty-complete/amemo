"""Имена вещей в тексте записи. Страница рисует ссылку, программа получает совет написать её сама.

Область — только видимые вещи своего кристалла. Скрытая вещь не может ни дать ссылку, ни отнять её
как второе совпадение, ещё один родитель или часть названного в тексте другого объекта.
"""
from __future__ import annotations

import re
import unicodedata
import uuid
from collections import Counter, defaultdict
from contextlib import nullcontext

from . import crystals, identity, lang, names, records, search, sources, team, textform, verbatim, visibility, vocab
from .catalyst import policy
from .versions import store, view

# Ссылку и закрытый кусок читаем за один проход: адрес в словах ссылки не прячет её конец.
_TOKEN = re.compile(r"(?m)^[ \t>]*(?:~~~[\s\S]*?(?:~~~|\Z)|```[\s\S]*?(?:```|\Z))"
                    r"|\$\$[\s\S]*?\$\$|`+[^`\n]*`+|\$(?!\s)[^$\n]+(?<!\s)\$(?!\d)"
                    r"|!?\[[^\[\]\n]*\]\([^)\n]*\)|(?:https?://|www\.)[^\s\[]+|" + textform.WIKI.pattern)
_HEAD = re.compile(r"(?m)^[ \t>]*#{1,6}\s[^\n]*|^.+\n[ \t]*(?:=+|-+)[ \t]*$")
_STYLE = re.compile(r"\*+|~~|==|(?<!\w)_+|_+(?!\w)")
_EDGE = r"(?:[^\W_]|[/…-])"
_AND = "|".join(search.normalize_code(word) for word in ("и", "или", "and", "or"))
_TAIL = rf"(?!\.\d|(?:[,;] *| (?:{_AND}) )\d)"


def texts(payload: dict):
    for field in ("body", "description"):
        for slot, text in lang.texts(payload.get(field)):
            yield f"{field}.{slot}", text


def bare(text: str) -> str:
    """Соседей имени читаем и за краем жирного слова. Адрес, код и уже написанную ссылку не трогаем."""
    return _STYLE.sub("", _HEAD.sub("\n", _TOKEN.sub(" ", text)))


def key(name: str) -> str:
    try:
        return search.normalize_code(name)
    except ValueError:
        return ""


def labels(payload: dict) -> list[str]:
    return [*(payload.get("codes") or []), *(payload.get("aliases") or []),
            *(value for _, value in lang.texts(payload.get("label")))]


def matches(text: str, keys: set[str]) -> dict[str, str]:
    """Написание в тексте → ключ. Если самое длинное имя неоднозначно, короткое на его месте тоже не годится."""
    if not keys:
        return {}
    text = unicodedata.normalize("NFC", text)
    # Пробелы вокруг точки и дефиса не входят в марку, но соседей смотрим до их удаления.
    variants = [re.escape(k).replace(r"\-", " ?- ?").replace(r"\.", r" ?\. ?").replace(" ? ?", " ?")
                for k in sorted(keys, key=len, reverse=True) if k]
    if not variants:
        return {}
    pattern = re.compile(rf"(?<!{_EDGE})(?:{'|'.join(variants)})(?!{_EDGE}){_TAIL}")
    found = {}
    for line in text.splitlines():
        folded, positions = sources.normalize(line, codes=True)
        for match in pattern.finditer(folded):
            form = line[positions[match.start()]:positions[match.end() - 1] + 1]
            found[form] = key(form)
    return found


def reader(conn, *, program: bool):
    """На сервере — только его кристалл. Вызов MCP уже ограничен выдачей (включая выбор отдельных записей)."""
    if team.initialised(conn):
        return visibility.using([crystals.main_id(conn)])
    if not program or visibility.current() is not None:
        return nullcontext()
    owner = identity.current()
    # У входа по токену общей службы своего человека нет. Отказ любого владельца остаётся в силе.
    allowed = policy.readable(conn, owner) if owner else [c for c, in conn.execute(
        "SELECT c.id FROM crystal c LEFT JOIN remote r ON r.crystal = c.id "
        "WHERE c.retired_at IS NULL AND amemo_catalyst_server_mode(r) <> 'deny' "
        "AND NOT EXISTS (SELECT 1 FROM catalyst_policy p WHERE p.crystal = c.id AND p.mode = 'deny')")]
    return visibility.using(allowed)


def read(conn, ref: str, *, program: bool) -> dict[str, str]:
    with reader(conn, program=program):
        _, record = records.resolve(conn, ref)
        crystal, = conn.execute("SELECT crystal FROM atom WHERE id = %s", (record,)).fetchone()
        # Участник у себя читает копию облачного кристалла в тех же пределах, что и на сервере.
        with visibility.using([crystal]) if store.is_cloud(conn, crystal) else nullcontext():
            row = conn.execute(
                "SELECT c.id, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                f"WHERE a.id = %s AND a.crystal = %s AND {visibility.sql('a')}", (record, crystal)).fetchone()
            if row is None:
                raise records.RecordNotFound(f"{ref}: no such record")
            return inside(conn, verbatim.overlay(conn, "atom", *row), crystal=crystal, record_id=record)


def _roots(conn, about, crystal):
    ids, by_id = set(), []
    for ref in about:
        if ref.startswith("@"):                         # новой записи пачки ещё не на что сослаться
            continue
        try:
            if records.parse_ref(ref)[1]:
                by_id.append(ref)
                continue
            _, rid = records.resolve(conn, ref, crystal, follow_merge=True)
        except records.RecordError:
            continue
        ids.add(rid)
    ids.update(records.resolve_many(conn, by_id).values())
    # Две версии — одна вещь. В обход идёт только строка своего кристалла, и только от видимой ссылки.
    return list(ids | view.versions_of(conn, ids).keys())


def _things() -> str:
    """До каждого шага и подсчёта родителей, не только при выдаче."""
    return (f"a.crystal = %(crystal)s AND a.status = ANY(%(live)s) AND a.kind = ANY(%(kinds)s) "
            f"AND {visibility.sql('a')}")


def _nearby(conn, params):
    # От каждого about — три уровня вниз; от единственного родителя — только один.
    return conn.execute(
        f"WITH RECURSIVE things AS NOT MATERIALIZED (SELECT a.id FROM atom a WHERE {_things()}), "
        "roots AS (SELECT id FROM things WHERE id = ANY(%(roots)s::uuid[])), "
        "parts AS NOT MATERIALIZED (SELECT src_atom AS part, dst_atom AS whole FROM link "
        "WHERE rel = 'part_of' AND retired_at IS NULL), "
        "below(id, depth) AS (SELECT id, 0 FROM roots UNION SELECT t.id, b.depth + 1 FROM below b "
        "JOIN parts p ON p.whole = b.id JOIN things t ON t.id = p.part WHERE b.depth < %(depth)s), "
        "parents AS (SELECT (array_agg(DISTINCT t.id))[1] AS id FROM roots r JOIN parts p ON p.part = r.id "
        "JOIN things t ON t.id = p.whole GROUP BY r.id HAVING count(DISTINCT t.id) = 1), "
        "scope AS (SELECT id, false AS sibling FROM below UNION SELECT t.id, true FROM parents u "
        "JOIN parts p ON p.whole = u.id JOIN things t ON t.id = p.part) "
        "SELECT s.id, s.sibling, c.payload FROM scope s JOIN atom_current c ON c.atom_id = s.id", params)


def _elsewhere(conn, params, sought: dict[str, set[str]], targets: dict, context: str) -> set[str]:
    """Назван ли другой объект с такой же частью? По индексам только для встретившихся имён, потом точно."""
    keys = [f"n:{names.norm(form)}" for forms in sought.values() for form in forms]
    rows = conn.execute(
        "WITH RECURSIVE hits AS (SELECT record_id FROM search_code WHERE target = 'atom' AND code = ANY(%(codes)s) "
        "UNION SELECT record_id FROM record_name WHERE key = ANY(%(keys)s)), "
        "above(part, id) AS (SELECT a.id, a.id FROM hits h JOIN atom a ON a.id = h.record_id "
        f"WHERE {_things()} AND NOT a.id = ANY(%(scope)s::uuid[]) UNION "
        "SELECT b.part, a.id FROM above b JOIN link l ON l.src_atom = b.id JOIN atom a ON a.id = l.dst_atom "
        f"WHERE l.rel = 'part_of' AND l.retired_at IS NULL AND {_things()}) "
        "SELECT b.part, b.id, c.payload FROM above b JOIN atom_current c ON c.atom_id = b.id",
        params | {"codes": list(sought), "keys": keys})
    others, parents = {}, defaultdict(set)
    for part, rid, payload in rows:
        words = {key(name) for name in labels(payload)}
        if part == rid:
            others[part] = {k for k in words.intersection(sought) if targets[k] != part}
        else:
            parents[part].update(words)
    mentioned = set(matches(context, {w for words in parents.values() for w in words}).values())
    return {k for part, words in others.items() if mentioned & parents[part] for k in words}


def inside(conn, payload: dict, *, crystal, record_id: uuid.UUID | None = None) -> dict[str, str]:
    """Только однозначные имена, в том написании, какое стоит в тексте, без изменения самой записи."""
    about = payload.get("about")
    if not about:
        return {}
    text = "\n".join(bare(t) for _, t in texts(payload))
    if not text.strip():
        return {}
    roots = _roots(conn, about, crystal)
    if not roots:
        return {}
    kinds = set(vocab.object_kinds(conn, crystal=crystal)) - {"document", "edition"}
    params = {"crystal": crystal, "live": list(store.LIVE), "kinds": list(kinds),
              "roots": roots, "depth": search.SCOPE_DEPTH}
    near, siblings, forms = defaultdict(set), defaultdict(set), defaultdict(set)
    scope = {record_id} if record_id else set()
    for rid, sibling, thing in _nearby(conn, params):
        if rid == record_id:
            continue
        if not sibling:
            scope.add(rid)
        for name in labels(thing):
            normalized = key(name)
            if any(ch.isdigit() for ch in normalized) or re.search(r"\w.* \W*\w", normalized):
                (siblings if sibling else near)[normalized].add(rid)
                forms[normalized].add(name)
    hits = matches(text, set(forms))
    unique = {}
    for form, k in hits.items():
        targets = near[k] or siblings[k]
        if len(targets) == 1:
            unique[k] = next(iter(targets))
            forms[k].add(form)
    if not unique:
        return {}
    context = "\n".join(t for _, t in [*lang.texts(payload.get("label")), *texts(payload)])
    blocked = _elsewhere(conn, params | {"scope": list(scope)}, {k: forms[k] for k in unique},
                         unique, _STYLE.sub("", context))
    return {form: f"atm:{unique[k]}" for form, k in hits.items() if k in unique and k not in blocked}


def _links(payload):
    for path, text in texts(payload):
        for match in _TOKEN.finditer(text):
            if match[1] is None:
                continue
            ref = match[1].strip().split("#", 1)[0].strip()
            if ref.startswith(("atm:", "ent:")):
                yield path, ref, (match[2] or "").replace(r"\|", "|").strip()


def _targets(conn, links):
    valid = set()
    for _, ref, _ in links:
        try:
            records.parse_ref(ref)
        except records.RecordError:
            continue
        valid.add(ref)
    if not valid:
        return {}
    # Не preserving: разрешение оставить старую ссылку в about не даёт права назвать её в новом тексте.
    ids = records.resolve_many(conn, sorted(valid))
    payloads = dict(conn.execute(
        "SELECT a.id, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        f"WHERE a.id = ANY(%s::uuid[]) AND {visibility.sql('a')}", (list(ids.values()),)))
    return {ref: payloads[rid] for ref, rid in ids.items() if rid in payloads}


def check(conn, item, before):
    """Замечания программы только к добавленным ссылкам и новым именам, не к прежнему тексту."""
    from .check.writing import Finding, SKILL
    old = before or {}
    if dict(texts(item.payload)) == dict(texts(old)):
        return []
    kept = Counter((ref, words) for _, ref, words in _links(old))
    links = []
    for path, ref, words in _links(item.payload):
        if kept[ref, words]:
            kept[ref, words] -= 1
        else:
            links.append((path, ref, words))
    if not links and not item.payload.get("about"):
        return []
    cloud = visibility.using([item.crystal]) if store.is_cloud(conn, item.crystal) else nullcontext()
    with reader(conn, program=True), cloud:
        if item.record_id and not conn.execute(
                f"SELECT 1 FROM atom a WHERE a.id = %s AND {visibility.sql('a')}", (item.record_id,)).fetchone():
            return []
        targets = _targets(conn, links)
        found = inside(conn, item.payload, crystal=item.crystal, record_id=item.record_id)

    out = []
    for path, ref, words in links:
        target = targets.get(ref)
        if target is None:
            out.append(Finding("ref_unknown", "violation", path,
                               f"No such record {ref}. Use amemo_search or leave plain words.",
                               {"ref": ref, "skill": SKILL}))
        elif any(ch.isdigit() for ch in words) and key(words) not in {key(name) for name in labels(target)}:
            label = lang.pick(target.get("label"), path.split(".")[-1]) or ref
            out.append(Finding("name_other", "info", path, f"[[{ref}|{words}]] leads to “{label}”."))
    if not found:
        return out
    keys = {key(form) for form in found}
    said = set(matches("\n".join(bare(t) for _, t in texts(old)), keys).values())
    left = 3
    for path, text in texts(item.payload):
        for line in bare(text).splitlines():
            for form, k in matches(line, keys).items():
                if form not in found or k in said:
                    continue
                said.add(k)
                bar = r"\|" if "|" in line else "|"
                out.append(Finding("name_bare", "info", path, f"Write [[{found[form]}{bar}{form}]]."))
                left -= 1
                if not left:
                    return out
    return out
