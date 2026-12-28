import pytest

from amemo import db, gitobjects
from amemo.catalyst import dispatch
from amemo.catalyst.team import changes, history, packages, portable, registry
from amemo.catalyst.team.portable import export_settings
from amemo.ontology.lock import digest, encode


def test_only_portable_settings_are_accepted():
    assert export_settings({"format": "amemo.team/1", "style": "scholar"})["style"] == "scholar"
    for field in ("token", "grants", "profile", "crystal_id"):
        with pytest.raises(ValueError):
            export_settings({"format": "amemo.team/1", field: "private"})


class Remote:
    cli = "ready"
    refusal = packages.GitHub.refusal

    def __init__(self, config=None):
        self.config = config
        self.writes = []
        self.offline = False
        self.head = "a" * 40
        self.files = portable.documents(config) if config else {}

    def request(self, method, path, body=None, *, missing=False):
        if self.offline:
            raise dispatch.Refused("remote_unavailable", 503)
        if method != "GET":
            self.writes.append((method, path, body))
            if path == "/user/repos":
                self.files = {"README.md": "New repository"}
                return {"full_name": "sample/team", "private": body["private"], "default_branch": "main"}
            return {"sha": "c" * 40}
        if path == "/user":
            return {"login": "sample"}
        if path == "/repos/sample/team":
            return {"full_name": "sample/team", "private": True, "default_branch": "main"} if self.files else None
        if "/git/ref/" in path:
            return {"object": {"sha": self.head}}
        if "/git/commits/" in path:
            return {"sha": self.head, "tree": {"sha": "b" * 40}, "parents": []}
        if "/git/trees/" in path:
            return {
                "sha": "b" * 40,
                "tree": [
                    dict(path=p, sha=f"{i:040x}", type="blob", mode="100644", size=len(s.encode()))
                    for i, (p, s) in enumerate(self.files.items(), 1)
                ],
            }
        import base64

        raw = list(self.files.values())[int(path.rsplit("/", 1)[1], 16) - 1].encode()
        return dict(sha=path.rsplit("/", 1)[1], encoding="base64", content=base64.b64encode(raw).decode())


def run(conn, reg, owner, repo, action, data, remote):
    gen = changes.row(conn, owner)[0]
    p = changes.preview(conn, owner, reg, repo, dict(action=action, generation=gen, data=data), lambda: remote)
    return p, {"id": p["id"], "fingerprint": p["fingerprint"], "confirm": True}


def test_two_profiles_import_reset_restore_and_public_export(pg, tmp_path):
    db.prepare(pg)
    reg = dispatch.default_registry()
    role = {**registry.factory()["analyst"], "id": "observer"}
    owner = "old/person:ann"
    repo = history.repository(tmp_path, owner)
    remote = Remote()

    def change(action, data):
        _, approval = run(pg, reg, owner, repo, action, data, remote)
        return changes.apply(pg, owner, reg, repo, approval, lambda: remote)

    original = change("role", {"role": role, "local": {"alias": "A local name"}})
    selected = change("select", {"style": "scholar", "language": "en"})
    reset = change("reset", {})
    assert reset["style"] == "companion" and next(r for r in reset["roles"] if r["id"] == "observer")["archived"]
    restored = change("restore", {"commit": selected["head"]})
    assert restored["style"] == "scholar" and len(restored["history"]) == 4
    assert gitobjects.commit_fields(repo, restored["head"])["parent"] == reset["head"]
    tree = gitobjects.commit_fields(repo, original["head"])["tree"]
    assert sorted(gitobjects.files(repo, tree)) == ["catalyst.json", "catalyst.lock"]
    doc = history.read(repo, restored["head"])
    remote = Remote(doc)
    owner = "new/person:ann"
    repo = history.repository(tmp_path, owner)
    restored = change("import", {"url": "https://github.com/sample/team"})
    imported = next(r for r in restored["roles"] if r["id"] == "observer")
    assert imported["connection_id"] is None and imported["alias"] is None
    remote = Remote()
    # Unrelated objects and old files in the local repository never enter a public snapshot.
    secret = gitobjects.blob(repo, b"previous personal material")
    bad_tree = gitobjects.tree(repo, [(gitobjects.FILE, "private.txt", secret)])
    bad_commit = gitobjects.commit(repo, bad_tree, [], "Old private history", name="a", email="a@b", when=0)
    gitobjects.update_ref(repo, "refs/heads/old", bad_commit)
    args = {"url": "https://github.com/sample/team", "visibility": "public"}
    preview, approval = run(pg, reg, owner, repo, "publish", args, remote)
    assert set(preview["files"]) == {"catalyst.json", "catalyst.lock"} and remote.writes == []
    with pytest.raises(dispatch.Refused, match="confirmation_required"):
        changes.apply(pg, owner, reg, repo, {**approval, "confirm": False}, lambda: remote)
    remote.offline = True
    with pytest.raises(dispatch.Refused, match="remote_unavailable"):
        changes.apply(pg, owner, reg, repo, approval, lambda: remote)
    assert changes.row(pg, owner)[1] == restored["head"] and not remote.writes
    remote.offline = False
    changes.apply(pg, owner, reg, repo, approval, lambda: remote)
    written = str(remote.writes)
    assert "previous personal material" not in written and bad_commit not in written and "private.txt" not in written
    assert remote.writes[-1][2]["force"] is False
    assert remote.writes[0][2]["private"] is False


