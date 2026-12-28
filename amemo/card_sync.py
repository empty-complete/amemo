"""Карточки в облачном кристалле (литература, lit-32; спецификация 2026-12-24-amemo-literature-design, 10.8, 10.9).

meet — одна работа с двух компьютеров: своя карточка и карточка местной копии облачного кристалла с тем же ключом
работы (раздел 5.8) становятся парой version_pair; карточка не отправляется, ссылка edition уходит с id облачной
(sync_ids.held уже знает пару). Пару ставит предпросмотр публикации («Уже есть в облаке: 1») и ответ сервера
card_exists при отправке.

same, changed, newer, clash — пара карточек сравнивается по полям в виде для отправки (cards.wire): смена
происхождения, новая метка, местная аннотация — не отличие. Отличие, сделанное машиной, не даёт вопроса: сводка
кристалла считает строки «Документы: N изменено» (своя ушла вперёд), «Документы: N новее» (облачная ушла вперёд),
«Нужно посмотреть: N» (обе стороны изменили одно поле по-разному). Изменённые с обеих сторон разные поля
объединяются по полям (merged) и идут в «изменено»."""
from __future__ import annotations

import uuid
from collections.abc import Iterable

from . import card_pairs, cards, records

BLOCKS = ("bib", "bib_en")


def _wire(payload: dict | None) -> dict:
    """Поля карточки, которые сравниваются: bib и bib_en в виде для отправки, без bib_by и метки."""
    if not isinstance(payload, dict):
        return {}
    body = cards.wire(payload)
    return {name: dict(body.get(name) or {}) for name in BLOCKS}


def is_card(payload: dict | None) -> bool:
    return isinstance(payload, dict) and cards.is_card(payload.get("kind"), payload)


def same(a: dict | None, b: dict | None) -> bool:
    """Две карточки не отличаются в виде для отправки."""
    return _wire(a) == _wire(b)


def _fields(body: dict) -> dict[tuple[str, str], object]:
    return {(block, name): value for block in BLOCKS for name, value in (body.get(block) or {}).items()}


def diff(base: dict | None, body: dict | None) -> dict[tuple[str, str], object]:
    """Поля (блок, имя), которые body изменил против base: новое значение (None — поле убрано)."""
    old, new = _fields(_wire(base)), _fields(_wire(body))
    return {key: new.get(key) for key in old.keys() | new.keys() if old.get(key) != new.get(key)}


def classify(base: dict | None, own: dict | None, cloud: dict | None) -> str:
    """same, changed (облачной есть что получить: ушла вперёд своя или обе по разным полям), newer (получить есть что
    только своей) или clash (обе изменили одно поле по-разному). base None — общего текста не было."""
    if same(own, cloud):
        return "same"
    mine, theirs = diff(base, own), diff(base, cloud)
    if any(key in theirs and theirs[key] != value for key, value in mine.items()):
        return "clash"
    # what the merge by fields gives: the cloud card gains something — «изменено» (Отправить), else only the own one
    # gains — «новее» (Обновить). Without a seen text (two computers met) every field counts as new on its side:
    # fields only one card has are joined, the same field with two values is a clash
    return "newer" if same(merged(base, own, cloud), cloud) else "changed"


def merged(base: dict | None, own: dict, cloud: dict) -> dict:
    """Своя карточка с полями, которые изменила облачная (своих изменений у этих полей нет): объединение по полям.
    clash сюда не попадает — его решает человек."""
    body = {**own, **{block: dict(own.get(block) or {}) for block in BLOCKS if block in own or block in cloud}}
    for (block, name), value in diff(base, cloud).items():
        if (block, name) in diff(base, own):
            continue
        if value is None:
            body.get(block, {}).pop(name, None)
        else:
            body.setdefault(block, {})[name] = value
    return {k: v for k, v in body.items() if not (k == "bib_en" and not v)}


def counts(rows: Iterable[tuple[dict | None, dict | None, dict | None]]) -> dict[str, int]:
    """Строки сводки по парам (base, own, cloud): {changed, newer, clash}."""
    out = {"changed": 0, "newer": 0, "clash": 0}
    for base, own, cloud in rows:
        what = classify(base, own, cloud)
        if what in out:
            out[what] += 1
    return out


