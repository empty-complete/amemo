"""Both histories (Catalyst team settings and crystal schemas) work on a computer without the git program."""

import shutil
import subprocess
from pathlib import Path

import pytest

from amemo import crystals, gitobjects
from test_catalyst_team import URL, accept, review


@pytest.fixture
def no_git(tmp_path, monkeypatch):
    empty = tmp_path / "no-programs"
    empty.mkdir()
    real = shutil.which("git")
    monkeypatch.setenv("PATH", str(empty))
    assert shutil.which("git") is None
    return real


def test_team_style_history_and_restore_without_git(serve, no_git):
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    first = accept(client, review(client, "select", dict(style="scholar", language="ru")))
    second = accept(client, review(client, "select", dict(style="explorer", language="en")))
    assert second["style"] == "explorer" and len(second["history"]) == 2
    assert all(isinstance(entry["at"], int) for entry in second["history"])
    restored = accept(client, review(client, "restore", dict(commit=first["head"])))
    assert restored["style"] == "scholar" and restored["language"] == "ru"
    compare = client.post(URL + "/compare", json={"from": first["head"], "to": second["head"]})
    assert compare.status_code == 200, compare.text


def test_schema_apply_writes_lock_without_git(serve, pg, no_git):
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    home = str(crystals.main_id(pg))
    root = f"/api/v1/crystals/{home}/ontology"
    preview = client.post(root + "/preview", json={"builtin": "research"})
    assert preview.status_code == 200, preview.text
    applied = client.post(root + "/apply", json={"preview": preview.json()["preview"]})
    assert applied.status_code == 200, applied.text
    assert applied.json()["materialized"] is True
    folder = Path(client.app.state.settings.state) / "crystals" / home
    assert (folder / "crystal.lock").is_file() and (folder / "ontology.json").is_file()
    repo = folder / "ontology.git"
    head = (repo / "refs" / "heads" / home).read_text().strip()
    tree = gitobjects.commit_fields(repo, head)["tree"]
    assert sorted(gitobjects.files(repo, tree)) == ["crystal.lock", "ontology.json"]
    if no_git:
        # git itself still opens what amemo wrote
        subprocess.run([no_git, "fsck", "--strict"], cwd=repo, check=True, capture_output=True)


def test_objects_match_the_git_program(tmp_path):
    git = shutil.which("git")
    if git is None:
        pytest.skip("git is not installed here")
    repo = tmp_path / "r.git"
    gitobjects.init(repo)

    def run(*args, data=None):
        env = {"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_AUTHOR_NAME": "amemo",
               "GIT_AUTHOR_EMAIL": "a@amemo.invalid", "GIT_COMMITTER_NAME": "amemo",
               "GIT_COMMITTER_EMAIL": "a@amemo.invalid", "GIT_AUTHOR_DATE": "2000-01-01T00:00:00Z",
               "GIT_COMMITTER_DATE": "2000-01-01T00:00:00Z"}
        return subprocess.run([git, *args], cwd=repo, input=data, env=env, capture_output=True,
                              check=True).stdout.decode().strip()

    blob = gitobjects.blob(repo, b"{}\n")
    assert run("hash-object", "--stdin", data=b"{}\n") == blob
    inner = gitobjects.tree(repo, [(gitobjects.FILE, "a.json", blob)])
    outer = gitobjects.tree(repo, [(gitobjects.FILE, "a-b", blob), (gitobjects.TREE, "a", inner)])
    listing = f"100644 blob {blob}\ta-b\n040000 tree {inner}\ta\n".encode()
    assert run("mktree", data=listing) == outer
    commit = gitobjects.commit(repo, outer, [], "Pin ontology generation 1",
                               name="amemo", email="a@amemo.invalid", when=946684800)
    assert run("commit-tree", outer, "-m", "Pin ontology generation 1") == commit
    gitobjects.update_ref(repo, "refs/heads/main", commit)
    assert run("rev-parse", "refs/heads/main") == commit
    # objects the git program wrote are read back
    other = run("hash-object", "-w", "--stdin", data=b"written by git")
    assert gitobjects.read(repo, other) == ("blob", b"written by git")
    assert gitobjects.commit_time(repo, commit) == 946684800
    run("fsck", "--strict")
