"""ENML → Markdown (amemo/migrate/enml.py, спецификация 2026-12-14-amemo-migration-notion-evernote-design): заголовки,
абзацы, выделение, списки с вложением, флажки, таблицы, код и блоки кода Evernote, цитаты, ссылки, вложения через
media, зашифрованный текст не переносится и считается; кривая разметка и сущности HTML не роняют разбор."""
from amemo.migrate import enml

DOC = ('<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">'
       "<en-note>{}</en-note>")


def md(body: str, **hooks) -> str:
    return enml.to_markdown(DOC.format(body), enml.Hooks(**hooks))


def test_headings_paragraphs_and_emphasis():
    assert md("<h1>Снег</h1><div>Расчёт по <b>СП 20</b>, <i>кровля</i>&nbsp;и <s>старое</s>.</div>") == \
        "# Снег\n\nРасчёт по **СП 20**, *кровля* и ~~старое~~."
    assert md("<h3> Раздел </h3><p>a<br/>b</p>") == "### Раздел\n\na\nb"
    assert md("<div><b> жирный </b>текст</div>") == "**жирный** текст"


def test_lists_nested_and_ordered():
    assert md("<ul><li>один</li><li>два<ul><li>два-а</li></ul></li></ul>") == "- один\n- два\n    - два-а"
    assert md("<ol><li>первый</li><li>второй</li></ol>") == "1. первый\n2. второй"
    # Evernote кладёт вложенный список прямо в список
    assert md("<ul><li>a</li><ul><li>b</li></ul></ul>") == "- a\n    - b"


def test_todos_become_task_items():
    assert md('<div><en-todo checked="true"/>молоко</div><div><en-todo/>хлеб</div>') == "- [x] молоко\n\n- [ ] хлеб"
    assert md('<div><en-todo checked="true"/>a<br/><en-todo checked="false"/>b</div>') == "- [x] a\n- [ ] b"
    assert md('<ul><li><en-todo/>в списке</li></ul>') == "- [ ] в списке"


def test_tables_code_quotes_and_rules():
    table = md("<table><tr><td>Участок</td><td>A|B</td></tr><tr><td>1</td></tr></table>")
    assert table == "| Участок | A\\|B |\n| --- | --- |\n| 1 |  |"
    assert md("<pre>x = 1\n  y = 2</pre>") == "```\nx = 1\n  y = 2\n```"
    assert md('<div style="-en-codeblock: true;"><div>a()</div><div>  b()</div></div>') == "```\na()\n  b()\n```"
    assert md("<div>вызов <code>f(x)</code></div>") == "вызов `f(x)`"
    assert md("<blockquote>цитата</blockquote><hr/><div>конец</div>") == "> цитата\n\n---\n\nконец"


def test_links_images_media_and_encrypted_text():
    assert md('<a href="https://x.org">сайт</a> и <a href="https://y.org">https://y.org</a>') == \
        "[сайт](https://x.org) и <https://y.org>"
    assert md('<img src="https://x.org/a.png" alt="a"/><img src="data:image/png;base64,AAAA" alt="b"/>') == \
        "![a](https://x.org/a.png)b"
    seen = []
    assert md('<en-media type="image/png" hash="abc"/>', media=lambda a: seen.append(a["hash"]) or "![x](x.png)") \
        == "![x](x.png)"
    assert seen == ["abc"]
    counts: dict = {}
    assert md('<en-crypt hint="h" cipher="AES">QUJD</en-crypt>', counts=counts) == enml.ENCRYPTED
    assert counts == {"encrypted": 1}
    assert md('<a href="evernote:///view/1/s1/g/g/">Заметка</a>', link=lambda href, text: f"[[{text}]]") == \
        "[[Заметка]]"


def test_broken_markup_and_deep_nesting_do_not_break_it():
    assert md("<div>не закрыт <b>жирный</div><div>дальше</div>") == "не закрыт **жирный**\n\nдальше"
    deep = "<div>" * 500 + "дно" + "</div>" * 500
    assert md(deep) == "дно"
    assert md("<script>alert(1)</script><div>текст &amp; &lt;тег&gt;</div>") == "текст & <тег>"