def test_the_helpers_go_to_a_file_and_come_back_without_the_other_settings(pg, tmp_path):
    db.prepare(pg)
    reg = dispatch.default_registry()
    owner = "test/person:ann"
    repo = history.repository(tmp_path, owner)

    def change(action, data):
        _, approval = run(pg, reg, owner, repo, action, data, Remote())
        return changes.apply(pg, owner, reg, repo, approval, Remote)

    change("role", {"role": {**registry.factory()["analyst"], "id": "translator", "name": "Переводчик"}})
    saved = change("task", {"id": "linker", "task": "Связывай только опоры."})
    assert "Переводчик" in saved["file"] and history.read(repo, saved["head"])["tasks"] == {
        "linker": "Связывай только опоры."}
    change("remove", {"id": "translator"})
    cleared = change("task", {"id": "linker", "task": None})
    assert all(r["builtin"] and r["task"] is None for r in cleared["roles"])
    change("select", {"style": "scholar", "language": "en"})
    back = change("file", {"file": saved["file"]})
    assert back["file"] == saved["file"] and back["style"] == "scholar"
    compared = changes.compare(pg, owner, repo, {"from": cleared["head"], "to": back["head"]})["changes"]
    assert {(c["section"], c["id"], c["change"]) for c in compared if c["section"] != "preferences"} == {
        ("roles", "translator", "added"), ("tasks", "linker", "added")}
    for bad in ("{", "{}", saved["file"].replace('"roles"', '"styles"')):
        with pytest.raises(dispatch.Refused, match="helpers_file_refused"):
            change("file", {"file": bad})
    for task in ("", "x" * 601, "Пиши на ann@example.org"):
        with pytest.raises(dispatch.Refused, match="helper_text_refused"):
            change("task", {"id": "linker", "task": task})


def test_package_digest_file_mode_and_portable_value_checks():
    role = {**registry.factory()["analyst"], "id": "observer"}
    remote = Remote()
    remote.files = {"role.json": encode(role).decode()}
    pin = dict(url="https://github.com/sample/team", commit=remote.head, path="role.json", sha256=digest(encode(role)))
    assert packages.package(remote, pin)[0] == role
    with pytest.raises(dispatch.Refused, match="package_digest_mismatch"):
        packages.package(remote, {**pin, "sha256": "0" * 64})
    for mode in ("100755", "120000", "160000"):
        with pytest.raises(dispatch.Refused):
            packages.blob(remote, "/repos/sample/team", {"type": "blob", "mode": mode, "size": 4})
    for bad in ({"grants": ["read"]}, {"name": "Token: example-secret-value"}, {"instruction": "read /home/me/notes"}):
        with pytest.raises(dispatch.Refused):
            portable.documents(portable.defaults() | {"roles": {"observer": role | bad}})
    old = portable.load_documents({"catalyst.json": '{"format":"amemo.team/1","style":"scholar"}'})
    assert old["style"] == "scholar" and not old["roles"]


def test_conflicting_private_ref_requires_another_preview(pg, tmp_path):
    db.prepare(pg)
    owner = "test/person:ann"
    runtime = dispatch.default_registry()
    repo = history.repository(tmp_path, owner)
    remote = Remote(portable.defaults())
    preview, approval = run(
        pg, runtime, owner, repo, "publish", {"url": "https://github.com/sample/team", "visibility": "private"}, remote
    )
    assert preview["remote"]["previous"]["head"] == remote.head
    remote.head = "d" * 40
    with pytest.raises(dispatch.Refused, match="remote_changed"):
        changes.apply(pg, owner, runtime, repo, approval, lambda: remote)
    assert not remote.writes and changes.row(pg, owner)[0] == 0


