"""The mechanical title of a captured thought: the rules of web/src/features/write/title.ts, used when the service
replays a device draft (amemo.drafts.proposal)."""
import pytest

from amemo import drafts
from amemo.titles import TITLE_MAX, made_from, title_of

OWNER_EXAMPLE = ("Проект с авто SMM, тут есть эта Идея https://x.com/coolerwave/status/2128110226737877317, конечно "
                 "очень плохо изложена, но просто чтобы было. А так мне об этом сказал Глеб…")


@pytest.mark.parametrize("text, title", [
    (OWNER_EXAMPLE, "Проект с авто SMM, тут есть эта Идея x.com, конечно очень плохо изложена, но…"),
    ("Купить хлеб", "Купить хлеб"),
    ("Регулярность важнее объёма. Проверено на себе", "Регулярность важнее объёма"),
    ("Как назвать заметку? Подумать позже", "Как назвать заметку?"),
    ("# Привычки чтения\nТекст. Ещё текст", "Привычки чтения"),
    ("Длинная первая строка. С точкой внутри\n\nтело", "Длинная первая строка. С точкой внутри"),
    ("Созвон с @Глеб и @[[Анна Петрова]] про #смм", "Созвон с Глеб и Анна Петрова про смм"),
    ("Про +[[Точка росы]] и [[Точка росы|росу]] зимой", "Про Точка росы и росу зимой"),
    ("**Важно** _проверить_ крепления", "Важно проверить крепления"),
    ("> цитата из книги", "цитата из книги"),
    ("- пункт списка", "пункт списка"),
    ("Итог: всё готово", "Итог всё готово"),
    ("Начало: в 8:00. Сверить", "Начало в 8:00"),
    ("# 12:34:56 / ١:٢", "12:34:56 ١:٢"),
    ("A:2 3:B 4: 5 6::7", "A 2 3 B 4 5 6 7"),
    ("a/b \\ c ^ d | e", "a b c d e"),
    ("https://www.youtube.com/watch?v=abc", "youtube.com"),
])
def test_title_rules(text, title):
    assert title_of(text) == title


def test_long_word_is_cut_inside_and_file_name_is_the_fallback():
    assert title_of("x" * 200) == "x" * (TITLE_MAX - 1) + "…"
    assert title_of("", "отчёт.pdf") == "отчёт.pdf"


def test_old_colon_was_a_word_break_before_cutting_a_title():
    prefix = "x" * (TITLE_MAX - 6)
    text = f"{prefix} 8:00 tomorrow"
    assert title_of(text) == f"{prefix}…"
    assert made_from(f"{prefix} 8…", text)
    assert not made_from(f"{prefix} 9…", text)


def test_device_replay_uses_the_same_title_and_keeps_the_text():
    [item] = drafts.proposal({"slot": "ru", "text": OWNER_EXAMPLE})
    assert item["payload"]["label"] == item["payload"]["summary_plain"] == {"ru": title_of(OWNER_EXAMPLE)}
    assert item["payload"]["body"] == {"ru": OWNER_EXAMPLE}
