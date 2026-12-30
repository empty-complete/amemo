"""Явные пары и автоматическое объединение (план 2026-12-15-amemo-duplicates, решение 7; рецензия C1 и H1).

Явная пара (clear_blocker) — одно название после обрезки и регистра (знаки и цифры остаются), один вид и кристалл,
равные коды и файлы, где они есть у обеих, у человека — имя из двух слов, общее независимое свидетельство, одни и те
же ссылки из записей человека, без противоречия. Явные пары человек объединяет одним действием; Каталист сам — при
включённой настройке (включена сразу, 0095) и только уже проверенные записи без пунктов очереди (C1)."""
import uuid

import pytest
from psycopg.types.json import Jsonb

from amemo import api, crystals, db, duplicates, identity, lookup, merges, needs, records, way_back
from amemo.maintenance import runs
from merge_support import OWNER, PERSON, active_links, edit, link, put as put_any, status


@pytest.fixture
def kb(pg):
    """Обход здесь только предлагает; объединять сам Каталист начинает в auto_on."""
    db.prepare(pg)
    runs.set_flags(pg, auto_merge=False)
    return pg


def put(kb, body, agent="model:cowork", crystal=None, status="auto_verified"):
    """Запись модели, уже прошедшая автопроверку: только такие объединяет модель (C1)."""
    return put_any(kb, body, agent=agent, crystal=crystal, status=status)


def project(kb, label="Метеостанция"):
    return put(kb, {"kind": "project", "label": {"ru": label}})


def pair(kb, body_a=None, body_b=None, about=True):
    """Две записи одного человека с общим свидетельством (о чём — один проект)."""
    p = project(kb) if about else None
    extra = {"about": [f"atm:{p}"]} if p else {}
    a = put(kb, {**OWNER, "key": "palchikovsky_vv", "summary_plain": {"ru": "Главный инженер проекта."}, **extra,
                 **(body_a or {})})
    b = put(kb, {**OWNER, "key": "palchikovsky", "summary_plain": {"ru": "Подписал акт приёмки."}, **extra,
                 **(body_b or {})})
    return a, b


def merged(kb) -> int:
    return kb.execute("SELECT count(*) FROM record_merge WHERE undone_at IS NULL").fetchone()[0]


def queued(kb) -> list:
    return [r[0] for r in kb.execute("SELECT details FROM review_item WHERE reason = 'duplicate' "
                                     "AND state IN ('queued', 'claimed') ORDER BY created_at")]


def body(kb, record_id) -> dict:
    return kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]


def batch_of(kb, merge: dict) -> str:
    """The changeset of a merge: what the feed gives to «Отменить пакет»."""
    return str(kb.execute("SELECT changeset_id FROM record_merge WHERE id = %s", (merge["id"],)).fetchone()[0])


def auto_on(kb):
    runs.set_flags(kb, auto_merge=True)


# --- без настройки обход только предлагает ---

def test_setting_is_on_in_a_new_base(pg):
    db.prepare(pg)
    assert runs.state(pg)["auto_merge"] is True and duplicates.auto_setting(pg) is True


def test_scan_only_proposes_and_the_owner_pair_is_in_the_clear_group(kb):
    a, b = pair(kb)
    out = duplicates.scan(kb)
    assert out["merged"] == [] and out["clear"] == 1 and merged(kb) == 0
    [d] = queued(kb)
    assert d["clear"] is True and d["pair"] == f"atm:{a}"
    [g] = duplicates.clear_group(kb)
    assert (g["survivor"]["ref"], g["retired"]["ref"]) == (f"atm:{a}", f"atm:{b}")


def test_one_action_merges_the_clear_group_and_each_merge_undoes(kb):
    a, b = pair(kb)
    c = put(kb, {"kind": "person", "label": {"ru": "Иванов Пётр"}})
    d = put(kb, {"kind": "person", "label": {"ru": "Иванов П."}})
    duplicates.scan(kb)
    shown = [{"item": g["item"], "version": g["version"]} for g in duplicates.clear_group(kb)]
    done = duplicates.merge_clear(kb, agent=PERSON, items=shown)
    assert [(m["survivor"], m["retired"]) for m in done["merged"]] == [(f"atm:{a}", f"atm:{b}")]
    assert status(kb, b) == "superseded" and status(kb, d) != "superseded" and status(kb, c) != "superseded"
    merges.undo(kb, done["merged"][0]["id"], agent=PERSON)
    assert status(kb, b) == "auto_verified"


