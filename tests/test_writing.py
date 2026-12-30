"""Как написана запись программы (amemo/check/writing.py, спецификация автопроверки, раздел «Как написана запись»).

Чистые функции — без базы: по одному случаю на код, правка судится по тому, что меняет, примеры навыка amemo-remember:
каждый «Good» проходит, каждый «Bad» отвергнут или замечен. На базе — кого судят: программу с внешнего входа, а не
человека, обмен и саму службу; старую запись можно исправить в одном месте. Входы — test_mcp, test_cli,
test_service_write, test_team_service."""
import json
import re
import unicodedata
from decimal import Decimal
from pathlib import Path

import pytest

from amemo import api, check, model_v1, records, textform, verbatim
from amemo.agents import install
from amemo.check import Proposal, level1, writing
from amemo.check.report import Report
from amemo.ids import uuid7
from amemo.limits import RUN_BYTES
from amemo.records import Item

pytest_plugins = ["test_service_write"]          # фикстура kb

MODEL, PERSON = "model:claude", "person:ann"
WORDS = Path(__file__).resolve().parents[1] / "web" / "src" / "i18n"
SKILL = install.skill_text("amemo-remember")
WALL = "The deck is made of larch planks. " * 25
SIZES = "The deck is 42 m long, 3.2 m wide and 180 mm thick."


def claim(**fields) -> dict:
    """Утверждение, к которому замечаний нет."""
    return {"kind": "fact", "label": {"en": "Deck of the Mill Lane footbridge"},
            "summary_plain": {"en": "What the deck is made of."}, "about": ["@bridge"], **fields}


def quoted(quote: str, **fields) -> dict:
    return {"path": "bridge/passport.md", "quote": quote, "selectors": [{"type": "heading", "value": "Deck"}], **fields}


def judged(payload: dict, before: dict | None = None, fields=()) -> dict[str, str]:
    """Замечания к телу: код → важность."""
    found = writing.judge(payload, fields=fields, before=before)
    return {f.code: f.severity for f in found}


# --- величины ---

@pytest.mark.parametrize("text, values", [
    ("Длина 42 м, ширина 3,2 м, масса 1 200 кг", {(42,), (Decimal("3.2"),), (1200,)}),
    ("Размер 1200 × 600 мм", {(1200, 600)}),
    ("Отметка +8,360 и R ≥ 0.9", {(Decimal("8.36"),), (Decimal("0.9"),)}),
    ("$R \\geq 5{,}2$ МПа", {(Decimal("5.2"),)}),
    ("Снова 42 м и ещё раз 42 м", {(42,)}),
    (r"[[atm:42mm\|Балка]] весит [[atm:weight|12 кг]]", {(12,)}),
    # даты, нормы, марки, счёт, код и адреса — не величины
    ("По СП 20.13330.2016, п. 5.3, с 2019 г. болт M10 ставят 3 раза; `42 мм`; https://a.example/42", set()),
    # номера мест: «5 ч» здесь — не часы, а «8 ч 30 мин» и «в т.ч. 5 кг» — величины
    ("По п. 5 ч. 2 ст. 10, п. 3 ч. 1 ст. 12, пп. 5.3–5.12 т. 4 л. 14; Art. 5 sec. 2, Table 3", set()),
    ("По п. 5 ч. 2 ст. 10 ждать 8 ч 30 мин и взять 12 кг, в т.ч. 5 кг песка", {(8,), (30,), (12,), (5,)}),
])
def test_what_counts_as_a_value(text, values):
    assert set(writing.measured(text)) == values


@pytest.mark.parametrize("code, value", [("MLB-04", False), ("10.1", False), ("M10", False), ("IP54", False),
                                         ("2А", False), ("class B", False), ("+8.36", True), ("3,5", True),
                                         ("40 мм", True), ("R=5", True)])
def test_a_value_is_not_a_code(code, value):
    assert writing.is_value(code) is value


# --- по случаю на код ---

