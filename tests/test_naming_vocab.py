"""Какие виды называют вещь (Concept.naming, спецификация 2026-12-15-amemo-duplicates-design): поле словаря, а без
него — по семье вида; вид связи merged_into — переадресация объединённой записи."""
import json

import pytest
from pydantic import ValidationError

from amemo import db, model_v1, vocab


def test_core_kinds_say_how_they_name(pg):
    db.prepare(pg)
    assert vocab.naming(pg, "person") == "person"
    assert vocab.naming(pg, "organization") == "thing"      # семья object без поля
    assert vocab.naming(pg, "term") == "thing"              # семья source, поле задано
    assert vocab.naming(pg, "edition") == "none"
    assert vocab.naming(pg, "note") == "none"
    assert vocab.naming(pg, "fact") == "none"
    assert vocab.naming(pg, "no_such_kind") == "none"


def test_kind_without_the_field_follows_its_family(pg):
    db.prepare(pg)
    pg.execute("UPDATE concept SET data = data - 'naming' WHERE scheme = 'kind' AND code IN ('person', 'term')")
    assert vocab.naming(pg, "person") == "thing"
    assert vocab.naming(pg, "term") == "none"


def test_merged_into_is_a_directed_link(pg):
    db.prepare(pg)
    data = pg.execute("SELECT data FROM concept WHERE scheme = 'rel' AND code = 'merged_into'").fetchone()[0]
    assert data["pairs"] == ["atom>atom"] and data["symmetric"] is False
    assert data["label"] == {"ru": "объединена с", "en": "merged into"}


def test_naming_is_a_closed_list():
    body = {"scheme": "kind", "code": "client", "label": {"ru": "клиент"}}
    assert model_v1.Concept.model_validate_json(json.dumps({**body, "naming": "person"}), strict=True).naming == "person"
    assert model_v1.Concept.model_validate_json(json.dumps(body), strict=True).naming is None
    with pytest.raises(ValidationError):
        model_v1.Concept.model_validate_json(json.dumps({**body, "naming": "other"}), strict=True)


def test_duplicate_is_a_review_reason_and_same_thing_a_check_code():
    assert model_v1.ReviewReason("duplicate") and model_v1.CheckCode("same_thing")
