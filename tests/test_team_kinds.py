"""Виды командного кристалла (план 2026-12-14-amemo-team-work, решения b–d и g): пакет team и шаблон отклонения,
разрешённые и личные виды, вывод исходной записи из оборота принятым отклонением."""
import uuid

import pytest

from amemo import api, db, packs, review

PERSON = "person:ann"
MODEL = "model:claude-code"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def text(value: str) -> dict:
    return {"ru": value}


def decision(label="Кронштейн крепим анкером М10", **extra) -> dict:
    return {"ref": "@d", "kind": "decision", "label": text(label), "summary_plain": text("Решили крепить анкером."),
            "basis": "author", **extra}


def deviation(about: str, **extra) -> dict:
    body = {"ref": "@x", "kind": "deviation", "label": text("Анкер М10 заменили на М12"),
            "summary_plain": text("Крепление усилили."), "body": text("М10 не держит нагрузку стены из газобетона."),
            "description": text("Поставили анкер М12 с химической капсулой."), "about": [about], "basis": "author"}
    body.update(extra)
    return {k: v for k, v in body.items() if v is not None}


def write(conn, store, docs, *payloads, agent=PERSON, links=None, crystal=None) -> dict:
    return api.submit(conn, store, docs, agent=agent, proposals=[{"target": "atom", "payload": p} for p in payloads],
                      links=links, crystal=crystal)


def ref(result, i=0) -> str:
    return f"atm:{result['records'][i]['record_id']}"


def status(conn, atm: str) -> str:
    return conn.execute("SELECT status FROM atom WHERE id = %s", (uuid.UUID(atm[4:]),)).fetchone()[0]


def supersedes(target: str) -> list[dict]:
    return [{"rel": "supersedes", "src": "@x", "dst": target}]


# --- пакет team ---

def test_the_team_pack_is_shipped_and_loaded(kb):
    assert [packs.manifest_name(p) for p in packs.discover()[:2]] == ["core", "team"]
    assert kb.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'deviation'").fetchone() == ("team",)
    assert kb.execute("SELECT version FROM template_active WHERE code = 'deviation'").fetchone() == ("1.0.0",)


@pytest.mark.parametrize("missing, code", [("body", "template"), ("description", "template"), ("about", "template"),
                                           ("link", "link_required")])
def test_a_deviation_without_a_part_is_refused(kb, store, docs, missing, code):
    original = ref(write(kb, store, docs, decision()))
    payload = deviation(original, **({missing: None} if missing != "link" else {}))
    with pytest.raises(api.CheckRejected) as e:
        write(kb, store, docs, payload, links=None if missing == "link" else supersedes(original))
    codes = [i["code"] for i in e.value.issues]
    assert code in codes, e.value.issues
    if code == "template":                       # замечание называет пустое поле шаблона deviation
        assert any(missing in str(i) and "deviation" in str(i) for i in e.value.issues), e.value.issues
    assert kb.execute("SELECT count(*) FROM atom WHERE kind = 'deviation'").fetchone()[0] == 0


def test_a_complete_deviation_is_written(kb, store, docs):
    original = ref(write(kb, store, docs, decision()))
    made = write(kb, store, docs, deviation(original), links=supersedes(original))
    assert made["records"][0]["status"] == "verified"