# --- одна работа с двух компьютеров ---

def same_work(a: dict, b: dict) -> bool:
    """Две карточки (card_pairs._card) — одна работа: общий ключ работы (DOI, arXiv, ISBN двух книг, обозначение
    с годом, патент с кодом вида), тот же тип и согласное название. Доверие ключа и файлы не нужны: у карточки
    облачного кристалла происхождения машины нет (10.3), а файлы двух компьютеров разные."""
    ka = {(k, v) for k, v, _ in a["keys"]}
    kb = {(k, v) for k, v, _ in b["keys"]}
    work = [(k, v) for k, v in ka & kb if k in card_pairs.WORK_KEYS and card_pairs._work_key(k, v, a, b)]
    return bool(work) and card_pairs.types_agree(a["bib"], b["bib"]) and card_pairs.titles_agree(a, b)


def find(conn, crystal, card) -> uuid.UUID | None:
    """Карточка местной копии кристалла crystal, которая та же работа, что своя карточка card; иначе None."""
    me = card_pairs._card(conn, uuid.UUID(str(card)))
    if me is None:
        return None
    rows = conn.execute(
        "SELECT DISTINCT k2.atom_id FROM card_key k1 JOIN card_key k2 ON k2.kind = k1.kind AND k2.value = k1.value "
        "JOIN atom a ON a.id = k2.atom_id WHERE k1.atom_id = %s AND a.crystal = %s AND k2.atom_id <> k1.atom_id "
        "ORDER BY 1", (me["id"], uuid.UUID(str(crystal)))).fetchall()
    for (other_id,) in rows:
        other = card_pairs._card(conn, other_id)
        if other is not None and same_work(me, other):
            return other_id
    return None


def _private(conn, card: uuid.UUID) -> bool:
    return conn.execute("SELECT 1 FROM atom_current WHERE atom_id = %s AND payload->'scope'->>'visibility' = "
                        "'private'", (card,)).fetchone() is not None


def meet(conn, crystal, card, cloud=None) -> uuid.UUID | None:
    """Пара своей карточки с карточкой кристалла: названной (cloud — id ответа card_exists, уже в местной копии) или
    найденной по ключам. Человек сказал «Это разные» — пары нет. Вернуть id облачной карточки или None."""
    from .versions import store

    crystal, card = uuid.UUID(str(crystal)), uuid.UUID(str(card))
    if cloud is None and _private(conn, card):
        return None                 # a private card is not published: no pair found by keys (export-lists-5)
    other = uuid.UUID(str(cloud)) if cloud is not None else find(conn, crystal, card)
    if other is None:
        return None
    row = conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s AND crystal = %s",
                       (other, crystal)).fetchone()
    if row is None:
        return None
    pair = conn.execute("SELECT cloud, different FROM version_pair WHERE mine = %s AND crystal = %s",
                        (card, crystal)).fetchone()
    if pair is not None and pair[1] is not None:
        return None
    if pair is not None and pair[0] is not None:
        return pair[0]
    pair = store.make_pair(conn, card, crystal, row[0], other, "publish")
    if same(_current(conn, card), _current(conn, other)):
        shared(conn, pair.id, _cloud_head(conn, other))
    return other


def find_body(conn, crystal, payload: dict) -> uuid.UUID | None:
    """Сервер (ответ card_exists): живая карточка кристалла crystal, которая та же работа, что присланное тело новой
    карточки; иначе None. Те же правила, что у find: общий ключ работы, тип, название."""
    if not is_card(payload):
        return None
    bib = payload.get("bib") or {}
    me = {"id": None, "bib": bib, "by": payload.get("bib_by") or {},
          "keys": [(k, v, t) for k, v, _, t in cards.keys(bib, payload.get("bib_by") or {})]}
    work = [(k, v) for k, v, _ in me["keys"] if k in card_pairs.WORK_KEYS]
    if not work:
        return None
    rows = conn.execute(
        "SELECT DISTINCT k.atom_id FROM card_key k JOIN atom a ON a.id = k.atom_id WHERE a.crystal = %s "
        "AND (k.kind, k.value) IN (SELECT * FROM unnest(%s::text[], %s::text[])) ORDER BY 1",
        (uuid.UUID(str(crystal)), [k for k, _ in work], [v for _, v in work])).fetchall()
    for (other_id,) in rows:
        other = card_pairs._card(conn, other_id)
        if other is not None and same_work(me, other):
            return other_id
    return None


