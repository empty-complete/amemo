"""CLI работы команды (план 2026-12-14-amemo-team-work, задачи 4 и 9): amemo crystal kinds, amemo project bind|show,
amemo news."""
from test_cli import js

pytest_plugins = ["test_service_write", "test_cli"]      # фикстуры kb, run, env


def main_crystal(kb) -> str:
    return str(kb.execute("SELECT amemo_main_crystal()").fetchone()[0])


def test_amemo_crystal_kinds_shows_and_sets_the_list(run, kb):
    crystal = main_crystal(kb)
    code, out, err = run("crystal", "kinds", crystal)
    assert code == 0 and "every kind is accepted" in out, err
    code, out, err = run("crystal", "kinds", crystal, "--allow", "decision,note", "--json")
    assert code == 0, err
    assert js(out)["allowed"] == ["decision", "note"] and js(out)["personal"] == ["person"]
    code, out, _ = run("crystal", "kinds", crystal)
    assert "accepts decision, note (set by an administrator)" in out
    code, _, err = run("crystal", "kinds", crystal, "--allow", "nonsense")
    assert code == 2 and "not kinds of this base" in err


def test_amemo_project_bind_and_show(run, kb, tmp_path, monkeypatch):
    from amemo import api, binding

    target = api.crystal_create(kb, "Манипулятор", agent="person:ann")["id"]
    root = tmp_path / "repo"
    (root / ".git").mkdir(parents=True)
    (root / "src").mkdir()
    monkeypatch.chdir(root / "src")
    code, out, err = run("project", "show")
    assert code == 0 and "is not bound" in out, err
    code, out, err = run("project", "bind", target)
    assert code == 0 and "Commit the file" in out, err
    assert binding.read(root).crystal == __import__("uuid").UUID(target)
    code, out, err = run("project", "show", "--json")
    # bind пишет файл и ставит запрос; доверяет только человек в приложении
    assert code == 0 and js(out)["state"] == "untrusted" and js(out)["crystal"] == target
    assert binding.listing(kb)["projects"][0]["state"] == "pending"
    other = api.crystal_create(kb, "Другой", agent="person:ann")["id"]
    code, _, err = run("project", "bind", other)
    assert code == 2 and "--force" in err
    assert run("project", "bind", other, "--force")[0] == 0
    code, _, err = run("project", "bind", target, "--agent", "model:helper")
    assert code != 0
    monkeypatch.chdir(tmp_path)
    code, _, err = run("project", "bind", target)
    assert code == 2 and "git repository" in err


def test_amemo_news_lists_and_marks_read(run, kb, store, docs, tmp_path, monkeypatch):
    from amemo import api

    crystal = main_crystal(kb)
    api.submit(kb, store, docs, agent="person:boris", proposals=[{"target": "atom", "payload": {
        "ref": "@d", "kind": "decision", "label": {"ru": "Кровля — мембрана"}, "summary_plain": {"ru": "Мембрана."},
        "basis": "author"}}])
    monkeypatch.chdir(tmp_path)
    code, out, err = run("news", crystal)
    assert code == 0 and "1 new" in out and "Кровля — мембрана" in out, err
    code, out, _ = run("news", crystal, "--topic", "фасад", "--json")
    assert js(out)["crystals"][0]["unread"] == 0
    assert run("news", crystal, "--json")[0] == 0 and "1 new" in run("news", crystal)[1]      # чтение не отмечает
    code, _, err = run("news", crystal, "--read", "--agent", "model:helper")
    assert code != 0
    assert run("news", crystal, "--read")[0] == 0
    assert "nothing new" in run("news", crystal)[1]


def test_amemo_project_trust_never_grants_trust_and_untrust_withdraws(run, kb, tmp_path, monkeypatch):
    from amemo import api, binding

    target = api.crystal_create(kb, "Манипулятор", agent="person:ann")["id"]
    root = tmp_path / "repo"
    (root / ".git").mkdir(parents=True)
    (root / binding.FILE).write_text(f'crystal = "{target}"\n', encoding="utf-8")
    monkeypatch.chdir(root)
    # без признаков агента (так запускает и модель, убрав CLAUDECODE) — всё равно только подсказка
    code, out, err = run("project", "trust", extra={"CLAUDECODE": None})
    assert code == 0 and "amemo app" in out, err
    assert js(run("project", "show", "--json")[1])["state"] == "untrusted"
    binding.decide(kb, root, __import__("uuid").UUID(target), "trust", agent="person:ann")   # в приложении
    assert js(run("project", "show", "--json")[1])["state"] == "bound"
    assert run("project", "untrust")[0] == 0
    assert js(run("project", "show", "--json")[1])["state"] == "untrusted"

def test_amemo_news_read_refuses_a_truncated_list(run, kb, store, docs, tmp_path, monkeypatch):
    from amemo import api

    crystal = main_crystal(kb)
    for i in range(3):
        api.submit(kb, store, docs, agent="person:boris", proposals=[{"target": "atom", "payload": {
            "ref": "@d", "kind": "decision", "label": {"ru": f"Решение {i}"}, "summary_plain": {"ru": "Решение."},
            "basis": "author"}}])
    monkeypatch.chdir(tmp_path)
    code, _, err = run("news", crystal, "--limit", "1", "--read")
    assert code == 2 and "not shown" in err
    assert "3 new" in run("news", crystal)[1]                     # ничего не отмечено


def test_amemo_news_read_all_marks_more_than_a_page(run, kb, tmp_path, monkeypatch):
    from amemo import news, records

    crystal = main_crystal(kb)
    records.commit(kb, [records.Item("atom", {"kind": "decision", "label": {"ru": f"Решение {i}"}})
                        for i in range(news.LIMIT_MAX + 5)], agent="person:boris")
    monkeypatch.chdir(tmp_path)
    assert f"{news.LIMIT_MAX + 5} new" in run("news", crystal, "--limit", "100")[1]
    assert run("news", crystal, "--limit", "100", "--read")[0] == 2                 # не всё показано
    code, out, err = run("news", crystal, "--read-all")
    assert code == 0, err
    assert "nothing new" in run("news", crystal)[1]
    assert run("news", crystal, "--read-all", "--agent", "model:helper")[0] != 0


def test_amemo_project_untrust_withdraws_only_this_repository_unless_all(run, kb, tmp_path, monkeypatch):
    import uuid

    from amemo import api, binding

    target = api.crystal_create(kb, "Манипулятор", agent="person:ann")["id"]
    roots = []
    for name in ("one", "two"):
        root = tmp_path / name
        (root / ".git").mkdir(parents=True)
        (root / binding.FILE).write_text(f'crystal = "{target}"\n', encoding="utf-8")
        binding.request(kb, root, uuid.UUID(target), None)
        binding.decide(kb, root, uuid.UUID(target), "trust", agent="person:ann")
        roots.append(root)
    monkeypatch.chdir(roots[0])
    assert run("project", "untrust")[0] == 0
    assert not binding.trusted(kb, roots[0], uuid.UUID(target)) and binding.trusted(kb, roots[1], uuid.UUID(target))
    assert run("project", "untrust", "--all")[0] == 0
    assert not binding.trusted(kb, roots[1], uuid.UUID(target))
