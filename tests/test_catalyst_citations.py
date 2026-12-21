import pytest

from amemo.catalyst.citations import candidate, locate, reference


def test_quotes_are_unique_and_verbatim():
    assert locate("x abc y abc", "abc", "", "") is None
    assert locate("x abc y abc", "abc", "y ", "") == 8
    assert locate("abc", "", "", "") is None
    assert locate("aaaa", "aaa") is None
    assert locate("e\u0301", "é") is None
    assert candidate(["abc", "y abc!"], "abc") is None
    assert candidate(["abc", "y abc!"], "abc", "y ", "!") == {"page": 2, "start": 2, "end": 5}
    assert candidate(["abc"], "gone") is None
    assert candidate(None, "fragment") is None


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("doi:10.1234/Article.1", "https://doi.org/10.1234/Article.1"),
        ("https://doi.org/10.1234/a%23b", "https://doi.org/10.1234/a%23b"),
        ("https://journals.example/paper", "https://journals.example/paper"),
        ("file:///private", None),
        ("https://a@b.example/", None),
        ("data:text/html,test", None),
    ],
)
def test_reference(raw, expected):
    assert reference(raw) == expected