def meet_all(conn, crystal, own_cards) -> set[uuid.UUID]:
    """Свои карточки, которые встали в пару с карточкой кристалла (публикация и её предпросмотр): им копия не нужна."""
    return {uuid.UUID(str(c)) for c in sorted(own_cards, key=str) if meet(conn, crystal, c) is not None}


# --- сводка кристалла: строки «Документы» и их кнопки (10.9) ---

def _key(payload: dict | None) -> str:
    import json
    return json.dumps(_wire(payload), sort_keys=True, ensure_ascii=False, default=str)


def rows(conn, crystal) -> list[dict]:
    """Пары карточек облачного кристалла (своя карточка дома, облачная — в копии), не помеченные «разные», живые с
    обеих сторон, своя не закрыта (scope.visibility private: её не шлёт ни «Отправить», ни подсчёт; export-lists-5): pair, mine, cloud, cloud_n, own, cloud_body, base и what (classify; kept — «Оставить мою»). Основа — новейший текст
    облачной карточки, который был и текстом своей (в виде для отправки): публикация, «Отправить», «Обновить»; иначе
    общего текста не было (две карточки встретились) и основы нет."""
    from .versions import store
    crystal = uuid.UUID(str(crystal))
    found = conn.execute(
        "SELECT p.id, p.mine, p.cloud, oc.payload, cc.payload, cc.n, o.status, c.status, oc.id, "
        "coalesce(cc.origin, cc.id) FROM version_pair p JOIN atom o ON o.id = p.mine "
        "JOIN atom c ON c.id = p.cloud AND c.crystal = p.crystal "
        f"JOIN {records.present_sql('o.id')} oc ON true JOIN {records.present_sql('c.id')} cc ON true "
        "WHERE p.crystal = %s AND p.different IS NULL AND o.crystal <> p.crystal AND o.kind = 'document' "
        "AND oc.payload ? 'bib' AND cc.payload ? 'bib' AND NOT o.status = ANY(%s) AND NOT c.status = ANY(%s) "
        "AND coalesce(oc.payload->'scope'->>'visibility', '') <> 'private' "
        "ORDER BY p.id", (crystal, list(store.RETIRED), list(store.RETIRED))).fetchall()
    if not found:
        return []
    mine_keys: dict[uuid.UUID, set[str]] = {}
    mine_texts: dict[uuid.UUID, list[tuple[uuid.UUID, str]]] = {}
    own_at: dict[uuid.UUID, dict] = {}
    for atom_id, rev, payload, live in conn.execute(
            "SELECT atom_id, id, payload, review_state IN ('none', 'accepted') FROM atom_revision "
            "WHERE atom_id = ANY(%s)", ([r[1] for r in found],)).fetchall():
        mine_keys.setdefault(atom_id, set()).add(_key(payload))
        own_at[rev] = payload
        if live:
            mine_texts.setdefault(atom_id, []).append((rev, _key(payload)))
    history: dict[uuid.UUID, list[tuple[uuid.UUID, dict]]] = {}
    for atom_id, wire, payload in conn.execute(
            "SELECT atom_id, coalesce(origin, id), payload FROM atom_revision WHERE atom_id = ANY(%s) "
            "ORDER BY atom_id, n DESC", ([r[2] for r in found],)).fetchall():
        history.setdefault(atom_id, []).append((wire, payload))
    # the last text both sides shared, as written when it was shared (documents-pages-0): an older text of my card
    # that a colleague put back in the cloud is no common text
    # «Оставить мою» and «Отправить» name a text my card did not take: no common text (keys-cards-2)
    common = {pair: (seen, answer_id) for pair, seen, answer_id in conn.execute(
        "SELECT DISTINCT ON (pair) pair, seen_revision, id FROM version_answer WHERE pair = ANY(%s) "
        "AND undone_at IS NULL AND seen_revision IS NOT NULL AND answer <> ALL(ARRAY['keep', 'send']) "
        "ORDER BY pair, at DESC, id DESC", ([r[0] for r in found],)).fetchall()}
    # the person kept the own card against this cloud text, and neither side moved since: quiet, as a kept pair of
    # records; neither «Отправить» nor «Обновить» takes it (keys-cards-2)
    kept, kept_before = set(), {}
    for pair, kind, seen, after, cloud_head, own_head in conn.execute(
            "SELECT DISTINCT ON (a.pair) a.pair, a.answer, a.seen_revision, a.mine_after, h.cloud_head, h.own_head "
            "FROM version_answer a JOIN unnest(%s::uuid[], %s::uuid[], %s::uuid[]) h(pair, own_head, cloud_head) "
            "ON h.pair = a.pair WHERE a.undone_at IS NULL ORDER BY a.pair, a.at DESC, a.id DESC",
            ([r[0] for r in found], [r[8] for r in found], [r[9] for r in found])).fetchall():
        if kind == "keep" and seen == cloud_head and after == own_head:
            kept.add(pair)
        elif kind == "keep":
            kept_before[pair] = (seen, after)        # a side moved since: the refused values still count (read-10)
    out = []
    for pair, mine, cloud, own, cloud_body, n, own_status, cloud_status, _, _ in found:
        hist = history.get(cloud, [])
        base = None
        if pair in common:
            seen, answer_id = common[pair]
            at = next((i for i, (w, _) in enumerate(hist) if w == seen), None)
            if at is not None:
                # both sides may reach one text with no answer recorded (the same look-up on both cards, or the
                # answer to «Отправить» lost): a newer cloud text my card had after the answer is common too
                # (keys-cards-0); ids are uuid7, so an own revision written after the answer has a greater id
                later = {k for rev, k in mine_texts.get(mine, []) if rev > answer_id}
                base = next((p for _, p in hist[:at] if _key(p) in later), hist[at][1])
        if base is None:
            base = next((p for _, p in hist if _key(p) in mine_keys.get(mine, set())), None)
        what = "kept" if pair in kept else classify(base, own, cloud_body)
        if what in ("changed", "newer") and pair in kept_before:
            seen, after = kept_before[pair]
            if _refused(next((p for w, p in hist if w == seen), None), own_at.get(after), own, cloud_body):
                what = "clash"           # neither «Отправить» nor «Обновить» brings back a value the person refused
        out.append({"pair": pair, "mine": mine, "cloud": cloud, "cloud_n": n, "own": own, "cloud_body": cloud_body,
                    "base": base, "what": what,
                    "own_status": own_status,
                    "cloud_status": cloud_status})
    return out