CASES = {
    "text_place": ("violation", claim(body={"en": "Planks of larch."}, description={"en": "Laid in two layers."})),
    "label_long": ("violation", claim(label={"en": "D" * 81})),
    "text_wall": ("violation", claim(body={"en": WALL})),
    "numbers_unquoted": ("violation", claim(body={"en": SIZES}, sources=[quoted("The deck is described overleaf")])),
    "code_value": ("violation", claim(codes=["MLB-04", "+8.36"])),
    "quote_beside": ("info", claim(body={"en": "Planks of larch lie across the steel beams."},
                                   sources=[quoted("Please renew the offer before Friday")])),
    "numbers_partly": ("info", claim(body={"en": SIZES}, sources=[quoted("The deck is 42 m long")])),
    "label_facts": ("info", claim(label={"en": "Deck of 12.05.2024"})),
    "facts_many": ("info", claim(body={"en": "Loads: 1 kN, 2 kN, 3 kN, 4 kN, 5 kN, 6 kN, 7 kN, 8 kN."})),
    "place_is_text": ("info", claim(sources=[quoted("The deck lies on beams", selectors=[
        {"type": "clause", "value": "the clause about the deck and the beams " * 3}])])),
    "about_missing": ("info", claim(about=[])),
}


def test_every_code_has_a_case_words_and_a_place_in_the_schema():
    assert set(CASES) | {"link_sort"} == writing.CODES
    assert writing.CODES <= {c.value for c in model_v1.CheckCode}
    for slot in ("ru", "en"):
        assert writing.CODES <= set(json.loads((WORDS / f"{slot}.json").read_text(encoding="utf-8"))["issue"]["code"])


@pytest.mark.parametrize("code", CASES)
def test_one_remark_per_case(code):
    severity, payload = CASES[code]
    assert judged(payload) == {code: severity}


def test_a_refusal_says_what_to_do_and_names_the_skill():
    for severity, payload in CASES.values():
        [f] = writing.judge(payload)
        assert f.message.endswith(".") and f.message.count(". ") <= 2
        assert (f.details.get("skill") == writing.SKILL) is (severity == "violation")


def test_a_clean_claim_a_table_and_a_computed_number_pass():
    assert judged(claim(body={"en": SIZES}, sources=[quoted(SIZES)])) == {}
    rows = "\n".join(f"| {n} | {n} kN |" for n in range(1, 11))
    assert judged(claim(body={"en": f"Loads by beam.\n\n| beam | load |\n|---|---|\n{rows}"})) == {}
    # вычисленное и принятое без документа в цитатах стоять не обязано
    assert judged(claim(body={"en": SIZES}, sources=[quoted("The deck is described overleaf", role="derived")])) == {}
    assert judged(claim(body={"en": SIZES}, basis="assumed", sources=[quoted("The deck is described overleaf")])) == {}
    # список, код и формула — не сплошной абзац
    assert judged(claim(body={"en": f"The planks:\n\n- {WALL}\n\n```\n{WALL}\n```\n\n$$\n{WALL}\n$$"})) == {}


CREW = [f"Section {n} of the deck was laid on a Friday by the night crew of the yard." for n in range(1, 7)]


def test_a_dense_paragraph_goes_back():
    """Больше 400 знаков и шесть предложений или шесть величин в одном абзаце; ссылка считается за свои слова."""
    dense = " ".join(CREW)
    assert 400 < len(dense) < writing.PARAGRAPH_MAX
    [f] = writing.judge(claim(body={"en": dense}))
    assert (f.code, f.severity) == ("text_wall", "violation")
    assert (f.details["length"], f.details["sentences"], f.details["values"]) == (len(dense), 6, 0)
    assert judged(claim(body={"en": dense.replace(". Section 6", ", and section 6")})) == {}        # пять
    assert judged(claim(body={"en": "\n\n".join(CREW)})) == {}
    loads = " and ".join(f"beam {n} carries {n}0 kN along the whole southern approach to the bridge"
                         for n in range(1, 7))
    assert judged(claim(body={"en": loads})) == {"text_wall": "violation"}
    linked = " ".join(f"Beam [[atm:{uuid7()}|B-{n}]] was painted on a Friday by the night crew." for n in range(1, 7))
    assert len(linked) > 400 and judged(claim(body={"en": linked})) == {}


