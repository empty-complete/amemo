"""net-12: «Тот же адрес» — addresses in «О себе» (no database)."""
from datetime import datetime, timezone

from amemo import people


def test_addresses_are_words_with_a_dot_inside_or_after_at():
    text = "Пишите: Anna@Lab.ru, сайт https://www.Lab.example.org/ и @anna_p. Конец. т.е. ничего"
    assert people.addresses(text) == {"anna@lab.ru", "lab.example.org", "anna_p", "т.е"}
    assert people.addresses("Telegram @ annap") == {"annap"}
    assert people.addresses("") == set() and people.addresses(None) == set()


def _p(who, name, about, *, label=None, gone=False):
    return {"who": who, "name": name, "label": label, "one": None, "apart": [], "num": None,
            "first_at": datetime(2026, 3, 3, tzinfo=timezone.utc),
            "card": {"about": about, "gone": gone, "crystal": None}}


def test_same_address_only_with_met_named_or_me():
    newcomer = _p("id-new", "Аня", "lab.example.org")
    anna = _p("u-anna", "Анна Петрова", "Сайт: https://lab.example.org/")
    assert people._like(newcomer, [newcomer, anna], {}) is None                     # stranger: no line
    line = people._like(newcomer, [newcomer, anna], {"u-anna": [{"crystal": "Лаборатория", "host": None}]})
    assert line["who"] == "u-anna" and line["why"] == "address" and line["crystal"] == "Лаборатория"
    assert people._like(newcomer, [newcomer, anna], {}, "u-anna")["why"] == "address"      # me
    named = _p("u-anna", "Анна Петрова", "lab.example.org", label="Аня из лаборатории")
    assert people._like(newcomer, [newcomer, named], {})["why"] == "address"
    gone = _p("u-anna", "Анна Петрова", "lab.example.org", label="x", gone=True)
    assert people._like(newcomer, [newcomer, gone], {}) is None
    newcomer["apart"] = ["u-anna"]
    assert people._like(newcomer, [newcomer, named], {}) is None                    # «Разные люди»
