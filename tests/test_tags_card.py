"""Карточка записи после переименования тега: значение, которое записала модель, по-прежнему «модели»
(спецификация 2026-12-21-amemo-tag-management-design, «Служебная ревизия»)."""
from amemo import profile, tags
from test_profile_card import _entity, _field, _param, ready  # noqa: F401  (ready — фикстура)


def test_card_still_says_the_value_is_by_a_model(ready):  # noqa: F811
    dev = _entity(ready, "Насос", "device")
    _param(ready, dev, "mass", 12, "kg", tags=["yfxer"])
    tags.rename(ready, "yfxer", "научка", agent="person:alice")
    f = _field(profile.card(ready, dev), "mass")
    assert f["state"] == "known" and f["by"] == "model"