def test_a_hash_in_a_quote_does_not_stop_the_check():
    """«3e7654321» в хэше коммита читается числом, у которого abs() даёт Overflow: ответ — отчёт, а не сбой."""
    commit = quoted("Built from commit 9b1c3e7654321d0f")
    assert judged(claim(body={"en": SIZES}, sources=[commit])) == {"numbers_unquoted": "violation"}
    far = quoted("Release notes of the Friday build 9b1c3e7654321d0f")
    assert judged(claim(body={"en": "Planks of larch lie across the steel beams."}, sources=[far])) == {
        "quote_beside": "info"}


def test_places_of_a_law_are_not_its_numbers():
    law = {"ru": "Проём держат свободным по п. 5 ч. 2 ст. 10, п. 3 ч. 1 ст. 12 и п. 7 ч. 4 ст. 15."}
    assert judged(claim(body=law, sources=[quoted("Проход не загораживают")])) == {}


def test_a_project_needs_no_summary_and_gets_the_same_advice_as_a_decision():
    project = {"kind": "project", "label": {"en": "Mill Lane footbridge"}}
    assert judged(project) == {}
    loads = CASES["facts_many"][1]["body"]
    for kind in ("decision", "project"):
        assert judged({**project, "kind": kind, "body": loads}) == {"facts_many": "info"}


def test_only_documents_are_parts_of_documents():
    sort = writing.sort_of
    refused = writing.link_sort("part_of", sort("document"), sort("project"))
    assert (refused.code, refused.severity) == ("link_sort", "violation")
    assert writing.link_sort("part_of", sort("fact"), sort("edition")).code == "link_sort"
    for src, dst in (("artifact", "project"), ("document", "edition"), ("fact", "project"), ("fact", "requirement")):
        assert writing.link_sort("part_of", sort(src), sort(dst)) is None
    assert writing.link_sort("used_in", sort("document"), sort("project")) is None


# --- правка судится по тому, что она меняет ---

OLD = claim(label={"en": "D" * 90}, body={"en": f"{WALL}\n\n{SIZES}"}, description={"en": "Laid in two layers."},
            codes=["+8.36"], sources=[quoted("Please renew the offer")], about=[])


def test_an_old_record_can_be_corrected_in_one_place():
    assert len(judged(OLD)) > 5                                                   # новой её не приняли бы
    assert judged({**OLD, "summary_plain": {"en": "Larch planks on beams."}}, OLD) == {}
    assert judged({**OLD, "label": {"en": "Deck"}}, OLD) == {}
    fixed = {**OLD, "body": {"en": f"{WALL}\n\n{SIZES.replace('42', '41')}"}}
    assert judged(fixed, OLD) == {}                                               # исправлено одно число
    assert judged({**OLD, "body": {"en": f"{WALL}\n\n{SIZES}\n\n{WALL}Oiled."}}, OLD) == {"text_wall": "violation"}
    assert judged({**OLD, "label": {"en": "E" * 90}}, OLD) == {"label_long": "violation"}
    # прежний абзац с поправленными пробелами — не новый
    wide = claim(body={"en": WALL.replace(". ", ".  ")})
    assert judged({**wide, "body": {"en": f"{WALL}\n\nOiled."}}, wide) == {}


