"""Проверка файла стиля (литература 8.7, lit-25; П8.17, П8.23, П8.24): пять шагов, без базы. Пробный список идёт
отдельным процессом."""
from pathlib import Path

import pytest

from amemo.cite import style_file, styles
from amemo.cite.csl import StyleBroken

HERE = Path(__file__).parent / "fixtures" / "csl"
NS = 'xmlns="http://purl.org/net/xbiblio/csl"'
INFO = "<info><title>T</title><id>http://www.zotero.org/styles/t</id></info>"
CITE = '<citation><layout><text variable="title"/></layout></citation>'
LAYOUT = CITE + '<bibliography><layout><text variable="title"/></layout></bibliography>'


def style(inner: str = LAYOUT, head: str = "", version: str = "1.0") -> bytes:
    return f'<?xml version="1.0"?>{head}<style {NS} version="{version}" class="in-text">{INFO}{inner}</style>'.encode()


def blowing(levels: int = 40) -> bytes:
    macros = "".join(f'<macro name="m{i}"><text macro="m{i + 1}"/><text macro="m{i + 1}"/></macro>'
                     for i in range(levels)) + f'<macro name="m{levels}"><text value="x"/></macro>'
    return style(macros + CITE + '<bibliography><layout><text macro="m0"/></layout></bibliography>')


BAD = {
    "larger than 1 MB": style(f"<!-- {'x' * (1 << 20)} -->" + LAYOUT),
    "DOCTYPE": style(head="<!DOCTYPE style>"),
    "external entity": style(head='<!DOCTYPE s [<!ENTITY e SYSTEM "file:///etc/passwd">]>',
                             inner='<bibliography><layout><text value="&e;"/></layout></bibliography>'),
    "macros in a circle": style('<macro name="a"><text macro="b"/></macro><macro name="b"><text macro="a"/></macro>'
                                '<bibliography><layout><text macro="a"/></layout></bibliography>'),
    "no bibliography": style('<citation><layout><text variable="title"/></layout></citation>'),
    "CSL 0.8": style(version="0.8"),
    "CSL-M": style(version="1.1mlz1"),
    "not XML": b"<style",
}


@pytest.mark.parametrize("name", list(BAD))
def test_p8_23_a_bad_file_is_refused_before_the_table(name):
    with pytest.raises(StyleBroken):
        style_file.check(BAD[name], timeout=5)


def test_p8_23_macros_that_blow_up_stop_on_time_and_the_process_is_gone():
    with pytest.raises(StyleBroken, match="did not print in 2 seconds"):
        style_file.check(blowing(), timeout=2)


def test_p8_17_a_good_small_style_passes_and_says_what_it_is():
    found = style_file.check(style(), timeout=10)
    assert (found.id, found.title, found.parent) == ("t", "T", None) and len(found.file_hash) == 64


@pytest.mark.parametrize("name", ["apa", "chicago-author-date"])
def test_p8_24_apa_7_and_chicago_18_pass_the_same_check(name):
    body = styles.path(styles.BY_ID[name]).read_bytes()
    assert style_file.check(body).id == name


def test_a_dependent_style_names_its_parent_and_is_tried_on_the_parent_file():
    child = (HERE / "acta-materialia.csl").read_bytes()
    assert style_file.read(child).parent == "elsevier-with-titles"
    with pytest.raises(StyleBroken, match="needs the style"):
        style_file.check(child)
    parent = styles.path(styles.BY_ID["elsevier-with-titles"]).read_text(encoding="utf-8")
    assert style_file.check(child, parent_body=parent).title == "Acta Materialia"


@pytest.mark.parametrize("given, kept", [("infinity", None), ("-infinity", None), ("20022-01-12", None),
                                         ("2024-02-30T10:00:00+00:00", None), ("2024-05-01T10:00:00+00:00", "2024-05-01")])
def test_styles_0_an_updated_that_is_not_a_date_is_dropped_and_the_style_stays_good(given, kept):
    # «infinity» or a year 20022 went into `updated date` and broke every later read of the table
    info = f"<info><title>T</title><id>http://www.zotero.org/styles/t</id><updated>{given}</updated></info>"
    data = style().replace(INFO.encode(), info.encode())
    assert style_file.read(data).updated == kept
