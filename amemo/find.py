"""Поиск окна (GET /find): записи, документы и теги по набранному тексту, на каждой букве.

Записи — по порядку: название равно тексту, марка равна ему, название с него начинается, содержит его, марка с него
начинается, затем слова текста записи; внутри шага — от последних изменённых, у слов — по близости. Слова ищутся,
только если шаги до них не набрали страницу. Последнее слово может быть недописано (lang.tsquery_typing); текст,
который кончается пробелом, ищет целые слова. Одна буква ищется только в названиях. Без текста — последние записи под
отбором; названа одна группа, records или documents, — последние в ней, и без отбора. Версии одной записи — одна
строка (api._shown_rows).

place — место находки в тексте, если её нет в названии: его режет Python, а не ts_headline — в базе приложения,
созданной без локали, база не знает заглавной кириллицы. Поиск ничего не пишет: ни выдачи, ни журнала запросов."""
from __future__ import annotations

import re
import unicodedata

import psycopg

from . import api, authorship, crystals, document_list, lang, lookup, private, search, visibility

GROUPS = ("records", "documents", "tags")
LIMIT, LIMIT_MAX, OFFSET_MAX = 5, 50, 100
TEXT_MAX = 200
RANKED = 1000                      # записей со словами запроса, самых новых, которые сравниваются между собой
AROUND = 45                        # знаков места по обе стороны от найденного слова
EQUAL_TITLE, EQUAL_MARK, WORDS = 0, 1, 5       # шаги порядка; между ними — начало названия, название, начало марки
_WORD = re.compile(r"\w+(?:[-–./:]\w+)*")        # марка с дефисом или точкой — одно слово


def find(conn: psycopg.Connection, q=None, *, groups=None, limit=None, offset=None, crystal=None, kind=None,
         author=None, tag=None, since=None, owner: str | None = None, documents: bool = False) -> dict:
    """{exact, records, documents, tags}: группа — {items, more}. Группы, которую не просили или к которой вопрос не
    относится, в ответе нет: теги отбор не сужает, у документа нет вида, а без текста документы — только когда названы
    они одни.
    documents — документы этому вызову можно (их страница — только человеку своего приложения); иначе карточка, чей
    номер, DOI или ISBN равен тексту, стоит среди записей, как в /search."""
    raw = unicodedata.normalize("NFC", private.strip(api._str(q, "q") or ""))
    text = " ".join(raw.split())
    typing = len(text) > TEXT_MAX or not raw[-1:].isspace()
    text = text[:TEXT_MAX].rstrip()
    named = api._codes(groups, "in") or list(GROUPS)
    if unknown := sorted(set(named) - set(GROUPS)):
        raise api.BadRequest(f"in: unknown {', '.join(unknown)}; allowed are {', '.join(GROUPS)}")
    limit = api._int(limit, "limit", low=1, high=LIMIT_MAX, default=LIMIT)
    offset = api._int(offset, "offset", low=0, high=OFFSET_MAX, default=0)
    if offset and len(named) > 1:
        raise api.BadRequest("offset: only with one group (in)")
    kinds = api._kind_codes(conn, kind)
    chosen = {"crystal": api._crystals(conn, crystal), "tags": api._tags(tag), "since": api._moment(since, "since"),
              "author": api._author(author)}
    narrowed = bool(kinds or chosen["crystal"] or chosen["tags"] or chosen["since"]) or chosen["author"] != "all"
    if not text and not narrowed and named not in (["records"], ["documents"]):
        raise api.BadRequest("q: a text, a filter or one group (in) is required")
    out: dict = {}
    if "records" in named:
        rows = _records(conn, text, typing, limit + offset + 1, kinds=kinds, owner=owner, cards=not documents, **chosen)
        exact = next((record_id for record_id, step in rows if step in (EQUAL_TITLE, EQUAL_MARK)), None)
        if exact is not None:
            out["exact"] = f"atm:{exact}"
        page = [record_id for record_id, _ in rows]
        out["records"] = _page(page, limit, offset, lambda ids: _shown(conn, ids, text, typing))
    if "documents" in named and documents and (text or named == ["documents"]) and not kinds:
        # как у страницы «Документы»: все кристаллы базы, без скрытых записей
        with visibility.using([row[0] for row in conn.execute("SELECT id FROM crystal")]):
            files = document_list.found(conn, text, limit=limit + 1, offset=offset, owner=owner, **chosen)
        out["documents"] = _page(files, limit, 0, lambda rows: _placed(conn, rows))
    if "tags" in named and text and not narrowed:
        tags = [row["tag"] for row in api.tag_counts(conn, q=text, limit=limit + offset + 1)]
        out["tags"] = _page(tags, limit, offset, list)
    return out


def _page(rows: list, limit: int, offset: int, shown) -> dict:
    """Страница группы: строк прочитано на одну больше, чем нужно, — есть ли ещё, видно без счёта."""
    return {"items": shown(rows[offset:offset + limit]), "more": len(rows) > offset + limit}