def _refused(seen: dict | None, kept: dict | None, own: dict, cloud: dict) -> bool:
    """«Оставить мою» still holds a field (read-10 exchange-cards-2): the cloud text seen then and the own text kept
    differ there, and neither card has changed that field since."""
    if seen is None or kept is None:
        return False
    s, k, o, c = (_fields(_wire(b)) for b in (seen, kept, own, cloud))
    return any(s.get(f) != k.get(f) and o.get(f) == k.get(f) and c.get(f) == s.get(f) for f in s.keys() | k.keys())


def shared(conn, pair_id, cloud_revision) -> None:
    """The cloud revision (its wire id) whose text both cards of the pair now have: the base of the next comparison
    (documents-pages-0). A silent answer «same», as the versions of a record keep it."""
    from .versions import store
    pair = store.pair_by_id(conn, pair_id)
    if pair is not None and cloud_revision is not None:
        store.answer(conn, pair, "same", agent=store.SILENT, seen_revision=uuid.UUID(str(cloud_revision)))


def _cloud_head(conn, cloud) -> uuid.UUID | None:
    row = conn.execute("SELECT coalesce(r.origin, r.id) FROM atom_current c JOIN atom_revision r ON r.id = c.id "
                       "WHERE c.atom_id = %s", (cloud,)).fetchone()
    return row[0] if row else None