def test_catalyst_merges_a_clear_pair_only_when_turned_on_and_it_can_be_undone(kb):
    a, b = pair(kb)
    auto_on(kb)
    out = duplicates.scan(kb)
    [m] = out["merged"]
    assert (m["survivor"], m["retired"]) == (f"atm:{a}", f"atm:{b}") and status(kb, b) == "superseded"
    text = lookup.get(kb, "atom", a)["summary_plain"]["ru"]
    assert "Главный инженер проекта." in text and "Подписал акт приёмки." in text
    merges.undo(kb, m["id"], agent=PERSON)
    assert status(kb, b) == "auto_verified"


def test_different_of_the_person_holds_through_a_third_card(kb):
    """Two cards the person parted are both clear pairs with a third one: the first joins it, the other does not."""
    a, b = pair(kb)
    c = put(kb, {**OWNER, "summary_plain": {"ru": "Вёл надзор."}, "about": body(kb, b)["about"]})
    duplicates.mark_distinct(kb, b, c, agent=PERSON, reason="Отец и сын.")
    auto_on(kb)
    [done] = duplicates.scan(kb)["merged"]
    assert done["survivor"] == f"atm:{a}"
    [left] = {f"atm:{b}", f"atm:{c}"} - {done["retired"]}
    assert duplicates.scan(kb)["merged"] == [] and status(kb, left[4:]) == "auto_verified"
    with pytest.raises(merges.MergeError) as e:                          # and once more under the lock
        merges.merge(kb, a, left, agent=duplicates.CATALYST, auto=True, rule="same_name")
    assert (e.value.code, e.value.why) == ("merge_not_clear", "person")


def test_the_feed_names_the_merge_and_its_one_button_undoes_all_of_it(kb):
    """«Отменить пакет» of the feed on a merge of the Catalyst: the second record is live again with its text, the
    redirect is gone and its links are back (spec «Объединить»: «отменяется одной кнопкой»)."""
    a, b = pair(kb)
    c = put(kb, {"kind": "project", "label": {"ru": "Мост"}})
    link(kb, "used_in", b, c)
    before = lookup.get(kb, "atom", a)["summary_plain"]
    links_b = active_links(kb, b)
    auto_on(kb)
    cs = batch_of(kb, duplicates.scan(kb)["merged"][0])
    events = api.changes(kb)["events"]
    batch = [e for e in events if e.get("changeset") == cs]
    assert {e["type"] for e in batch} == {"revision", "link_created"} and all(e["merge"] is True for e in batch)
    assert not any(e.get("merge") for e in events if e.get("changeset") != cs)

    out = api.revert_changeset(kb, cs, agent=PERSON)
    assert out["reverted"] == cs and set(out["restored"]) == {f"atm:{a}", f"atm:{b}"}
    assert out["retired"] == out["skipped"] == out["declined"] == [] and out["links"] >= 2
    assert status(kb, b) == "auto_verified" and records.merged_into(kb, b) is None and merged(kb) == 0
    assert lookup.get(kb, "atom", a)["summary_plain"] == before and active_links(kb, b) == links_b
    with pytest.raises(merges.MergeError) as again:
        api.revert_changeset(kb, cs, agent=PERSON)
    assert again.value.code == "merge_not_undoable" and again.value.why == "already_undone"


def test_the_records_taken_apart_are_merged_again_until_one_of_them_changes(kb):
    a, b = pair(kb)
    auto_on(kb)
    cs = batch_of(kb, duplicates.scan(kb)["merged"][0])
    call, together = needs.Call(kb, identity.ensure(kb, PERSON), PERSON), body(kb, a)
    for _ in range(2):
        assert api.revert_changeset(kb, cs, agent=PERSON)["undoable"] is True
        assert status(kb, b) == "auto_verified" and merged(kb) == 0
        out = way_back.undo(call, uuid.UUID(cs))
        assert (out["undone"], out["skipped"]) == (2, [])
        assert status(kb, b) == "superseded" and records.merged_into(kb, b) == a and merged(kb) == 1
        assert body(kb, a) == together
        with pytest.raises(needs.NeedError) as twice:
            way_back.undo(call, uuid.UUID(cs))
        assert twice.value.code == "already_undone"
    api.revert_changeset(kb, cs, agent=PERSON)
    edit(kb, b, {**OWNER, "summary_plain": {"ru": "Новый текст."}}, agent=PERSON)
    with pytest.raises(needs.NeedError) as e:
        way_back.undo(call, uuid.UUID(cs))
    assert e.value.code == "changed_since"
    assert e.value.extra == {"skipped": [{"ref": f"atm:{b}", "code": "changed_since"}]}
    assert status(kb, b) != "superseded" and merged(kb) == 0