def _records(conn, text: str, typing: bool, want: int, *, kinds, owner, cards: bool, crystal, tags, since,
             author) -> list[tuple]:
    """Не больше want записей по порядку: [(id, шаг)]. cards — и карточка документа, чей ключ равен тексту."""
    where = ["d.target = 'atom'", "rec.status = ANY(%(statuses)s)"]
    params: dict = {"statuses": list(search._DEFAULT_STATUSES), "take": want * api.FOLD_WIDER}
    if cards:
        search._card_keys(conn, text, params)
    search._kind_conditions("atom", search._codes(kinds, "kind"), None, where, params)
    authorship.scope_condition(conn, "atom", "d.record_id", author, owner, where, params)
    search._crystal_condition(crystal, where, params)
    search._revision_conditions(tags, since, where, params)
    rows: list[tuple] = []
    seen: set = set()

    def step(sql, **more) -> None:
        """Добавить строки запроса sql(условия). План — под эти значения: общий не знает, часто ли слово."""
        def read(only=None):
            conditions = where if only is None else [*where, "d.record_id = ANY(%(only)s::uuid[])"]
            return conn.execute(sql(" AND ".join(conditions)), {**params, **more, "only": only},
                                prepare=False).fetchall()
        rows.extend(api._shown_rows(conn, read(), read, seen))

    if not text:
        step(_newest)
        return rows[:want]
    like = search._like_prefix(text)
    step(lambda conditions: _titles(conditions, "card_keys" in params), text=text, begins=like, like=f"%{like}",
         **_mark(text))
    head, _, last = text.rpartition(" ")
    # «-слово» исключает его, а закрытая кавычка — конец фразы: такое последнее слово дописано
    typing = typing and not last.startswith("-") and not last.endswith('"')
    query = lang.tsquery_typing("%(head)s", "%(last)s", "%(stem)s") if typing else lang.tsquery("%(text)s")

    def unfinished(asked: str) -> dict:
        return {"head": head, "last": asked, "stem": lang.stemmed(last, asked)}

    if len(rows) < want and len(text) > 1:
        words = unfinished(lang.beginning(last)) if typing else {"text": text}
        step(lambda conditions: _words(conditions, query), **words, listed=[row[0] for row in rows])
        if not rows and typing and (shorter := lang.stems(last)):
            step(lambda conditions: _words(conditions, query), **unfinished(shorter), listed=[])
    return rows[:want]


def _mark(text: str) -> dict:
    """Марка запроса и её начало для LIKE; у одной буквы и текста без марки — NULL: не равно ничему."""
    try:
        code = search.normalize_code(text) if len(text) > 1 else None
    except ValueError:
        code = None
    return {"mark": code, "mark_begins": None if code is None else search._like_prefix(code)}


_FROM = "FROM search_document d JOIN atom rec ON rec.id = d.record_id"


def _newest(where: str) -> str:
    return (f"SELECT d.record_id, {WORDS} {_FROM} WHERE {where} "
            "ORDER BY d.updated_at DESC, d.record_id LIMIT %(take)s")


def _titles(where: str, keys: bool) -> str:
    """Названия и марки за одно чтение названий, без учёта регистра. OFFSET 0 держит подзапросы раздельно: тело записи
    читается из строки и название приводится к нижнему регистру один раз, а не в каждом сравнении. keys — ключ карточки
    (search._card_keys) равен запросу, как марка."""
    title = lang.unicode_lower(lang.sql("label", lang.current()))
    text, begins, like, mark, mark_begins = (lang.unicode_lower(f"%({name})s") for name in (
        "text", "begins", "like", "mark", "mark_begins"))
    marks = ("id IN (SELECT m.record_id FROM search_code m WHERE m.target = 'atom' "
             f"AND {lang.unicode_lower('m.code')}")
    known = " OR " + search._CARD_KEY_MATCH.replace("d.record_id", "titles.id") if keys else ""
    return (f"SELECT id, step FROM (SELECT id, at, CASE WHEN title = {text} THEN {EQUAL_TITLE} "
            f"WHEN {marks} = {mark}){known} THEN {EQUAL_MARK} WHEN title LIKE {begins} THEN 2 "
            f"WHEN title LIKE {like} THEN 3 WHEN {marks} LIKE {mark_begins}) THEN 4 END AS step FROM ("
            f"SELECT id, at, {title} AS title FROM ("
            f"SELECT d.record_id AS id, d.updated_at AS at, c.payload->'label' AS label {_FROM} "
            f"JOIN atom_revision c ON c.id = d.revision_id WHERE {where} OFFSET 0) labels OFFSET 0) titles) steps "
            "WHERE step IS NOT NULL ORDER BY step, at DESC, id LIMIT %(take)s")