def pair_ids(conn, crystal) -> set[uuid.UUID]:
    """Пары кристалла, у которых своя запись — карточка: их считают строки «Документы», а не строки записей."""
    return {r[0] for r in conn.execute(
        f"SELECT p.id FROM version_pair p JOIN atom o ON o.id = p.mine JOIN {records.present_sql('o.id')} oc ON true "
        "WHERE p.crystal = %s AND o.kind = 'document' AND oc.payload ? 'bib'", (uuid.UUID(str(crystal)),)).fetchall()}


LOOK_MAX = 200          # карточек в списке «Нужно посмотреть»


def summary(conn, crystal) -> dict:
    """Строки сводки: {changed, newer, look} и look_cards — свои карточки, где обе стороны изменили одно поле
    (ref, label; до LOOK_MAX): их список под «Показать» (10.9, export-lists-6)."""
    from .outgoing import _label
    found = rows(conn, crystal)
    look = [r for r in found if r["what"] == "clash"]
    return {"changed": sum(1 for r in found if r["what"] == "changed"),
            "newer": sum(1 for r in found if r["what"] == "newer"),
            "look": len(look),
            "look_cards": [{"ref": f"atm:{r['mine']}", "label": _label(r["own"]) or f"atm:{r['mine']}"}
                           for r in look[:LOOK_MAX]]}


def _origins(old: dict, new: dict, by: dict) -> dict[str, str]:
    """Происхождение полей, которые своя карточка берёт у облачной: человек, который их поставил там (person:<uid>),
    иначе служба (service)."""
    out = {}
    for name in set(old) | set(new):
        if old.get(name) != new.get(name) and name in new:
            out[name] = by.get(name) if str(by.get(name) or "").startswith("person:") else "service"
    return out


def _current(conn, atom_id) -> dict | None:
    row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()
    return row[0] if row else None


def _take_home(conn, store, row: dict, body: dict, *, agent: str, cloud_verified: bool) -> bool:
    """Своя карточка получает поля облачной (объединение по полям): одна ревизия; поля вне bib и bib_en — свои.
    Проверенная своя карточка, получившая поля непроверенной облачной, — снова черновик (auto_verified): «Верно»
    человека относится к его тексту, не к чужому полю (cards-programs-1)."""
    from . import check
    from .check import Proposal
    own = row["own"]
    new = {**own, "bib": body.get("bib") or {}}
    if body.get("bib_en"):
        new["bib_en"] = body["bib_en"]
    else:
        new.pop("bib_en", None)
    if _wire(new) == _wire(own):
        return False
    revision_n = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (row["mine"],)).fetchone()[0]
    by = row["cloud_body"].get("bib_by") or {}
    result = check.submit(conn, store, None, [Proposal("atom", {k: v for k, v in new.items() if k != "bib_by"},
                                                       row["mine"], base_revision=revision_n)],
                          agent=agent, origins=_origins(own.get("bib") or {}, new["bib"], by))
    if result.state != "approved":
        return False
    if row["own_status"] == "verified" and not cloud_verified:
        records.set_status(conn, "atom", row["mine"], "auto_verified", agent=agent, reason="card_sync")
    return True


def update(conn, store, crystal, *, agent: str) -> dict:
    """«Обновить»: свои карточки строки «новее» получают поля облачных. Ничего не уходит. {done, skipped}."""
    done = skipped = 0
    for row in rows(conn, crystal):
        if row["what"] != "newer":
            continue
        try:
            with conn.transaction():
                taken = _take_home(conn, store, row, merged(row["base"], row["own"], row["cloud_body"]), agent=agent,
                                   cloud_verified=row["cloud_status"] == "verified")
                if same(_current(conn, row["mine"]), row["cloud_body"]):
                    shared(conn, row["pair"], _cloud_head(conn, row["cloud"]))
            if taken:
                done += 1
            else:
                skipped += 1
        except Exception:                          # noqa: BLE001 — одна карточка не останавливает остальные
            skipped += 1
    return {"done": done, "skipped": skipped}