def test_an_edit_is_not_refused_for_an_old_paragraph():
    """В прежнем тесном абзаце неразрывный и двойной пробел: он стоит, как стоял, и отказа за него нет."""
    dense = " ".join(CREW).replace("Section 2", "Section\u00a02").replace(" Section 3", "  Section 3")
    old = claim(body={"en": dense})
    assert judged(old) == {"text_wall": "violation"}
    for sent in (dense, dense.replace("\u00a0", " ")):
        edit, _ = textform.tidied(claim(body={"en": f"{sent}\n\nOiled."}), old)
        assert edit["body"] == {"en": f"{dense}\n\nOiled."}
        assert judged(edit, old) == {}


def test_quotes_of_an_old_record_can_be_corrected():
    old = claim(body={"en": SIZES}, sources=[quoted("The deck is described overleaf")])
    more = [quoted("The deck is described overleaf."), quoted("Boards of larch")]
    assert judged({**old, "sources": more}, old) == {}                            # чисел в цитатах не было и прежде
    held = claim(body={"en": SIZES}, sources=[quoted(SIZES)])
    assert judged({**held, "sources": more}, held) == {"numbers_unquoted": "violation"}       # правка их убрала
    assert judged({**held, "sources": [quoted("The deck is 42 m long")]}, held) == {"numbers_partly": "info"}


def test_a_pump_can_have_five_values_at_creation_or_on_edit():
    old = {"kind": "artifact", "label": {"en": "Pump"}, "summary_plain": {"en": "A pump."},
           "body": {"en": "It weighs 12 kg, is 3 m high and 220 mm wide."}}
    assert judged({**old, "body": {"en": "It weighs 13 kg, is 3 m high and 220 mm wide."}}, old) == {}
    more = {**old, "body": {"en": "It weighs 12 kg, is 3 m high, 220 mm wide and draws 5 kW at 230 V."}}
    assert judged(more) == judged(more, old) == {}


def test_text_of_description_moves_to_an_empty_body():
    payload = claim(description={"en": "Laid in two layers."})
    moved = writing.to_body(payload)
    assert moved["body"] == {"en": "Laid in two layers."} and "description" not in moved
    assert judged(moved, payload) == {}                                           # перенести, не переписывая, можно
    assert writing.to_body(payload, fields={"description"}) is None               # поле называет шаблон вида
    assert writing.to_body(payload, before=payload) is None                       # правка его не касалась
    assert writing.to_body({**payload, "body": {"en": "Planks."}}) is None        # куда — решает программа


# --- примеры навыка amemo-remember ---

def _examples() -> list[dict]:
    """Предложения из блоков JSON навыка; многоточия на месте ссылок — настоящими id."""
    out = []
    for block in re.findall(r"```json\n(.*?)\n```", SKILL, re.S):
        body = json.loads(block.replace('"atm:…"', f'"atm:{uuid7()}"').replace(
            '"record_id": "…"', f'"record_id": "{uuid7()}"'))
        out += body.get("proposals", [body])
    return out


def test_every_good_example_of_the_skill_passes():
    examples = _examples()
    assert [p["payload"]["kind"] for p in examples] == ["project", "parameter", "lesson", "document"]
    for p in examples:
        assert p["target"] == "atom"
        if "record_id" not in p:                       # карточке название ставит служба
            model_v1.AtomPayload.model_validate_json(json.dumps(p["payload"]), strict=True)
        assert judged(p["payload"]) == {}, p["payload"]["kind"]
    link = json.loads(re.search(r'\{"rel": "part_of".*?\}', SKILL).group())
    model_v1.LinkPayload.model_validate_json(json.dumps(link), strict=True)


def test_the_good_text_of_the_skill_needs_no_tidying():
    text = re.search(r"~~~markdown\n(.*?)\n~~~", SKILL, re.S).group(1)
    assert "[[atm:<id>|G-4]]" in SKILL and "[[@gate|G-4]]" in SKILL
    assert r"[[atm:…\|S-3]]" in text
    assert textform.tidy(text) == text


def test_both_agent_guides_show_the_batch_link_in_a_table():
    docs = Path(__file__).resolve().parents[1] / "docs"
    for guide in ("agents.md", "agents.ru.md"):
        assert r"[[@span\|S-3]]" in (docs / guide).read_text(encoding="utf-8")