def _words(where: str, query: str) -> str:
    """Слова текста: сравниваются между собой RANKED самых новых записей — частое слово стоит в тысячах. listed —
    записи, которые уже найдены по названию."""
    return ("SELECT id, step FROM ("
            f"SELECT d.record_id AS id, {WORDS} AS step, d.updated_at AS at, d.search_vector AS words {_FROM} "
            f"WHERE {where} AND d.search_vector @@ {query} AND d.record_id <> ALL(%(listed)s::uuid[]) "
            f"ORDER BY d.updated_at DESC, d.record_id LIMIT {RANKED}) newest "
            f"ORDER BY ts_rank_cd(words, {query}) DESC, at DESC, id LIMIT %(take)s")


def _shown(conn, ids: list, text: str, typing: bool) -> list[dict]:
    """Строки записей: название, вид, кристалл, величина и место находки. Тела читаются только у них."""
    bodies = {row[0]: row[1:] for row in conn.execute(
        f"SELECT d.record_id, rec.kind, c.payload {_FROM} JOIN atom_revision c ON c.id = d.revision_id "
        "WHERE d.target = 'atom' AND d.record_id = ANY(%s::uuid[])", (ids,)).fetchall()} if ids else {}
    places = crystals.of_records(conn, [f"atm:{i}" for i in ids])
    words = _patterns(text, typing)
    items = []
    for record_id in ids:
        if record_id not in bodies:
            continue
        kind, payload = bodies[record_id]
        ref = f"atm:{record_id}"
        title = lang.pick(payload.get("label"), lang.current()) or ""
        item = {"ref": ref, "label": title or ref, "kind": kind, "crystal": places[ref], **lookup.first_value(payload)}
        if text and (place := _place(payload, title, text, words)) is not None:
            item["place"] = place
        items.append(item)
    return visibility.clean(conn, items)


def _placed(conn, files: list[dict]) -> list[dict]:
    """Документы с кристаллом их карточки; у файла без карточки кристалла нет."""
    places = crystals.of_records(conn, [f"atm:{file['card']}" for file in files if file["card"]])
    out = []
    for file in files:
        card = file.pop("card")
        out.append({**file, "crystal": places[f"atm:{card}"]} if card else file)
    return out


# --- место находки ---

def _patterns(text: str, typing: bool) -> list[tuple[re.Pattern, ...]]:
    """Слова запроса, длинные первыми, выражениями: слово текста, которое начинается с набранного, иначе — с его
    начала без окончания. Короткое дописанное («при») ищется только целиком, предлог в две буквы — никак."""
    words = _WORD.findall(text)
    out = []
    for n, word in sorted(enumerate(words), key=lambda pair: -len(pair[1])):
        if len(word) > 3 or (typing and n == len(words) - 1 and len(word) > 1):
            starts = dict.fromkeys((word, word[:max(4, len(word) - 3)]))
            out.append(tuple(re.compile(rf"(?<!\w){re.escape(start)}\w{{0,60}}", re.I) for start in starts))
        elif len(word) == 3 or not word.isalpha():
            out.append((re.compile(rf"(?<!\w){re.escape(word)}(?!\w)", re.I),))
    return out


def _match(word: tuple[re.Pattern, ...], text: str) -> re.Match | None:
    return next((found for pattern in word if (found := pattern.search(text))), None)


def _place(payload: dict, title: str, text: str, words: list[tuple[re.Pattern, ...]]) -> dict | None:
    """Кусок текста записи вокруг слова, которого нет в названии: {text, marks} — где в нём стоят слова запроса, в
    единицах UTF-16, как считает строки браузер. Слова в названии или не нашлись — None."""
    missing = [word for word in words if _match(word, title) is None]
    if not missing or text.casefold() in title.casefold():
        return None
    language = lang.current()
    texts = [search.main_text(payload, language), *(search.shown_text(payload, "atom", slot)
                                                    for slot in lang.order(language))]
    for body in (" ".join(body.split()) for body in texts):
        found = next((found for word in missing if (found := _match(word, body))), None)
        if found is not None:
            return _cut(body, found.start(), found.end(), words)
    return None


def _cut(body: str, start: int, end: int, words: list[tuple[re.Pattern, ...]]) -> dict:
    """AROUND знаков по обе стороны от body[start:end], до краёв слов."""
    left, right = max(0, start - AROUND), min(len(body), end + AROUND)
    if left and body[left - 1] != " ":
        left = body.find(" ", left, start) + 1 or start
    if right < len(body) and body[right] != " ":
        right = max(body.rfind(" ", end, right), end)
    text = ("…" if left else "") + body[left:right] + ("…" if right < len(body) else "")

    def units(n: int) -> int:
        return len(text[:n].encode("utf-16-le")) // 2

    marks = set()
    for word in words:
        if (first := _match(word, text)) is not None:
            marks |= {found.span() for found in first.re.finditer(text)}
    return {"text": text, "marks": [[units(a), units(b)] for a, b in sorted(marks)]}