SEND_MAX = 200          # карточек в одной единице отправки (sync_docs.RECORDS_MAX — не меньше)


def _signature(conn, text_signatures, home, state, ids, crystal, row: dict, record: dict) -> dict | None:
    """The envelope of one card edit that «Отправить» sends, or None: a signature never stops the text."""
    try:
        cloud = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (row["cloud"],)).fetchone()
        mine = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (row["mine"],)).fetchone()
        if cloud is None or mine is None:
            return None
        return text_signatures.sign(conn, home, record=record["id"], base=str(ids.revision_wire(cloud[0])),
                                    as_=text_signatures.role(conn, mine[0]),
                                    text=text_signatures.text_key(conn, crystal, record["payload"], ids))
    except Exception:                                      # noqa: BLE001 — the card leaves without a signature
        return None


def _push(sync, conn, transport, remote, offered, records_: list) -> tuple[dict, dict | None]:
    """One unit of card edits to the server: (unit, its answer or None)."""
    from .ids import uuid7
    unit = {"id": str(uuid7()), "reason": "document cards", "records": records_}
    answer = sync._call(transport, "POST", "/api/v1/sync/push", json_body={
        "format": sync.FORMAT, "base": str(remote.base), "crystal": str(remote.crystal), "units": [unit],
        "features": list(sync.CLIENT_FEATURES),
        **({"installation": inst} if (inst := sync.installation(conn, remote)) else {}),
        **({"ontology": {k: offered[k] for k in ("digest", "generation")}} if offered else {})})
    return unit, next((u for u in (sync._format(answer.json()).get("units") or []) if u.get("id") == unit["id"]),
                      None)


def _refused_at(report: dict | None, size: int) -> set[int]:
    """The records of a refused unit its report names (@s<i>, items[<i>]), as sync._split_refused reads them; empty
    when a violation is about the unit as a whole."""
    from .sync import _AT_RECORD
    at: set[int] = set()
    for issue in (report or {}).get("issues") or []:
        if not isinstance(issue, dict) or issue.get("severity") != "violation":
            continue
        m = _AT_RECORD.match(str(issue.get("where") or ""))
        if m is None or int(m.group(1) or m.group(2)) >= size:
            return set()
        at.add(int(m.group(1) or m.group(2)))
    return at