def test_agents_are_told_once_of_a_page_with_scripts():
    docs = Path(__file__).resolve().parents[1] / "docs"
    guides = [(docs / guide).read_text(encoding="utf-8") for guide in ("agents.md", "agents.ru.md")]
    assert [text.count("```html run") for text in (SKILL, *guides)] == [1, 1, 1]
    assert f"{RUN_BYTES // 1024} KB" in " ".join(SKILL.split())


LETTER = "please renew the offer"
BAD = [
    ({"kind": "project", "label": {"en": "Mill Lane footbridge over the canal – steel deck 42 m, contractor North "
                                         "Works, class B, 2017–2019"},
      "summary_plain": {"en": "A footbridge."},
      "body": {"en": "The span is 42 m, the deck carries 5 kN and weighs 48 t, the contractor is North Works."},
      "codes": ["MLB-04", "class B"], "sources": [quoted("Paint the railings green before winter")]},
     {"label_long", "numbers_unquoted"}, {"label_facts", "quote_beside"}),
    ({"kind": "fact", "label": {"en": "Footbridge (15.12): 3 spans, +8.36, width 3.2"},
      "summary_plain": {"en": "The beams."}, "body": {"en": "; ".join(f"{n}: {n}.5 kN" for n in range(1, 26))},
      "sources": [quoted(LETTER)]},
     {"numbers_unquoted"}, {"label_facts", "facts_many", "quote_beside", "about_missing"}),
    ({"kind": "lesson", "label": {"en": "Surveys"}, "summary_plain": {"en": "The banks."},
      "body": {"en": "problem with the banks, also order paint, next time call North Works first"},
      "sources": [quoted(LETTER)]}, set(), {"quote_beside"}),
]


@pytest.mark.parametrize("payload, refused, noticed", BAD)
def test_every_bad_example_of_the_skill_is_refused_or_noticed(payload, refused, noticed):
    skill = " ".join(SKILL.split())
    assert payload["label"]["en"] in skill                                       # пример — из навыка, а не свой
    found = judged(payload)
    assert {c for c, s in found.items() if s == "violation"} == refused
    assert {c for c, s in found.items() if s == "info"} == noticed


def test_the_bad_example_of_a_document_is_refused():
    assert "a link `part_of` to the bridge" in SKILL
    assert writing.link_sort("part_of", "document", "claim").severity == "violation"


# --- кого судят ---

def note(label: str, **fields) -> dict:
    text = {"ru": label}
    body = {"ref": "@n", "kind": "note", "label": text, "summary_plain": text, "body": text, "basis": "assumed",
            **fields}
    return {k: v for k, v in body.items() if v is not None}


LONG = "Настил моста сделан из лиственницы, потому что она держит сырость дольше сосны и ели, и мягче стали"


def submit(kb, store, docs, *payloads, agent=MODEL, record_id=None, links=(), **kw) -> dict:
    proposals = [{"target": "atom", "payload": p, **({"record_id": str(record_id), "base_revision": 1}
                                                    if record_id else {})} for p in payloads]
    return api.submit(kb, store, docs, agent=agent, proposals=proposals, links=list(links), **kw)


def test_only_a_program_from_outside_is_judged(kb, store, docs):
    with pytest.raises(api.CheckRejected) as refused:
        submit(kb, store, docs, note(LONG), outside=True)
    [issue] = [i for i in refused.value.issues if i["severity"] == "violation"]
    assert (issue["code"], issue["path"]) == ("label_long", "label.ru")
    assert [i["code"] for i in refused.value.issues].count("label_long") == 1     # отказ не повторён советом
    # человек, сама служба и полученное обменом: название длиннее — по-прежнему совет
    person = submit(kb, store, docs, note(LONG, basis="author"), agent=PERSON, outside=True)
    assert person["records"][0]["status"] == "verified"
    inside = submit(kb, store, docs, note(LONG + "."))
    received = check.submit(kb, store, docs, [Proposal("atom", note(LONG + "!"))], agent=MODEL, received=True,
                            outside=True)
    for report in (person["report"], inside["report"], received.report):
        assert ("label_long", "info") in {(i["code"], i["severity"]) for i in report["issues"]}