def test_a_merge_whose_record_was_edited_since_is_undone_and_the_edit_stays(kb):
    a, b = pair(kb)
    auto_on(kb)
    cs = batch_of(kb, duplicates.scan(kb)["merged"][0])
    edit(kb, a, {**OWNER, "summary_plain": {"ru": "Новый текст."}}, agent=PERSON)
    out = api.revert_changeset(kb, cs, agent=PERSON)
    assert out["undoable"] is False                       # the text the merge had written is no more: no way forward
    assert status(kb, b) == "auto_verified" and records.merged_into(kb, b) is None
    assert body(kb, a)["summary_plain"] == {"ru": "Новый текст."}


def test_a_team_server_never_merges(kb):
    pair(kb)
    auto_on(kb)
    kb.execute("INSERT INTO meta (key, value) VALUES ('team', %s)", (Jsonb({"since": "2026-12-15T00:00:00Z"}),))
    assert duplicates.auto_setting(kb) is False
    assert duplicates.scan(kb, auto=True)["merged"] == []


# --- что не явно (H1) ---

@pytest.mark.parametrize("x, y", [("C++", "C#"), ("C", "C++"), (".NET", "NET")])
def test_names_differing_only_in_symbols_are_not_clear(kb, x, y):
    p = project(kb)
    a = put(kb, {"kind": "software", "label": {"ru": x}, "about": [f"atm:{p}"]})
    b = put(kb, {"kind": "software", "label": {"ru": y}, "about": [f"atm:{p}"]})
    auto_on(kb)
    duplicates.scan(kb)
    assert status(kb, a) != "superseded" and status(kb, b) != "superseded"
    assert duplicates.clear_blocker(kb, a, b) == "label"


def test_two_people_with_one_full_name_and_no_shared_evidence_are_not_clear(kb):
    a, b = pair(kb, about=False)
    assert duplicates.clear_blocker(kb, a, b) == "evidence"


def test_a_surname_alone_is_not_a_clear_person(kb):
    p = project(kb)
    a = put(kb, {"kind": "person", "label": {"ru": "Петров"}, "about": [f"atm:{p}"]})
    b = put(kb, {"kind": "person", "label": {"ru": "Петров"}, "about": [f"atm:{p}"]})
    assert duplicates.clear_blocker(kb, a, b) == "name_words"


def test_documents_with_a_generic_title_and_other_files_are_not_clear():
    doc = {"kind": "document", "label": {"ru": "Протокол совещания"}}
    one = {**doc, "attachments": [{"object": "obj:a", "object_version": 1, "digest": "sha256:1"}]}
    two = {**doc, "attachments": [{"object": "obj:b", "object_version": 1, "digest": "sha256:2"}]}
    assert duplicates.payload_blocker(one, two, "thing") == "files"
    assert duplicates.payload_blocker(one, dict(one), "thing") is None
    assert duplicates.payload_blocker(one, doc, "thing") is None            # файл только у одной — не мешает


def test_editions_that_differ_in_codes_are_not_clear(kb):
    p = project(kb)
    a = put(kb, {"kind": "document", "label": {"ru": "СП 20.13330"}, "codes": ["сп 20.13330.2016"], "about": [f"atm:{p}"]})
    b = put(kb, {"kind": "document", "label": {"ru": "СП 20.13330"}, "codes": ["сп 20.13330.2011"], "about": [f"atm:{p}"]})
    assert duplicates.clear_blocker(kb, a, b) == "codes"