def test_git_failure_keeps_last_settings_and_pinned_bytes_round_trip(pg, tmp_path, monkeypatch):
    db.prepare(pg)
    owner = "test/person:ann"
    runtime = dispatch.default_registry()
    repo = history.repository(tmp_path, owner)
    remote = Remote()
    role = registry.factory()["analyst"] | {"id": "external"}
    remote.files = {"role.json": encode(role).decode() + "\n"}
    pin = dict(
        url="https://github.com/sample/team",
        commit=remote.head,
        path="role.json",
        sha256=digest(remote.files["role.json"].encode()),
    )
    _, approval = run(pg, runtime, owner, repo, "package", {"pin": pin}, remote)
    installed = changes.apply(pg, owner, runtime, repo, approval, lambda: remote)
    prior = history.read(repo, installed["head"])
    assert prior["lock"] == {"external": pin} and prior["package_files"]["external"] == remote.files["role.json"]
    _, change = run(pg, runtime, owner, repo, "select", {"style": "scholar", "language": "system"}, remote)

    def unavailable(*args):
        raise dispatch.Refused("settings_history_unavailable", 409)

    monkeypatch.setattr(history, "save", unavailable)
    with pytest.raises(dispatch.Refused, match="settings_history_unavailable"):
        changes.apply(pg, owner, runtime, repo, change, lambda: remote)
    assert changes.row(pg, owner) == (installed["generation"], installed["head"], prior)


def test_without_a_github_sign_in_an_unreadable_repository_says_to_sign_in(pg, tmp_path):
    db.prepare(pg)
    owner = "test/person:ann"
    repo = history.repository(tmp_path, owner)
    remote = Remote()          # GitHub answers 404 for a private repository read without a sign-in
    remote.cli = "signed_out"
    with pytest.raises(dispatch.Refused, match="github_signin_required"):
        run(pg, dispatch.default_registry(), owner, repo, "import", {"url": "https://github.com/sample/team"}, remote)
    remote.cli = "missing"
    with pytest.raises(dispatch.Refused, match="github_cli_missing"):
        run(pg, dispatch.default_registry(), owner, repo, "import", {"url": "https://github.com/sample/team"}, remote)


class Ran:
    def __init__(self, returncode=0, stdout=b""):
        self.returncode, self.stdout = returncode, stdout


def test_gh_status_reads_only_the_http_status_of_the_call_used_later(monkeypatch):
    calls = []
    monkeypatch.setattr(packages.shutil, "which", lambda name: None)
    assert packages.gh_status() == "missing"
    monkeypatch.setattr(packages.shutil, "which", lambda name: "/bin/gh")
    monkeypatch.setenv("GH_TOKEN", "example-not-a-token")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.example:3128")
    for code, out, expected in (
        (0, b"HTTP/2.0 200 OK\r\nX: y\r\n\r\n{}", "ready"),
        (1, b"HTTP/2.0 401 Unauthorized\n\n{}", "signed_out"),
        (4, b"", "signed_out"),                        # gh: authentication required, no request made
        (1, b"", "unreachable"),                       # no status line: no network
        (1, b"HTTP/2.0 502 Bad Gateway\n\n", "unreachable"),
    ):
        def fake(command, **kw):
            calls.append((command, kw))
            return Ran(code, out)
        monkeypatch.setattr(packages.subprocess, "run", fake)
        assert packages.gh_status() == expected
    command, kw = calls[-1]
    assert command == ["/bin/gh", "api", "--hostname", "github.com", "--include", "user"]
    assert "GH_TOKEN" not in kw["env"] and "GITHUB_TOKEN" not in kw["env"] and "HTTPS_PROXY" in kw["env"]

    def slow(command, **kw):
        raise packages.subprocess.TimeoutExpired(command, 15)
    monkeypatch.setattr(packages.subprocess, "run", slow)
    assert packages.gh_status() == "unreachable"