def test_links_between_sorts_are_refused_to_a_program_only(kb, store, docs):
    bridge = {"ref": "@bridge", "kind": "project", "label": {"ru": "Мост"}, "summary_plain": {"ru": "Мост."}}
    passport = {"ref": "@doc", "kind": "document", "label": {"ru": "Паспорт моста"}}
    link = {"rel": "part_of", "src": "@doc", "dst": "@bridge"}
    with pytest.raises(api.CheckRejected) as refused:
        submit(kb, store, docs, bridge, passport, links=[link], outside=True)
    assert [(i["code"], i["ref"]) for i in refused.value.issues if i["severity"] == "violation"] == [
        ("link_sort", "links[0]")]
    assert submit(kb, store, docs, bridge, passport, links=[link], agent=PERSON, outside=True)["records"]


def test_description_is_written_as_the_body(kb, store, docs):
    done = submit(kb, store, docs, note("Настил", body=None, description={"ru": "Доски в два слоя."}), outside=True)
    assert ("text_place", "info") in {(i["code"], i["severity"]) for i in done["report"]["issues"]}
    stored = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                        (done["records"][0]["record_id"],)).fetchone()[0]
    assert stored["body"] == {"ru": "Доски в два слоя."} and "description" not in stored


UNTIDY = "Нужно:\n• доски\n• масло\n\n\n\nНочью  -5 °C."
TIDY = "Нужно:\n\n- доски\n- масло\n\nНочью −5 °C."


def body_of(kb, done: dict) -> dict:
    return kb.execute("SELECT payload FROM atom_revision WHERE id = %s",
                      (done["records"][0]["revision_id"],)).fetchone()[0]


def test_the_layout_of_a_program_is_tidied_and_of_nobody_else(kb, store, docs):
    done = submit(kb, store, docs, note("Настил", body={"ru": UNTIDY}), outside=True, tidy=True)
    assert body_of(kb, done)["body"] == {"ru": TIDY}
    assert [(i["severity"], i["where"]) for i in done["report"]["issues"] if i["code"] == "text_form"] == [
        ("info", "@n: body.ru")]
    # свой запуск Каталиста не судится, но оформление поправлено и у него
    inside = submit(kb, store, docs, note("Перила", body={"ru": UNTIDY}), tidy=True)
    assert body_of(kb, inside)["body"] == {"ru": TIDY}
    # человек и полученное обменом — буква в букву
    mine = submit(kb, store, docs, note("Опоры", basis="author", body={"ru": UNTIDY}), agent=PERSON, outside=True,
                  tidy=True)
    received = check.submit(kb, store, docs, [Proposal("atom", note("Балки", body={"ru": UNTIDY}))], agent=MODEL,
                            received=True, outside=True, tidy=True)
    for revision in (mine["records"][0]["revision_id"], received.records[0]["revision_id"]):
        assert kb.execute("SELECT payload->'body'->>'ru' FROM atom_revision WHERE id = %s",
                          (revision,)).fetchone()[0] == UNTIDY


def test_an_edit_of_a_tag_leaves_the_text_of_a_person(kb, store, docs):
    def edited(label: str, **change) -> dict:
        body = note(label, ref=None, body={"ru": UNTIDY})
        made = submit(kb, store, docs, body, agent=PERSON)["records"][0]["record_id"]
        return body_of(kb, submit(kb, store, docs, {**body, **change}, record_id=made, outside=True, tidy=True))["body"]

    assert edited("Опоры", tags=["мост"]) == {"ru": UNTIDY}
    # своё программа приводит в порядок, абзацы человека — нет
    assert edited("Балки", body={"ru": UNTIDY + "\n\nСрок  - весна."}) == {
        "ru": "Нужно:\n• доски\n• масло\n\nНочью  -5 °C.\n\nСрок – весна."}