def test_a_record_a_person_cites_is_not_clear(kb):
    a, b = pair(kb)
    put(kb, {"kind": "note", "label": {"ru": "Звонок"}, "body": {"ru": "Договорились."}, "about": [f"atm:{b}"]},
        agent=PERSON, status="verified")
    assert duplicates.clear_blocker(kb, a, b) == "cited"
    auto_on(kb)
    assert duplicates.scan(kb)["merged"] == []


def test_other_crystal_is_not_a_pair(kb):
    put(kb, dict(OWNER))
    work = crystals.create(kb, "Работа", agent=PERSON)["id"]
    put(kb, dict(OWNER), crystal=work)
    assert duplicates.scan(kb)["pairs"] == 0


def test_two_notes_with_one_title_are_not_found(kb):
    put(kb, {"kind": "note", "label": {"ru": "Итоги недели"}, "body": {"ru": "А."}})
    put(kb, {"kind": "note", "label": {"ru": "Итоги недели"}, "body": {"ru": "Б."}})
    assert duplicates.pairs(kb) == []


def test_initials_only_are_proposed_one_by_one(kb):
    pair(kb, {}, {"label": {"ru": "В. В. Пальчиковский"}})
    out = duplicates.scan(kb)
    assert out["clear"] == 0 and [q["rule"] for q in out["queued"]] == ["initials"]


def test_a_record_edited_by_a_person_is_not_merged_by_catalyst(kb):
    a, b = pair(kb)
    edit(kb, b, body(kb, b) | {"summary_plain": {"ru": "Подписал акт приёмки сам."}}, agent=PERSON)
    auto_on(kb)
    assert duplicates.scan(kb)["merged"] == []


def test_pending_revision_blocks_catalyst(kb):
    a, b = pair(kb)
    records.commit(kb, [records.Item("atom", body(kb, b) | {"tags": ["x"]}, b, review_state="pending")],
                   agent="model:other")
    auto_on(kb)
    assert duplicates.scan(kb)["merged"] == []


def test_distinct_and_undone_pairs_are_not_merged_again(kb):
    a, b = pair(kb)
    auto_on(kb)
    [m] = duplicates.scan(kb)["merged"]
    merges.undo(kb, m["id"], agent=PERSON)
    assert duplicates.clear_blocker(kb, a, b) == "undone" and duplicates.scan(kb)["merged"] == []


def test_contradicting_numbers_and_links_are_not_clear(kb):
    a, b = pair(kb, {"summary_plain": {"ru": "Родился в 1961 году."}}, {"summary_plain": {"ru": "Родился в 1958 году."}})
    assert duplicates.clear_blocker(kb, a, b) == "contradiction:numbers"
    c, d = pair(kb, {"key": "x1"}, {"key": "x2"})
    link(kb, "contradicts", c, d)
    assert duplicates.clear_blocker(kb, c, d) == "contradiction:contradicts"


def test_scan_is_idempotent(kb):
    pair(kb)
    first = duplicates.scan(kb)
    second = duplicates.scan(kb)
    assert len(first["queued"]) == 1 and second["queued"] == [] and second["pairs"] == 0


# --- C1: модель не обходит проверку человеком ---

def _item(kb, record_id, reason):
    from amemo import review
    rev = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
    kb.execute("INSERT INTO agent (id) VALUES ('model:cowork') ON CONFLICT DO NOTHING")
    return review.insert_item(kb, "atom", record_id, rev, reason, changeset_id=None, details={}, agent="model:cowork",
                              at=kb.execute("SELECT now()").fetchone()[0])["id"]


def _open(kb, record_id):
    return [r for (r,) in kb.execute("SELECT reason FROM review_item WHERE record_id = %s "
                                     "AND state IN ('queued', 'claimed') ORDER BY reason", (record_id,))]


def test_c1_a_record_waiting_for_a_person_is_not_merged(kb):
    a, b = pair(kb)
    records.set_status(kb, "atom", b, "needs_review", agent="model:cowork")
    _item(kb, b, "high_risk")
    auto_on(kb)
    assert duplicates.scan(kb)["merged"] == [] and status(kb, b) == "needs_review"
    assert "high_risk" in _open(kb, b)


def test_c1_a_draft_is_not_merged(kb):
    a, b = pair(kb)
    records.set_status(kb, "atom", b, "draft", agent="model:cowork")
    auto_on(kb)
    assert duplicates.scan(kb)["merged"] == [] and status(kb, b) == "draft"


