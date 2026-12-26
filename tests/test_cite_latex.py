"""«Для LaTeX» (литература 8.6, lit-24; П8.15): блок thebibliography с \\bibitem на карточку, знаки LaTeX
экранированы, номера стиля в строке нет. Без базы."""
import json
from pathlib import Path

import pytest

from amemo.cite import styles
from amemo.cite.rich import Rich, thebibliography, unnumbered

CARDS = json.loads((Path(__file__).parent / "fixtures" / "cite" / "cards.json").read_text(encoding="utf-8"))["cards"]


def test_p8_15_the_block_has_a_bibitem_a_card_escaped_and_without_the_number():
    odd = {**CARDS["article_en"], "citation-key": "watson1953", "title": "50% of A & B_c #1 {x}"}
    cards = [{"id": "w", "bib": odd}, {"id": "k", "bib": {**CARDS["article_ru"], "citation-key": "kolmogorov1941"}}]
    block = styles.render(cards, "elsevier-with-titles")["latex"]
    lines = block.splitlines()
    assert lines[0] == r"\begin{thebibliography}{9}" and lines[-1] == r"\end{thebibliography}"
    assert lines[1].startswith(r"\bibitem{watson1953} J.D. Watson") and lines[2].startswith(r"\bibitem{kolmogorov1941} ")
    assert r"50\% of A \& B\_c \#1 \{x\}" in lines[1]
    assert "[1]" not in block and "[2]" not in block


@pytest.mark.parametrize("style", ["gost-2018", "ieee", "apa"])
def test_p8_15_every_style_gives_one_item_a_card(style):
    cards = [{"id": n, "bib": {**b, "citation-key": n}} for n, b in list(CARDS.items())[:5]]
    block = styles.render(cards, style)["latex"]
    assert block.count(r"\bibitem{") == 5 and not any(line.startswith(r"\bibitem{x} [") for line in block.splitlines())


def test_the_number_goes_only_from_the_start_and_italics_stay():
    line = Rich().add("[12] A. Author, ").add("Title", "i").add(", 1999 [2].")
    assert unnumbered(line).text() == "A. Author, Title, 1999 [2]."
    assert unnumbered(Rich().add("3. Smith J. Title.")).text() == "Smith J. Title."
    assert r"\textit{Title}" in thebibliography([("k", line)])


def test_a_hostile_address_and_label_stay_inside_url_and_bibitem_and_a_link_is_only_to_the_web():
    # lists-7: a received card cannot run a TeX command from «Для LaTeX» or carry javascript: into copied HTML
    from amemo.cite import gost, rich, styles
    card = {"type": "webpage", "language": "en", "title": "Page", "URL": "https://x.org/}\\input{/etc/hostname}{"}
    block = rich.thebibliography([(styles._key({"key": "x} \\input{/etc/passwd} \\bibitem{y", "bib": card}),
                                   gost.line(card, "2018"))])
    assert "\\input" not in block.replace("\\%5Cinput", "")
    assert "\\url{https://x.org/\\%7D\\%5Cinput\\%7B/etc/hostname\\%7D\\%7B}" in block
    assert block.count("\\bibitem") == 1
    bad = gost.line({**card, "URL": "javascript:alert(1)"}, "2018").html()
    assert "<a " not in bad and "javascript:alert(1)" in bad
    assert '<a href="https://elibrary.ru/">' in gost.line({**card, "URL": "https://elibrary.ru/"}, "2018").html()


def test_each_name_the_article_used_gets_its_own_bibitem_and_a_card_keeps_the_label_it_was_given():
    # lists-1: \bibitem prints the label collect found (the name in the article, or the card's main one in cite_key)
    bib = {"type": "book", "language": "en", "title": "Deep learning", "author": [{"family": "Smith", "given": "A"}],
           "issued": {"date-parts": [[2020]]}}
    received = {"id": "atm:1", "bib": bib, "key": "smith2020a", "keys": []}
    renamed = {"id": "atm:2", "bib": {**bib, "citation-key": "kolmogorov1941"}, "key": "kolmogorov1941a",
               "keys": ["kolmogorov1941"]}
    block = styles.render([received, renamed], "gost-2018")["latex"]
    assert "\\bibitem{smith2020a}" in block and "\\bibitem{smith2020}" not in block
    assert "\\bibitem{kolmogorov1941a}" in block and "\\bibitem{kolmogorov1941}" in block