def send(conn, name: str, store, transport=None, *, agent: str) -> dict:
    """«Отправить»: изменённые свои карточки уходят правками облачных карточек одним запросом (до SEND_MAX в
    единице), каждая от своей основной ревизии; изменённая с обеих сторон — объединением по полям, и своя карточка
    получает поля облачной. clash не уходит: «Нужно посмотреть». Только с сетью: в очередь ничего не встаёт.
    {sent, accepted, rejected}. Поля облачной карточки, которых она не шлёт, сервер оставляет сам; прежний сервер
    стёр бы их: такая карточка не уходит (rejected), а если уходить больше нечему — отказ card_home_old."""
    from . import outgoing, person_keys, sync, text_signatures
    from .sync_ids import Ids
    from .ids import uuid7
    remote = sync.get(conn, name)
    transport = transport or sync.transport_for(conn, name)
    state = sync._state(conn, remote, transport)
    ids = Ids(conn, remote.id, remote.crystal)
    chosen = [r for r in rows(conn, remote.crystal) if r["what"] == "changed"]
    sent = accepted = rejected = 0
    held = False                                           # a card an older server would cut stayed here
    keeps = "card_home" in (state.get("features") or [])
    offered = state.get("ontology")
    signs = text_signatures.can_sign(state)
    for start in range(0, len(chosen), SEND_MAX):
        part = chosen[start:start + SEND_MAX]
        records_, by_wire = [], {}
        for row in part:
            # the server's number of the cloud head, not the local one (documents-pages-2): a copy of a server
            # restored from an older backup numbers its revisions otherwise; a lost head cannot be edited
            try:
                base_n, lost = sync._server_n(conn, row["cloud"], row["cloud_n"])
            except sync.SyncError:
                base_n, lost = row["cloud_n"], True
            if lost:
                rejected += 1
                continue
            if not keeps and sync.would_lose(sync.home_there(conn, remote, row["cloud"], base_n)):
                held, rejected = True, rejected + 1
                continue
            body = merged(row["base"], row["own"], row["cloud_body"])
            # «Проверено» and the signature belong to the text the person has: a merge by fields carries a field of
            # the cloud card nobody checked here, so it leaves as a draft and unsigned (10.4 point 4; cards-programs-1)
            whole = same(body, row["own"])
            wired = _wire(body)
            payload = {**row["cloud_body"], "bib": wired["bib"]}
            if wired.get("bib_en"):
                payload["bib_en"] = wired["bib_en"]
            else:
                payload.pop("bib_en", None)
            # the name follows the fields, as check._card_body makes it at home (export-lists-4)
            label = cards.label(payload["bib"], payload.get("bib_en"))     # not «name»: the pull below needs it
            if label and payload["bib"].get("title"):
                payload["label"] = label
            by = dict(row["cloud_body"].get("bib_by") or {})
            own_by = cards.wire(row["own"]).get("bib_by") or {}
            for (block, field), _ in diff(row["cloud_body"], payload).items():
                if block == "bib" and field in own_by:
                    by[field] = own_by[field]
            payload["bib_by"] = {k: v for k, v in by.items() if k in payload["bib"]}
            if not payload["bib_by"]:
                payload.pop("bib_by")
            text, _ = outgoing.wire(payload)
            revision = uuid7()
            wire_id = str(ids.record_wire(row["cloud"]))
            by_wire[str(revision)] = (row, body)
            record = {"id": wire_id, "revision": str(revision), "n": base_n + 1, "base": base_n,
                      "payload": ids.body_out(text),
                      # nothing is taken out: the own card has its own such fields, they are never compared
                      **({"home_removed": []} if keeps else {}),
                      # the person marked the own card as right: the server keeps «Проверено», as the push does
                      **({"checked": True} if row["own_status"] == "verified" and whole else {})}
            if signs and whole:
                # signed as the push signs (export-lists-1): over the text that leaves, from the cloud head, with the
                # role of the own current revision; the new revision is not stored here, so sign_revision cannot
                envelope = _signature(conn, text_signatures, person_keys.HOME[0], state, ids, remote.crystal, row,
                                      record)
                if envelope is not None:
                    record["signature"] = envelope
            records_.append(record)
        if not records_:
            continue
        sent += len(records_)
        unit, got = _push(sync, conn, transport, remote, offered, records_)
        if got is not None and got.get("state") != "accepted":
            # one card the server does not take does not hold back the others (documents-pages-2): the records the
            # report names stay refused, the rest is sent once more as a new unit, as the push splits a unit
            refused = _refused_at(got.get("report"), len(records_))
            rest = [r for i, r in enumerate(records_) if i not in refused]
            if refused and rest:
                rejected += len(records_) - len(rest)
                records_ = rest
                by_wire = {k: v for k, v in by_wire.items() if k in {r["revision"] for r in rest}}
                unit, got = _push(sync, conn, transport, remote, offered, records_)
        if got is None or got.get("state") != "accepted":
            rejected += len(records_)
            continue
        accepted += len(records_)
        # the server's changeset is this unit: it left from here, so the pulled revisions stay mine (export-lists-1)
        text_signatures.written(conn, unit["id"], "sent")
        text_signatures.reclaim(conn)
        # the own card gains the cloud card's fields of a merge by fields: both are one text again
        for wire_revision, (row, body) in by_wire.items():
            try:
                with conn.transaction():
                    _take_home(conn, store, row, body, agent=agent, cloud_verified=False)
                    if same(_current(conn, row["mine"]), body):
                        shared(conn, row["pair"], wire_revision)
            except Exception:                      # noqa: BLE001 — the cloud card is sent; the own one waits
                pass
    if held and not sent:
        raise sync.card_home_old()
    if sent:
        try:                                       # the new revisions, or what a refusal names, come into the copy
            sync.pull(conn, name, transport, store=store)
        except sync.SyncError:
            pass
    return {"sent": sent, "accepted": accepted, "rejected": rejected}
