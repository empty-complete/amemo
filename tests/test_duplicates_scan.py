"""Обход дубликатов: задача прохода обслуживания и команда владельца amemo duplicates (план
2026-12-15-amemo-duplicates, задача 10, раздел 10)."""
import io
import json
import os
import sys

import pytest

from amemo import cli, db
from amemo.maintenance import runner, runs
from merge_support import OWNER, put as put_any


def put(kb, body, agent="model:cowork", crystal=None, status="auto_verified"):
    """Запись модели, уже прошедшая автопроверку: только такие объединяет модель (C1 рецензии)."""
    return put_any(kb, body, agent=agent, crystal=crystal, status=status)


@pytest.fixture
def kb(pg):
    """Объединять сам Каталист начинает только там, где тест это включил."""
    db.prepare(pg)
    runs.set_flags(pg, auto_merge=False)
    return pg


@pytest.fixture
def run(dsn, tmp_path, docs, capsys, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    env = {"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "USER": "ann", "AMEMO_DATA": str(tmp_path / "objects"),
           "AMEMO_STATE": str(tmp_path / "state"), "AMEMO_DOCS": str(docs), "PATH": os.environ.get("PATH", "")}

    def call(*argv):
        code = cli.main(list(argv), env=env)
        out, err = capsys.readouterr()
        return code, out, err
    return call


def clear_pair(kb):
    """Пара одного человека с общим свидетельством — явная (H1 рецензии)."""
    p = put(kb, {"kind": "project", "label": {"ru": "Метеостанция"}})
    a = put(kb, {**OWNER, "summary_plain": {"ru": "Главный инженер."}, "about": [f"atm:{p}"]})
    b = put(kb, {**OWNER, "summary_plain": {"ru": "Подписал акт."}, "about": [f"atm:{p}"]})
    return a, b


@pytest.mark.parametrize("merges, seen", [
    (True, {"pairs": 2, "merged": 1, "queued": 1, "clear": 0, "stopped": False}),
    (False, {"pairs": 2, "merged": 0, "queued": 2, "clear": 1, "stopped": False})])
def test_the_pass_merges_the_clear_pair_before_the_agents_and_only_proposes_the_other(kb, merges, seen):
    runs.set_flags(kb, auto_merge=merges)
    clear_pair(kb)
    about = [f"atm:{put(kb, {'kind': 'project', 'label': {'ru': 'Мост'}})}"]
    put(kb, {"kind": "organization", "label": {"ru": "ООО Ромашка"}, "about": about})
    put(kb, {"kind": "organization", "label": {"ru": "Ромашка"}, "aliases": ["ООО «Ромашка»"], "about": about})
    assert runner._duplicates(kb) == seen


def test_owner_command_scans_and_merges_the_clear_group(kb, run):
    a, b = clear_pair(kb)
    code, out, err = run("duplicates", "scan")
    assert code == 0, err
    assert out.splitlines()[0] == ("Pairs found: 1. Merged: 0. Queued for review: 1, clear: 1 "
                                   "(merge them at once: amemo duplicates clear --merge).")
    code, out, _ = run("duplicates", "clear")
    assert out.splitlines()[0] == "Clear pairs: 1."
    code, out, err = run("duplicates", "clear", "--merge")                 # без терминала и без --yes — отказ
    assert code == 2 and "only after you see them" in err
    assert kb.execute("SELECT count(*) FROM record_merge").fetchone()[0] == 0
    code, out, err = run("duplicates", "clear", "--merge", "--yes")
    assert code == 0, err
    assert out.splitlines()[0] == "Merged: 1. Skipped: 0."
    assert f"merged atm:{b} into atm:{a} (undo: amemo duplicates undo " in out
    merge_id = kb.execute("SELECT id FROM record_merge").fetchone()[0]
    code, out, err = run("duplicates", "undo", str(merge_id))
    assert code == 0 and out.strip() == f"Undone: atm:{b} is separate from atm:{a} again"


def test_owner_turns_catalyst_merging_on_and_off(kb, run):
    code, out, _ = run("duplicates", "auto", "on")
    assert code == 0 and out.strip() == "Catalyst merges obvious duplicates."
    assert runs.state(kb)["auto_merge"] is True
    clear_pair(kb)
    code, out, _ = run("duplicates", "scan", "--json")
    assert len(json.loads(out)["merged"]) == 1
    code, out, _ = run("duplicates", "auto", "off")
    assert out.strip() == "Catalyst only queues duplicates for review."
    assert runs.state(kb)["auto_merge"] is False



class _Tty(io.StringIO):
    def isatty(self):
        return True


def test_clear_merge_shows_the_pairs_and_asks_the_person(kb, run, monkeypatch, capsys):
    a, b = clear_pair(kb)
    run("duplicates", "scan")
    monkeypatch.setattr(sys, "stdin", _Tty("n\n"))
    code, out, err = run("duplicates", "clear", "--merge")
    assert code == 0 and "Merge these 1 pairs?" in err and f"({'atm:'}{b}) into atm:{a}" in err
    assert out.strip() == "Nothing merged." and kb.execute("SELECT count(*) FROM record_merge").fetchone()[0] == 0
    monkeypatch.setattr(sys, "stdin", _Tty("да\n"))
    code, out, err = run("duplicates", "clear", "--merge")
    assert code == 0 and out.splitlines()[0] == "Merged: 1. Skipped: 0."


def test_clear_merge_is_refused_for_an_agent_even_with_yes(kb, run, monkeypatch):
    clear_pair(kb)
    run("duplicates", "scan")
    code, out, err = run("duplicates", "clear", "--merge", "--yes", "--agent", "model:cowork")
    assert code == 2 and "only the person merges" in err
    assert kb.execute("SELECT count(*) FROM record_merge").fetchone()[0] == 0