def test_an_old_paragraph_keeps_the_letters_it_was_typed_with(kb, store, docs):
    """«й» из двух знаков и неразрывный пробел: программа прислала абзац с обычными, а в записи он прежний."""
    typed = unicodedata.normalize("NFD", "Край настила") + " —\u00a0доска."
    body = note("Край", ref=None, body={"ru": typed})
    made = submit(kb, store, docs, body, agent=PERSON)["records"][0]["record_id"]
    sent = unicodedata.normalize("NFC", typed).replace("\u00a0", " ") + "\n\nСрок  - весна."
    done = submit(kb, store, docs, {**body, "body": {"ru": sent}}, record_id=made, outside=True, tidy=True)
    exact = verbatim.overlay(kb, "atom", done["records"][0]["revision_id"], body_of(kb, done))
    assert exact["body"] == {"ru": f"{typed}\n\nСрок – весна."}


def test_a_thought_of_the_talk_does_not_go_to_the_person(kb, store, docs):
    """Мысль из беседы без правила (basis assumed): с внешнего входа — черновик без замечания. Замечание, где правило
    спрашивают, — тоже черновик, а не вопрос человеку."""
    outside = submit(kb, store, docs, note("Настил кладём в два слоя"), outside=True)
    assert outside["records"][0]["status"] == "draft"
    assert [q["reason"] for q in outside["queued"]] == ["semantic"]
    project = submit(kb, store, docs, note("Подъём мачты", kind="project"), outside=True)
    assert [(i["code"], i["severity"]) for i in project["report"]["issues"]
            if i["code"] == "basis_without_rule"] == [("basis_without_rule", "info")]
    inside = submit(kb, store, docs, note("Перила красим весной"))
    # у утверждения из документа правило по-прежнему спрашивают
    fact = submit(kb, store, docs, note("Ширина настила", kind="fact", about=[]), outside=True)
    for noted in (inside, fact):
        assert noted["records"][0]["status"] == "draft"
        assert [q["reason"] for q in noted["queued"]] == ["warning"]
    assert api.base(kb)["review_open"] == 0


def test_an_old_record_is_corrected_by_a_program_in_one_place(kb, store, docs):
    old = {"kind": "note", "label": {"ru": LONG}, "summary_plain": {"ru": "Настил."}, "basis": "assumed",
           "body": {"ru": " ".join(["Настил моста."] * 60)}, "description": {"ru": "Доски в два слоя."},
           "codes": ["+8.36"]}
    made = records.commit(kb, [Item("atom", old)], agent=MODEL).revisions[0].record_id
    done = submit(kb, store, docs, {**old, "summary_plain": {"ru": "Настил из лиственницы."}}, record_id=made,
                  outside=True)
    stored = kb.execute("SELECT payload FROM atom_revision WHERE id = %s",
                        (done["records"][0]["revision_id"],)).fetchone()[0]
    assert stored == {**old, "summary_plain": {"ru": "Настил из лиственницы."}}
    with pytest.raises(api.CheckRejected) as refused:
        submit(kb, store, docs, {**old, "label": {"ru": LONG + " и дешевле"}}, record_id=made, outside=True)
    assert [i["code"] for i in refused.value.issues if i["severity"] == "violation"] == ["label_long"]


def test_the_batch_of_the_skill_passes_level_one(kb):
    """Пакет «Good» навыка — на настоящих видах, свойствах и единицах ядра."""
    batch = [p for p in _examples() if "record_id" not in p and p["payload"]["kind"] != "lesson"]
    report = Report()
    level1.check(kb, [Proposal("atom", p["payload"]) for p in batch], [], report, agent=MODEL, outside=True)
    assert [(i.code, i.where) for i in report.issues if i.code != "unknown_property"] == []