def test_c1_an_open_item_of_any_reason_blocks_a_model_merge(kb):
    a, b = pair(kb)
    item = _item(kb, a, "audit")
    with pytest.raises(merges.MergeError) as e:
        merges.merge(kb, a, b, agent="model:catalyst", auto=True, rule="same_name")
    assert e.value.code == "merge_not_clear" and e.value.why == "review_item"
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (item,)).fetchone()[0] == "queued"


def test_c1_a_model_merge_never_raises_the_survivor_status(kb):
    a, b = pair(kb)
    records.set_status(kb, "atom", a, "verified", agent="model:verifier")
    done = merges.merge(kb, a, b, agent="model:catalyst", auto=True, rule="same_name")
    assert status(kb, a) == "auto_verified"
    merges.undo(kb, done["id"], agent=PERSON)
    assert status(kb, a) == "verified" and status(kb, b) == "auto_verified"


# --- M4: обход постраничный и говорит, когда остановился ---

def test_m4_the_scan_stops_after_its_limit_and_says_so(kb, monkeypatch):
    monkeypatch.setattr(duplicates, "PAIRS_MAX", 2)
    for i in range(3):
        put(kb, {"kind": "organization", "label": {"ru": f"Фирма {i}"}})
        put(kb, {"kind": "organization", "label": {"ru": f"Фирма {i}"}})
    first = duplicates.scan(kb)
    assert first["pairs"] == 2 and first["stopped"] is True
    second = duplicates.scan(kb)
    assert second["pairs"] == 1 and second["stopped"] is False


# --- D0, D1 третьей перепроверки: кнопка и чат — один поиск, кандидаты пачками, срок ---

def _namesakes_then_a_pair(kb):
    """Семь «Иван …» дают 21 кандидата с общим словом и без признака; настоящая пара записана после них."""
    for surname in ("Абрамов", "Белов", "Волков", "Глебов", "Демин", "Ершов", "Жуков"):
        put(kb, {"kind": "person", "label": {"ru": f"Иван {surname}"}})
    a = put(kb, {"kind": "person", "label": {"ru": "Пальчиковский Виктор Викторович"}})
    b = put(kb, {"kind": "person", "label": {"ru": "Пальчиковский Виктор Викторович"}})
    return a, b


def test_d0_the_scan_finds_a_real_pair_behind_its_limit_of_candidates(kb, monkeypatch):
    """D0: «Найти дубликаты» проверяет признак у кандидатов пачками, пока не наберёт пары или кандидаты не кончатся;
    пара за первыми PAIRS_MAX + 1 кандидатами находится, а не «Новых дубликатов нет»."""
    monkeypatch.setattr(duplicates, "PAIRS_MAX", 3)
    monkeypatch.setattr(duplicates, "SEARCH_BATCH", 4)
    a, b = _namesakes_then_a_pair(kb)
    done = duplicates.scan(kb, auto=False)
    assert done["pairs"] == 1 and done["stopped"] is False
    assert [(q["pair"], q["record"]) for q in done["queued"]] == [(f"atm:{a}", f"atm:{b}")]


def test_d1_a_search_cut_by_time_says_it_checked_only_part(kb, monkeypatch):
    """D1: поиск не дольше срока; прерванный — «проверена часть записей» (stopped), а не «дубликатов нет»."""
    monkeypatch.setattr(duplicates, "SEARCH_BATCH", 4)
    monkeypatch.setattr(duplicates, "SEARCH_SECONDS", 0)
    _namesakes_then_a_pair(kb)
    found, cut = duplicates.find(kb)
    assert found == [] and cut is True
    done = duplicates.scan(kb, auto=False)
    assert done["pairs"] == 0 and done["stopped"] is True
    assert kb.execute("SELECT current_setting('statement_timeout')").fetchone()[0] == "0"


