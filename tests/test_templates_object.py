"""Kinds are defined by their templates (objects-as-atoms design, section 2.2): an abstract template applies only
through extends, a kind of family object without its own template takes the core template object, a legacy
target: entity template reads as an atom template extending object."""
from amemo.check import templates

HAS_LABEL = {"code": "has_label", "version": "1.0.0", "target": "atom",
             "fields": [{"path": "summary_plain", "required": True, "severity": "violation"}]}
OBJECT = {"code": "object", "version": "1.0.0", "target": "atom", "abstract": True,
          "fields": [{"path": "summary_plain", "required": False}, {"path": "sources", "required": False}]}
SENSOR = {"code": "sensor", "version": "1.0.0", "target": "entity", "applies_to": "sensor",
          "parameters": [{"property": "operating_temperature", "required": True}]}


def active(*bodies):
    return templates.normalize({b["code"]: b for b in bodies})


def test_abstract_template_is_not_an_interface():
    rules = templates.rules_for(active(HAS_LABEL, OBJECT), "atom", "note")
    assert rules.templates == ("has_label@1.0.0",)
    assert rules.fields["summary_plain"]["required"] is True


def test_object_family_without_own_template_takes_object():
    rules = templates.rules_for(active(HAS_LABEL, OBJECT), "atom", "person", families={"person": "object"})
    assert rules.templates == ("has_label@1.0.0", "object@1.0.0")
    assert rules.fields["summary_plain"]["required"] is False


def test_legacy_entity_template_reads_as_atom_template_extending_object():
    rules = templates.rules_for(active(HAS_LABEL, OBJECT, SENSOR), "atom", "sensor")
    assert rules.templates == ("has_label@1.0.0", "object@1.0.0", "sensor@1.0.0")
    assert [p["property"] for p in rules.parameters] == ["operating_temperature"]


def test_legacy_rule_names_read_as_kinds():
    body = {"code": "t", "version": "1.0.0", "target": "entity", "applies_to": "t",
            "fields": [{"path": "about", "entity_classes": ["project"]}],
            "links": {"required": [{"rel": "part_of", "to_classes": ["project"]}]}}
    out = templates.normalize({"t": body})["t"]
    assert out["fields"] == [{"path": "about", "kinds": ["project"]}]
    assert out["links"]["required"] == [{"rel": "part_of", "to_kinds": ["project"]}]
    assert body["target"] == "entity"