def test_windows_finds_gh_in_its_install_folder_without_a_restart(monkeypatch, tmp_path):
    exe = tmp_path / "Programs" / "GitHub CLI" / "gh.exe"
    exe.parent.mkdir(parents=True)
    exe.write_bytes(b"")
    monkeypatch.setattr(packages.shutil, "which", lambda name: None)
    monkeypatch.delenv("ProgramFiles", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert packages.gh_path(windows=True) == str(exe)
    assert packages.gh_path(windows=False) is None
    monkeypatch.delenv("LOCALAPPDATA")
    assert packages.gh_path(windows=True) is None


def test_signed_in_requests_go_through_gh_api_and_never_hold_a_token(monkeypatch):
    calls = []
    answers = [
        b'HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"login":"sample"}',
        b"HTTP/2.0 404 Not Found\nContent-Type: application/json\n\n{}",
        b'HTTP/2.0 201 Created\n\n{"sha":"c"}',
    ]

    def fake(command, **kw):
        calls.append((command, kw))
        if "--hostname" in command:
            return Ran(0, b"HTTP/2.0 200 OK\n\n{}")
        return Ran(0, answers.pop(0))

    monkeypatch.setattr(packages.shutil, "which", lambda name: "/bin/gh")
    monkeypatch.setattr(packages.subprocess, "run", fake)
    remote = packages.GitHub()
    assert remote.cli == "ready" and not hasattr(remote, "token")
    assert remote.request("GET", "/user") == {"login": "sample"}
    assert remote.request("GET", "/repos/sample/team", missing=True) is None
    assert remote.request("POST", "/user/repos", {"name": "team"}) == {"sha": "c"}
    command, kw = calls[-1]
    assert command == ["/bin/gh", "api", "--method", "POST", "--include", "user/repos", "--input", "-"]
    assert kw["input"] == encode({"name": "team"})
    assert all("token" not in part for command, _ in calls for part in command)


def test_without_gh_a_refused_write_names_the_missing_cli(monkeypatch):
    monkeypatch.setattr(packages.shutil, "which", lambda name: None)
    remote = packages.GitHub()
    monkeypatch.setattr(remote, "_https", lambda method, path, body: (401, b"{}"))
    with pytest.raises(dispatch.Refused, match="github_cli_missing"):
        remote.request("GET", "/user")
    remote.cli = "signed_out"
    with pytest.raises(dispatch.Refused, match="github_signin_required"):
        remote.request("GET", "/user")
    # a private package reads as missing without a sign-in
    monkeypatch.setattr(remote, "_https", lambda method, path, body: (404, b"{}"))
    with pytest.raises(dispatch.Refused, match="github_signin_required"):
        remote.request("GET", "/repos/sample/team/git/commits/" + "a" * 40)
    assert remote.request("GET", "/repos/sample/team", missing=True) is None
    remote.cli = "unreachable"
    with pytest.raises(dispatch.Refused, match="github_unreachable"):
        remote.request("GET", "/repos/sample/team/git/commits/" + "a" * 40)


def test_publishing_without_a_sign_in_is_refused_before_the_preview(pg, tmp_path):
    db.prepare(pg)
    owner = "test/person:ann"
    repo = history.repository(tmp_path, owner)
    for cli, code in (("missing", "github_cli_missing"), ("signed_out", "github_signin_required")):
        remote = Remote()
        remote.cli = cli
        with pytest.raises(dispatch.Refused, match=code):
            run(pg, dispatch.default_registry(), owner, repo, "publish",
                {"url": "https://github.com/sample/team", "visibility": "private"}, remote)


def test_two_saved_versions_can_be_compared(pg, tmp_path):
    db.prepare(pg)
    reg = dispatch.default_registry()
    owner = "test/person:ann"
    repo = history.repository(tmp_path, owner)
    remote = Remote()

    def change(action, data):
        _, approval = run(pg, reg, owner, repo, action, data, remote)
        return changes.apply(pg, owner, reg, repo, approval, lambda: remote)

    role = {**registry.factory()["analyst"], "id": "observer"}
    first = change("role", {"role": role})
    second = change("select", {"style": "curator", "language": "en"})
    edited = {**role, "name": role["name"] + " two", "sources": ["selection", "draft"]}
    third = change("role", {"role": edited, "edit": True})
    result = changes.compare(pg, owner, repo, {"from": first["head"], "to": second["head"]})
    assert {(c["section"], c["id"], c["change"]) for c in result["changes"]} == {
        ("preferences", "style", "changed"), ("preferences", "language", "changed"),
    }
    result = changes.compare(pg, owner, repo, {"from": second["head"], "to": third["head"]})
    (entry,) = result["changes"]
    assert (entry["section"], entry["id"], entry["change"]) == ("roles", "observer", "changed")
    assert {f["field"] for f in entry["fields"]} == {"name", "sources"}
    assert changes.compare(pg, owner, repo, {"from": first["head"], "to": first["head"]}) == {"changes": []}
    reordered = change("role", {"role": {**edited, "sources": ["draft", "selection"]}, "edit": True})
    assert changes.compare(pg, owner, repo, {"from": third["head"], "to": reordered["head"]}) == {"changes": []}
    with pytest.raises(dispatch.Refused, match="unknown_commit"):
        changes.compare(pg, "other/person:bob", repo, {"from": first["head"], "to": second["head"]})
    with pytest.raises(dispatch.Refused, match="invalid_commit"):
        changes.compare(pg, owner, repo, {"from": 1, "to": second["head"]})