def test_e1_a_search_cut_by_time_goes_on_where_it_stopped(kb, monkeypatch):
    """E1: прерванный по сроку поиск запоминает последнюю проверенную пару кандидатов, и следующий (кнопка или обход
    Каталиста) начинает после неё: пара за местом остановки находится, а «найдите снова» не проверяет одно и то же.
    Дошедший до конца списка поиск закончил круг: место забывается, и он говорит, что проверено всё (stopped false),
    а не «проверена часть записей» без конца."""
    monkeypatch.setattr(duplicates, "SEARCH_BATCH", 4)
    monkeypatch.setattr(duplicates, "SEARCH_SECONDS", 0)          # каждый поиск успевает одну пачку
    a, b = _namesakes_then_a_pair(kb)
    total = kb.execute(f"SELECT count(*) FROM ({duplicates._candidates_sql()}) c",
                       {"live": list(duplicates.LIVE)}).fetchone()[0]
    assert total > duplicates.SEARCH_BATCH                         # одной пачкой пару не достать
    queued, positions, stopped = [], [], []
    for _ in range(-(-total // duplicates.SEARCH_BATCH) + 1):      # пачки круга и ещё один поиск: кандидаты кончились
        done = duplicates.scan(kb, auto=False)
        queued += [(q["pair"], q["record"]) for q in done["queued"]]
        positions.append(duplicates._position(kb))
        stopped.append(done["stopped"])
    assert queued == [(f"atm:{a}", f"atm:{b}")]
    assert len(set(positions[:-1])) == len(positions) - 1          # каждый поиск шёл дальше прошлого
    assert stopped[-1] is False and positions[-1] is None and all(stopped[:-1])
    again = duplicates.scan(kb, auto=False)                         # новый круг — с начала
    first = kb.execute(f"SELECT * FROM ({duplicates._candidates_sql()}) c",
                       {"live": list(duplicates.LIVE)}).fetchall()[duplicates.SEARCH_BATCH - 1]
    assert again["stopped"] is True and duplicates._position(kb) == (str(first[0]), str(first[1]))


def test_e1_a_scan_refused_before_its_pairs_finds_them_again(kb, monkeypatch):
    """Приказ из разговора (check) прервали: место поиска прежнее, иначе найденные им пары ждали бы нового круга."""
    a, b = pair(kb)
    monkeypatch.setattr(duplicates, "SEARCH_SECONDS", 0)

    def refuse():
        raise RuntimeError("the person stopped it")

    with pytest.raises(RuntimeError):
        duplicates.scan(kb, check=refuse)
    assert queued(kb) == [] and duplicates._position(kb) is None
    # and a round that began after a saved place and came to its end
    place = tuple(str(uuid.UUID(int=n)) for n in (0, 1))
    duplicates._keep_position(kb, place)
    monkeypatch.setattr(duplicates, "SEARCH_SECONDS", 60)
    with pytest.raises(RuntimeError):
        duplicates.scan(kb, check=refuse)
    assert queued(kb) == [] and duplicates._position(kb) == place
    assert [(q["pair"], q["record"]) for q in duplicates.scan(kb)["queued"]] == [(f"atm:{a}", f"atm:{b}")]


def test_the_switch_turned_off_during_a_scan_ends_its_joins(kb, monkeypatch):
    real, called = merges.merge, []

    def merge(*args, **more):
        out = real(*args, **more)
        called.append(out)
        runs.set_flags(kb, auto_merge=False)
        return out

    pair(kb)
    about = {"about": [f"atm:{project(kb, 'Мост')}"]}
    for text in ("Ведёт журнал.", "Сдал отчёт."):
        put(kb, {"kind": "person", "label": {"ru": "Лебедев К.Н."}, "summary_plain": {"ru": text}, **about})
    auto_on(kb)
    monkeypatch.setattr(merges, "merge", merge)
    assert len(duplicates.scan(kb)["merged"]) == len(called) == 1


def test_e1_a_narrower_catalyst_pass_keeps_the_buttons_position(kb, monkeypatch):
    """Обход Каталиста видит меньше кристаллов, чем кнопка: у него своё место, и его конец круга не стирает место
    кнопки, а кнопка продолжает с того места, где остановилась."""
    from amemo import visibility

    monkeypatch.setattr(duplicates, "SEARCH_BATCH", 4)
    monkeypatch.setattr(duplicates, "SEARCH_SECONDS", 0)
    _namesakes_then_a_pair(kb)
    duplicates.scan(kb, auto=False)
    button = duplicates._position(kb)
    assert button is not None
    with visibility.using([uuid.uuid4()]):                          # кристалл, где записей нет: круг кончается сразу
        assert duplicates._position(kb) is None
        narrow = duplicates.scan(kb, auto=False)
        assert narrow["stopped"] is False
    assert duplicates._position(kb) == button


# --- D1 перепроверки: разные файлы и одна папка ---

def _in_folder(kb, record_id, folder="Встречи"):
    from amemo import api
    api.record_folder(kb, f"atm:{record_id}", folder, agent=PERSON)


def test_d1_two_documents_with_other_source_files_are_not_clear():
    doc = {"kind": "document", "label": {"ru": "Протокол совещания"}}
    one = {**doc, "sources": [{"object": "obj:a", "object_version": 1}]}
    two = {**doc, "sources": [{"object": "obj:b", "object_version": 1}]}
    assert duplicates.payload_blocker(one, two, "thing") == "sources"
    in_about = {**doc, "about": ["obj:c"]}
    assert duplicates.payload_blocker(one, in_about, "thing") == "sources"
    assert duplicates.payload_blocker(one, dict(one), "thing") is None


def test_d1_records_about_different_things_are_not_clear():
    a = {"kind": "person", "label": {"ru": "Иван Петров"}, "about": ["atm:x"]}
    b = {"kind": "person", "label": {"ru": "Иван Петров"}, "about": ["atm:y"]}
    assert duplicates.payload_blocker(a, b, "person") == "about"


def test_d1_one_folder_is_not_evidence_for_documents_and_people(kb):
    a = put(kb, {"kind": "document", "label": {"ru": "Протокол совещания"}})
    b = put(kb, {"kind": "document", "label": {"ru": "Протокол совещания"}})
    c = put(kb, {"kind": "person", "label": {"ru": "Иван Петров"}})
    d = put(kb, {"kind": "person", "label": {"ru": "Иван Петров"}})
    e = put(kb, {"kind": "organization", "label": {"ru": "ООО Ромашка"}})
    f = put(kb, {"kind": "organization", "label": {"ru": "ООО Ромашка"}})
    for x in (a, b, c, d, e, f):
        _in_folder(kb, x)
    assert duplicates.clear_blocker(kb, a, b) == "evidence"
    assert duplicates.clear_blocker(kb, c, d) == "evidence"
    assert duplicates.clear_blocker(kb, e, f) is None                 # у прочих вещей папка — свидетельство


def test_d1_people_of_different_organisations_are_not_clear(kb):
    a, b = pair(kb)
    org1 = put(kb, {"kind": "organization", "label": {"ru": "СМУ-1"}})
    org2 = put(kb, {"kind": "organization", "label": {"ru": "СМУ-2"}})
    link(kb, "part_of", a, org1)
    link(kb, "part_of", b, org2)
    assert duplicates.clear_blocker(kb, a, b) == "organization"



# --- D5 перепроверки: группа объединяет ровно показанное ---

def test_d5_an_empty_list_merges_nothing(kb):
    pair(kb)
    duplicates.scan(kb)
    assert duplicates.merge_clear(kb, agent=PERSON, items=[]) == {"merged": [], "skipped": []}
    assert merged(kb) == 0


def test_d5_only_the_shown_pairs_merge_and_a_changed_pair_refuses_all(kb):
    a, b = pair(kb)
    c, d = pair(kb, {"key": "x1", "label": {"ru": "Иванов Пётр"}}, {"key": "x2", "label": {"ru": "Иванов Пётр"}})
    duplicates.scan(kb)
    shown = {g["retired"]["ref"]: {"item": g["item"], "version": g["version"]} for g in duplicates.clear_group(kb)}
    assert set(shown) == {f"atm:{b}", f"atm:{d}"}
    edit(kb, d, body(kb, d) | {"tags": ["другое"]})                     # пара изменилась после показа
    with pytest.raises(duplicates.ClearChanged) as e:
        duplicates.merge_clear(kb, agent=PERSON, items=list(shown.values()))
    assert e.value.items == [shown[f"atm:{d}"]["item"]] and merged(kb) == 0
    done = duplicates.merge_clear(kb, agent=PERSON, items=[shown[f"atm:{b}"]])
    assert [m["retired"] for m in done["merged"]] == [f"atm:{b}"] and status(kb, d) != "superseded"


def test_d2_each_pair_of_the_group_says_what_tells_the_two_apart(kb):
    a, b = pair(kb)
    duplicates.scan(kb)
    [g] = duplicates.clear_group(kb)
    assert g["survivor"]["first_line"] == "Главный инженер проекта."
    assert g["retired"]["first_line"] == "Подписал акт приёмки."
    assert g["retired"]["kind"] == "person" and g["retired"]["sources"] == 0
    assert g["survivor"]["created_at"] <= g["retired"]["created_at"] and "folder" in g["retired"]


# --- D4 перепроверки: перенесённые программой записи человека ---

def test_d4_a_record_the_program_moved_in_counts_as_the_person(kb):
    a = put(kb, dict(OWNER), agent="model:amemo-migration")
    assert duplicates._touched_by_person(kb, a)
    b, _ = pair(kb)                                     # первый автор — модель-клиент, затем миграция: модель
    edit(kb, b, body(kb, b) | {"tags": ["люди"]}, agent="model:amemo-migration")
    assert not duplicates._touched_by_person(kb, b)


def test_d4_callers_cannot_take_a_program_name(tmp_path, capsys):
    from amemo import cli
    code = cli.main(["duplicates", "auto", "on"], env={"HOME": str(tmp_path), "AMEMO_AS_MODEL": "amemo-catalyst"})
    assert code == 2 and "belong to amemo itself" in capsys.readouterr().err


# --- E1 второй перепроверки: прямая связь не same_as — разные вещи ---

def test_e1_two_versions_linked_by_supersedes_are_not_clear(kb):
    a = put(kb, {"kind": "document", "label": {"ru": "Регламент работ"}})
    b = put(kb, {"kind": "document", "label": {"ru": "Регламент работ"}})
    link(kb, "supersedes", b, a)
    assert duplicates.clear_blocker(kb, a, b) == "linked:supersedes"


def test_e1_people_linked_by_see_also_are_not_clear_and_same_as_is_evidence(kb):
    a = put(kb, {"kind": "person", "label": {"ru": "Иван Петров"}})
    b = put(kb, {"kind": "person", "label": {"ru": "Иван Петров"}})
    link(kb, "see_also", a, b)
    assert duplicates.clear_blocker(kb, a, b) == "linked:see_also"
    c = put(kb, {"kind": "person", "label": {"ru": "Пётр Сидоров"}})
    d = put(kb, {"kind": "person", "label": {"ru": "Пётр Сидоров"}})
    assert duplicates.clear_blocker(kb, c, d) == "evidence"
    link(kb, "same_as", c, d)
    assert duplicates.clear_blocker(kb, c, d) is None


def test_other_values_under_one_external_id_key_are_not_clear():
    org = {"kind": "organization", "label": {"ru": "ООО Ромашка"}}
    one = {**org, "external_ids": {"inn": "7701000001"}}
    two = {**org, "external_ids": {"inn": "7701000002"}}
    assert duplicates.payload_blocker(one, two, "thing") == "external_ids"
    assert duplicates.payload_blocker(one, {**org, "external_ids": {"ogrn": "1"}}, "thing") is None


@pytest.mark.parametrize("incident", ["hidden", "human", "none"])
def test_delegated_auto_merge_protects_incident_links(kb, incident):
    from amemo.catalyst import scope

    a, b = pair(kb)
    target = project(kb, "Other project")
    edge = None
    if incident != "none":
        edge = link(kb, "see_also", b, target, agent=PERSON if incident == "human" else "model:cowork")
    allowed = frozenset(row[0] for row in kb.execute("SELECT id FROM atom") if incident != "hidden" or row[0] != target)
    with scope.operation(kb, runs.owner(), selection=scope.Selection(atoms=allowed), service=True):
        result = duplicates.scan(kb, auto=True)
    if incident == "none":
        assert [(m["survivor"], m["retired"]) for m in result["merged"]] == [(f"atm:{a}", f"atm:{b}")]
    else:
        assert not result["merged"] and merged(kb) == 0
        assert kb.execute("SELECT src_atom,dst_atom,retired_at FROM link WHERE id=%s", (edge,)).fetchone() == (
            b, target, None)
        assert status(kb, b) == "auto_verified"
