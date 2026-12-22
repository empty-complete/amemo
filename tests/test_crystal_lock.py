import json
from pathlib import Path

import pytest

from amemo.ontology import artifact
from amemo.ontology.lock import ARTIFACT_LIMIT, encode, make_lock, parse_lock

FIXTURE = Path(__file__).with_name("fixtures") / "ontology" / "research.json"


def sample(source=None):
    raw = FIXTURE.read_bytes()
    pin = make_lock(json.loads(raw), raw, source or {"kind": "local", "path": "research.json"})
    return pin, raw


def test_single_closed_document():
    for raw in (
        '{"format":"amemo.crystal-lock/1","ontology":[]}',
        '{"format":"amemo.crystal-lock/1","ontology":{},"ontology":{}}',
    ):
        with pytest.raises(ValueError):
            parse_lock(raw)


def test_file_git_and_builtin(monkeypatch, tmp_path):
    pin, raw = sample()
    (tmp_path / "research.json").write_bytes(raw)
    assert artifact.load(encode(pin), directory=tmp_path)[1] == raw
    builtin, _ = artifact.builtin("project")
    assert artifact.load(encode(builtin))[0]["id"] == "project"
    git, _ = sample(
        {"kind": "git", "url": "https://github.com/example/schema", "commit": "a" * 40, "path": "schema.json"}
    )
    calls = []

    def fetch(source):
        calls.append(source)
        return raw

    monkeypatch.setattr(artifact, "git_blob", fetch)
    assert artifact.load(encode(git), fetch_git=True)[1] == raw
    assert artifact.load(encode(git), cached=lambda _: raw)[1] == raw
    assert calls == [git["ontology"]["source"]]


@pytest.mark.parametrize(
    "source",
    [
        {"kind": "local", "path": "../x.json"},
        {"kind": "local", "path": "bundle.lock/x.json"},
        {"kind": "git", "url": "https://github.com/owner/repo", "commit": "main", "path": "a.json"},
        {"kind": "git", "url": "https://user@github.com/owner/repo", "commit": "a" * 40, "path": "a.json"},
        {"kind": "git", "url": "https://127.0.0.1/owner/repo", "commit": "a" * 40, "path": "a.json"},
        {"kind": "builtin", "path": "schema.json"},
    ],
)
def test_bad_source_rejected_before_fetch(source, monkeypatch):
    pin, _ = sample()
    pin["ontology"]["source"] = source
    monkeypatch.setattr(artifact, "git_blob", lambda _: pytest.fail("unexpected fetch"))
    with pytest.raises(ValueError):
        artifact.load(encode(pin), fetch_git=True)


def test_changed_bytes_identity_size_and_symlink(tmp_path):
    pin, raw = sample()
    for data in (raw + b" ", b" " * (ARTIFACT_LIMIT + 1)):
        with pytest.raises(ValueError):
            artifact.verify(encode(pin), data)
    (tmp_path / "research.json").symlink_to(FIXTURE)
    with pytest.raises((ValueError, OSError)):
        artifact.load(encode(pin), directory=tmp_path)
    pin["ontology"]["id"] = "other"
    with pytest.raises(ValueError):
        artifact.verify(encode(pin), raw)


def test_invalid_dependency_is_not_an_extensible_script():
    pin, raw = sample()
    doc = json.loads(raw)
    doc["templates"][0]["extends"] = ["missing"]
    raw = encode(doc)
    with pytest.raises(ValueError, match="missing"):
        artifact.verify(encode(make_lock(doc, raw, pin["ontology"]["source"])), raw)


def test_a_branch_or_tag_resolves_to_the_commit_that_is_stored(monkeypatch):
    from amemo.ontology import changes

    raw = FIXTURE.read_bytes()
    asked = []

    def github(path, accept="application/vnd.github+json"):
        asked.append((path, accept))
        return "c" * 40

    monkeypatch.setattr(artifact, "_github", github)
    monkeypatch.setattr(artifact, "git_blob", lambda source: raw)
    spec = {"url": "https://github.com/example/schema", "ref": "release/v1.2", "path": "schemas/research.json"}
    pin, body = changes._from_git(spec, network=True)
    assert body == raw and pin["ontology"]["source"] == {
        "kind": "git", "url": spec["url"], "path": spec["path"], "commit": "c" * 40,
    }
    assert asked == [("/repos/example/schema/commits/release%2Fv1.2", artifact.SHA_ONLY)]
    assert parse_lock(encode(pin))["source"]["commit"] == "c" * 40
    monkeypatch.setattr(artifact, "_github", lambda *a, **k: pytest.fail("unexpected network read"))
    for good in ("v1.0.0+build", "@team/schema@1.0.0", "fix#12", "ветка", "release/2026.12"):
        assert artifact.valid_ref(good), good
    for wrong in ("../main", "-x", "a..b", "a b", "a~1", "x^", "a:b", "a?", "a*", "a[", "a\\b", "x@{1}", "a//b",
                  "/a", "a/", "a.", "a.lock", "a/.hidden", "@", ""):
        assert not artifact.valid_ref(wrong), wrong
    for bad in (
        {**spec, "ref": "../main"},
        {**spec, "ref": "-x"},
        {**spec, "url": "https://example.org/a/b"},
        {**spec, "path": "../x.json"},
        {**spec, "extra": "1"},
    ):
        with pytest.raises(ValueError):
            changes._from_git(bad, network=True)
    with pytest.raises(ValueError):
        changes._from_git(spec, network=False)
